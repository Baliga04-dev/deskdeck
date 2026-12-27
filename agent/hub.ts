// WebSocket sessions: pairing-token auth, bad-token throttling, state broadcast, action routing.

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { PanelLayout } from "../shared/deck.ts";
import {
  CLOSE_AUTH,
  CLOSE_PROTOCOL,
  CLOSE_RATE_LIMITED,
  CLOSE_TIMEOUT,
  PROTOCOL_VERSION,
  type ActionArgs,
  type AgentInfo,
  type AnswerMessage,
  type ClientMessage,
  type ServerMessage,
  type StateMap,
  type Topic,
} from "../shared/protocol.ts";
import { createLogger, errorMessage } from "./log.ts";
import type { StateStore } from "./state.ts";

const log = createLogger("hub");

export const AUTH_TIMEOUT_MS = 5000;
export const IDLE_TIMEOUT_MS = 45_000;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 10 * 60_000;
const BLOCK_MS = 10 * 60_000;
const MAX_MESSAGE_BYTES = 16 * 1024;

export interface HubOptions {
  store: StateStore;
  token: () => string;
  layout: () => PanelLayout;
  agent: Omit<AgentInfo, "now" | "answers">;
  /** Fingerprint of the panel files; sent in the welcome so phones can tell when to reload. */
  build?: () => string;
  /** The PC's fixed address, while it has one. */
  address?: () => string | undefined;
  runAction: (name: string, args: ActionArgs) => Promise<void>;
  /** Whether a phone may answer Claude Code, from what it said in its hello. `secure`: it came in over https. */
  mayAnswer?: (hello: { secure: boolean; client: string; secret?: string; code?: string }) => boolean;
  answer?: (answer: AnswerMessage) => Promise<void>;
  /** Called with the number of authenticated phones whenever it changes. */
  onClientsChanged?: (count: number) => void;
  now?: () => number;
}

interface Session {
  ws: WebSocket;
  ip: string;
  authed: boolean;
  /** Came in over https. */
  secure: boolean;
  mayAnswer: boolean;
  lastSeen: number;
  authTimer: NodeJS.Timeout;
  client: string;
}

