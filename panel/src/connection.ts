// One WebSocket to the agent: pairing hello, reconnect with backoff, keep-alive, action results.

import {
  CLOSE_AUTH,
  CLOSE_PROTOCOL,
  CLOSE_RATE_LIMITED,
  PROTOCOL_VERSION,
  WS_PATH,
  type ActionArgs,
  type ClientMessage,
  type ServerMessage,
} from "../../shared/protocol.ts";

/** "outdated": the PC runs a newer DeskDeck; the page should reload (the pairing stays). */
export type ConnStatus = "connecting" | "online" | "offline" | "unpaired" | "outdated";

interface Options {
  token: string;
  /** Only over https: this phone's own secret, and the code that makes it count (agent/approver.ts). */
  secret?: string;
  code?: string;
  onMessage: (msg: ServerMessage) => void;
  onStatus: (status: ConnStatus, detail?: string) => void;
}

const ACTION_TIMEOUT_MS = 6000;
const UPLOAD_TIMEOUT_MS = 20_000;
const PING_MS = 15_000;
const MAX_BACKOFF_MS = 5000;

export class Connection {
  #opts: Options;
  #ws: WebSocket | null = null;
  #backoff = 500;
  #retry: number | undefined;
  #ping: number | undefined;
  #nextId = 1;
  #pending = new Map<number, { resolve: () => void; reject: (err: Error) => void; timer: number }>();
  #stopped = false;

  constructor(opts: Options) {
    this.#opts = opts;
    document.addEventListener("visibilitychange", () => {
      // Screen back on: reconnect right away instead of waiting for the backoff.
      if (document.visibilityState === "visible" && !this.#ws && !this.#stopped) {
        clearTimeout(this.#retry);
        this.#connect();
      }
    });
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
  }

  action(action: string, args?: ActionArgs): Promise<void> {
    return this.#request((id) => ({ type: "action", id, action, args }));
  }

  /** A yes, a no or the picked options for what Claude Code asks. */
  answer(ask: string, yes: boolean, picks?: number[][]): Promise<void> {
    return this.#request((id) => ({ type: "answer", id, ask, yes, picks }));
  }

  #request(make: (id: number) => ClientMessage): Promise<void> {
    const ws = this.#ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Not connected to the PC"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("The PC did not answer"));
      }, ACTION_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send(make(id));
    });
  }

  /** Sends a picture to be saved on the PC, over HTTP: the socket only takes small messages. */
  async savePicture(png: Blob): Promise<string> {
    const giveUp = new AbortController();
    const timer = window.setTimeout(() => giveUp.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const headers = { Authorization: `Bearer ${this.#opts.token}`, "Content-Type": "image/png" };
      const res = await fetch("/pictures", { method: "POST", headers, body: png, signal: giveUp.signal }).catch(() => null);
      if (!res) throw new Error("The picture didn't get to the PC. Try again");
      const text = await res.text();
      if (!res.ok) throw new Error(text || "The PC couldn't save the picture");
      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  #connect(): void {
    this.#opts.onStatus("connecting");
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}${WS_PATH}`);
    this.#ws = ws;

    ws.onopen = () => {
      const { token, secret, code } = this.#opts;
      this.#send({ type: "hello", token, protocol: PROTOCOL_VERSION, client: describeDevice(), secret, code });
    };

    ws.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type === "welcome") {
        this.#backoff = 500;
        this.#opts.onStatus("online");
        clearInterval(this.#ping);
        this.#ping = window.setInterval(() => this.#send({ type: "ping" }), PING_MS);
      }
      if (msg.type === "result") {
        const pending = this.#pending.get(msg.id);
        if (!pending) return;
        this.#pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) pending.resolve();
        else pending.reject(new Error(msg.error ?? "Action failed"));
        return;
      }
      this.#opts.onMessage(msg);
    };

    ws.onclose = (event) => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      clearInterval(this.#ping);
      for (const [id, p] of this.#pending) {
        clearTimeout(p.timer);
        p.reject(new Error("Lost the connection to the PC"));
        this.#pending.delete(id);
      }
      if (event.code === CLOSE_PROTOCOL) {
        this.#stopped = true;
        this.#opts.onStatus("outdated");
        return;
      }
      // Only a token the PC actually rejected means "not paired"; anything else is worth retrying.
      if (event.code === CLOSE_AUTH && event.reason === "auth failed") {
        this.#stopped = true;
        this.#opts.onStatus("unpaired", event.reason);
        return;
      }
      this.#opts.onStatus("offline");
      const delay = event.code === CLOSE_RATE_LIMITED ? 60_000 : this.#backoff;
      this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF_MS);
      this.#retry = window.setTimeout(() => this.#connect(), delay);
    };
  }

  #send(msg: ClientMessage): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(msg));
  }
}

function describeDevice(): string {
  const ua = navigator.userAgent;
  const model = /;\s*(SM-[A-Z0-9]+)/i.exec(ua)?.[1];
  if (model) return `Samsung ${model}`;
  if (/Android/i.test(ua)) return "Android phone";
  if (/iPhone|iPad/i.test(ua)) return "iPhone";
  return "browser";
}