/** Has whole commands and pieces of files in it, so it is only for the phone that may answer them. */
const ANSWERERS_ONLY: Topic = "asks";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time comparison that does not leak the token length. */
export function tokensMatch(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

export function clientIp(req: IncomingMessage): string {
  return (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
}

/** Remembers failed pairing attempts per IP and blocks an IP after too many. */
export class FailureLimiter {
  #failures = new Map<string, number[]>();
  #blockedUntil = new Map<string, number>();
  #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  isBlocked(ip: string): boolean {
    const until = this.#blockedUntil.get(ip);
    if (until === undefined) return false;
    if (this.#now() < until) return true;
    this.#blockedUntil.delete(ip);
    return false;
  }

  recordFailure(ip: string): void {
    const now = this.#now();
    const recent = (this.#failures.get(ip) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
    recent.push(now);
    this.#failures.set(ip, recent);
    if (recent.length >= MAX_FAILURES) {
      this.#blockedUntil.set(ip, now + BLOCK_MS);
      this.#failures.delete(ip);
      log.warn(`blocked ${ip} for ${BLOCK_MS / 60_000} minutes after ${MAX_FAILURES} wrong pairing codes`);
    }
  }

  recordSuccess(ip: string): void {
    this.#failures.delete(ip);
  }
}

function parseClientMessage(text: string): ClientMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as Record<string, unknown>;
  switch (m.type) {
    case "hello":
      if (typeof m.token !== "string" || typeof m.protocol !== "number") return null;
      return { type: "hello", token: m.token, protocol: m.protocol, client: typeof m.client === "string" ? m.client.slice(0, 120) : undefined, ...(typeof m.secret === "string" ? { secret: m.secret } : {}), ...(typeof m.code === "string" ? { code: m.code } : {}) };
    case "answer": {
      if (typeof m.id !== "number" || typeof m.ask !== "string" || typeof m.yes !== "boolean") return null;
      const isPlaces = (p: unknown): p is number[] => Array.isArray(p) && p.length <= 20 && p.every((n) => Number.isInteger(n) && n >= 0);
      if (m.picks !== undefined && !(Array.isArray(m.picks) && m.picks.length <= 20 && m.picks.every(isPlaces))) return null;
      return { type: "answer", id: m.id, ask: m.ask, yes: m.yes, picks: m.picks as number[][] | undefined };
    }
    case "action": {
      if (typeof m.id !== "number" || typeof m.action !== "string") return null;
      let args: ActionArgs | undefined;
      if (m.args !== undefined) {
        if (typeof m.args !== "object" || m.args === null || Array.isArray(m.args)) return null;
        const entries = Object.entries(m.args as Record<string, unknown>);
        if (entries.length > 8 || entries.some(([, v]) => !["string", "number", "boolean"].includes(typeof v))) return null;
        args = Object.fromEntries(entries) as ActionArgs;
      }
      return { type: "action", id: m.id, action: m.action, args };
    }
    case "ping":
      return { type: "ping" };
    default:
      return null;
  }
}

export class Hub {
  #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  #sessions = new Set<Session>();
  #opts: HubOptions;
  #limiter: FailureLimiter;
  #heartbeat: NodeJS.Timeout;
  #authedCount = 0;
  #now: () => number;

  constructor(opts: HubOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
    this.#limiter = new FailureLimiter(this.#now);
    opts.store.onChange((topic, data) => this.#broadcast({ type: "state", topic, data } as ServerMessage, topic === ANSWERERS_ONLY));
    this.#heartbeat = setInterval(() => this.#sweep(), 15_000);
    this.#heartbeat.unref();
  }

  get clientCount(): number {
    return this.#authedCount;
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, secure = false): void {
    const ip = clientIp(req);
    if (this.#limiter.isBlocked(ip)) {
      socket.once("finish", () => socket.destroy());
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#accept(ws, ip, secure));
  }

  /**
   * For what a phone sends over plain HTTP: the same pairing code as in the hello, as "Authorization: Bearer <code>",
   * and the same limit on wrong ones. In a header, so it ends up in no log or history, and no other website can send it.
   */
  authorize(req: IncomingMessage): "ok" | "wrong" | "blocked" {
    const ip = clientIp(req);
    if (this.#limiter.isBlocked(ip)) return "blocked";
    const given = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!given) return "wrong";
    if (tokensMatch(given, this.#opts.token())) return "ok";
    this.#limiter.recordFailure(ip);
    log.warn(`wrong pairing code from ${ip}`);
    return "wrong";
  }

  /** Sends a new layout to every phone (after deck.jsonc changes). */
  pushLayout(layout: PanelLayout): void {
    this.#broadcast({ type: "layout", layout });
  }

  /** The panel was rebuilt: connected phones reload themselves (and stay paired). */
  pushBuild(build: string): void {
    this.#broadcast({ type: "build", build });
  }

  /** Disconnects every phone (for example after the pairing token changes). */
  disconnectAll(reason: string): void {
    for (const s of this.#sessions) s.ws.close(CLOSE_AUTH, reason);
  }

  /** The phone that could answer no longer may: it comes back as any other phone. */
  dropAnswerers(): void {
    for (const s of this.#sessions) {
      if (!s.mayAnswer) continue;
      s.mayAnswer = false;
      s.ws.close(1012, "may not answer any more");
    }
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const s of this.#sessions) s.ws.terminate();
    this.#wss.close();
  }

  #accept(ws: WebSocket, ip: string, secure: boolean): void {
    const session: Session = {
      ws,
      ip,
      authed: false,
      secure,
      mayAnswer: false,
      lastSeen: this.#now(),
      client: "phone",
      authTimer: setTimeout(() => ws.close(CLOSE_TIMEOUT, "no hello"), AUTH_TIMEOUT_MS),
    };
    this.#sessions.add(session);

    ws.on("message", (data, isBinary) => {
      session.lastSeen = this.#now();
      if (isBinary) {
        this.#send(session, { type: "error", code: "bad_message", message: "text frames only" });
        return;
      }
      const msg = parseClientMessage(data.toString());
      if (!msg) {
        this.#send(session, { type: "error", code: "bad_message", message: "could not read that message" });
        if (!session.authed) ws.close(CLOSE_AUTH, "bad hello");
        return;
      }
      if (!session.authed) this.#onHello(session, msg);
      else void this.#onMessage(session, msg);
    });

    ws.on("close", () => {
      clearTimeout(session.authTimer);
      this.#sessions.delete(session);
      if (session.authed) {
        log.info(`${session.client} disconnected (${ip})`);
        this.#setAuthedCount(this.#authedCount - 1);
      }
    });

    ws.on("error", () => ws.terminate());
  }

  #onHello(session: Session, msg: ClientMessage): void {
    if (msg.type !== "hello") {
      session.ws.close(CLOSE_AUTH, "say hello first");
      return;
    }
    if (this.#limiter.isBlocked(session.ip)) {
      this.#send(session, { type: "error", code: "rate_limited", message: "Too many wrong pairing codes. Try again later." });
      session.ws.close(CLOSE_RATE_LIMITED, "rate limited");
      return;
    }
    if (!tokensMatch(msg.token, this.#opts.token())) {
      this.#limiter.recordFailure(session.ip);
      log.warn(`wrong pairing code from ${session.ip}`);
      this.#send(session, { type: "error", code: "auth_failed", message: "This phone is not paired. Scan the QR code again." });
      session.ws.close(CLOSE_AUTH, "auth failed");
      return;
    }
    if (msg.protocol !== PROTOCOL_VERSION) {
      // Not an auth failure: the phone keeps its pairing and reloads to get the PC's current panel.
      this.#send(session, { type: "error", code: "protocol", message: "DeskDeck was updated. Reload the page." });
      session.ws.close(CLOSE_PROTOCOL, "panel out of date");
      return;
    }
    clearTimeout(session.authTimer);
    this.#limiter.recordSuccess(session.ip);
    session.authed = true;
    session.client = msg.client ?? "phone";
    session.mayAnswer = this.#opts.mayAnswer?.({ secure: session.secure, client: session.client, secret: msg.secret, code: msg.code }) ?? false;
    log.info(`${session.client} connected (${session.ip}${session.secure ? ", https" : ""})${session.mayAnswer ? ", may answer Claude Code" : ""}`);
    const state: Partial<StateMap> = this.#opts.store.snapshot();
    if (!session.mayAnswer) delete state[ANSWERERS_ONLY];
    this.#send(session, {
      type: "welcome",
      layout: this.#opts.layout(),
      state,
      agent: { ...this.#opts.agent, now: Date.now(), build: this.#opts.build?.(), address: this.#opts.address?.(), answers: session.mayAnswer },
    });
    this.#setAuthedCount(this.#authedCount + 1);
  }

  async #onMessage(session: Session, msg: ClientMessage): Promise<void> {
    switch (msg.type) {
      case "ping":
        this.#send(session, { type: "pong" });
        return;
      case "hello":
        return; // already paired
      case "action":
        return this.#do(session, msg.id, msg.action, () => this.#opts.runAction(msg.action, msg.args ?? {}));
      case "answer":
        return this.#do(session, msg.id, "answer", async () => {
          if (!session.mayAnswer || !this.#opts.answer) throw new Error("This phone may not answer Claude Code");
          await this.#opts.answer(msg);
        });
    }
  }

  async #do(session: Session, id: number, name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
      this.#send(session, { type: "result", id, ok: true });
    } catch (err) {
      const message = errorMessage(err);
      log.warn(`${name} failed: ${message}`);
      this.#send(session, { type: "result", id, ok: false, error: message });
    }
  }

  #setAuthedCount(count: number): void {
    this.#authedCount = count;
    this.#opts.onClientsChanged?.(count);
  }

  #sweep(): void {
    const now = this.#now();
    for (const s of this.#sessions) {
      if (now - s.lastSeen > IDLE_TIMEOUT_MS) s.ws.terminate();
    }
  }

  #send(session: Session, msg: ServerMessage): void {
    if (session.ws.readyState === WebSocket.OPEN) session.ws.send(JSON.stringify(msg));
  }

  #broadcast(msg: ServerMessage, answerersOnly = false): void {
    const text = JSON.stringify(msg);
    for (const s of this.#sessions) {
      if (s.authed && (s.mayAnswer || !answerersOnly) && s.ws.readyState === WebSocket.OPEN) s.ws.send(text);
    }
  }
}
