// Your coding agents: which are working, which wait for you, and when to say so. Owns the "agents" topic.
// While you are alive in a CS2 round, or a focus timer runs, nothing calls for you; the question comes up afterwards.

import type { ActionDef } from "../../shared/deck.ts";
import { isRunning } from "../../shared/focus.ts";
import type { AgentSession, AgentsState } from "../../shared/protocol.ts";
import type { HookEvent, HookMessage } from "../claude/hook.ts";
import { tokensMatch } from "../hub.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const SWEEP_MS = 60_000;
/** A session that closed without saying so (the PC slept, the terminal was killed) goes after this long. */
export const FORGET_MS = 12 * 3600_000;
/** Finished work is news for a while, not all day. */
export const FORGET_DONE_MS = 2 * 3600_000;
const MAX_SESSIONS = 12;

const EVENTS: readonly HookEvent[] = ["prompt", "ask", "waiting", "answered", "paused", "done", "stopped", "interrupted", "end"];

export type AgentsAction = Extract<ActionDef, { type: "agents" }>;
export interface AgentsControl {
  run(def: AgentsAction): void;
}

type Ask = Pick<AgentSession, "state" | "what">;

interface Session extends AgentSession {
  /** Open questions, by who asked. Shown once Claude Code says nobody is answering. */
  asks: Map<string, Ask>;
  heardAt: number;
  promptAt: number;
  /** When the last question was dealt with. */
  settledAt: number;
}

export interface AgentsOptions {
  store: StateStore;
  token: string;
  /** Hold questions back while you are alive in a round. A focus timer always does: you started it for that. */
  betweenRounds: () => boolean;
  now?: () => number;
}

const asking = (s: Pick<AgentSession, "state">) => s.state === "permission" || s.state === "question";
const text = (v: unknown, max = 200) => (typeof v === "string" && v ? v.slice(0, max) : null);

function readMessage(body: unknown, token: string): HookMessage | null {
  if (typeof body !== "object" || body === null) return null;
  const m = body as Record<string, unknown>;
  if (typeof m.token !== "string" || !tokensMatch(m.token, token)) return null;
  const session = text(m.session);
  const event = EVENTS.find((e) => e === m.event);
  if (!session || !event || typeof m.at !== "number" || !Number.isFinite(m.at)) return null;
  return { session, event, name: text(m.name) ?? "Claude Code", who: text(m.who) ?? "main", question: m.question === true, what: text(m.what) ?? undefined, at: m.at };
}

export class AgentsProvider implements Provider, AgentsControl {
  readonly name = "agents";
  #o: AgentsOptions;
  #now: () => number;
  #sessions = new Map<string, Session>();
  #timer: NodeJS.Timeout | null = null;

  constructor(opts: AgentsOptions) {
    this.#o = opts;
    this.#now = opts.now ?? Date.now;
    opts.store.onChange((topic) => (topic === "show" || topic === "focus") && this.#publish());
    this.#publish();
  }

  // Claude Code reports whether or not a phone is looking, so only the tidying up starts and stops.
  start(): void {
    this.#timer ??= setInterval(() => this.#publish(), SWEEP_MS);
    this.#publish();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  status(): string {
    return `${this.#sessions.size} session${this.#sessions.size === 1 ? "" : "s"}${this.#quiet() ? ", holding questions back" : ""}`;
  }

  /** A message from the hook. False when it isn't ours. */
  receive(body: unknown): boolean {
    const m = readMessage(body, this.#o.token);
    if (!m) return false;
    if (m.event === "end") this.#sessions.delete(m.session);
    else this.#apply(this.#session(m), m);
    this.#publish();
    return true;
  }

  run(def: AgentsAction): void {
    const s = this.#sessions.get(def.session);
    if (!s) throw new Error("That session is already gone");
    s.seen = true;
    this.#publish();
  }

  #session(m: HookMessage): Session {
    let s = this.#sessions.get(m.session);
    if (!s) {
      const now = this.#now();
      s = { id: m.session, name: m.name, state: "working", what: null, since: now, seen: false, asks: new Map(), heardAt: now, promptAt: 0, settledAt: 0 };
      this.#sessions.set(m.session, s);
    }
    s.heardAt = this.#now();
    return s;
  }

  #apply(s: Session, m: HookMessage): void {
    switch (m.event) {
      case "prompt":
        // Claude can move to another folder as it works; the one you started in is the one you know it by.
        s.name = m.name;
        s.promptAt = m.at;
        s.settledAt = m.at;
        s.asks.clear();
        return this.#set(s, "working");
      case "ask":
        if (m.at >= s.settledAt) s.asks.set(m.who, { state: m.question ? "question" : "permission", what: m.what ?? null });
        return;
      case "waiting": {
        // Sent just as you answered.
        if (m.at < s.settledAt) return;
        // Asking to reach the network is the one question that comes without its details.
        const ask = [...s.asks.values()].at(-1) ?? { state: "permission", what: null };
        return this.#set(s, ask.state, ask.what);
      }
      case "answered": {
        s.asks.delete(m.who);
        s.settledAt = Math.max(s.settledAt, m.at);
        if (!asking(s)) return;
        const next = [...s.asks.values()].at(-1);
        return next ? this.#set(s, next.state, next.what) : this.#set(s, "working");
      }
      case "paused":
        return this.#set(s, "working", "Waiting for its helpers");
      case "done":
      case "stopped":
      case "interrupted":
        // The end of a turn, arriving after the next one began.
        if (m.at < s.promptAt) return;
        s.asks.clear();
        s.settledAt = m.at;
        this.#set(s, m.event === "stopped" ? "stopped" : "done", m.what ?? null);
        // You stopped it yourself, so you know.
        if (m.event === "interrupted") s.seen = true;
    }
  }

  #set(s: Session, state: AgentSession["state"], what: string | null = null): void {
    if (s.state === state && s.what === what) return;
    Object.assign(s, { state, what, since: this.#now(), seen: false });
  }

  #quiet(): boolean {
    const { store, betweenRounds } = this.#o;
    return isRunning(store.get("focus")) || (betweenRounds() && store.get("show")?.cs2.playing === true);
  }

  #publish(): void {
    const now = this.#now();
    for (const s of this.#sessions.values()) {
      if (now - s.heardAt > (s.state === "done" ? FORGET_DONE_MS : FORGET_MS)) this.#sessions.delete(s.id);
    }
    // Who waits for you comes first, longest wait on top; then who is working; then the latest to finish.
    const rank = (s: Session) => (asking(s) || s.state === "stopped" ? 0 : s.state === "working" ? 1 : 2);
    const sessions = [...this.#sessions.values()]
      .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.since - a.since : a.since - b.since))
      .slice(0, MAX_SESSIONS)
      .map(({ id, name, state, what, since, seen }): AgentSession => ({ id, name, state, what, since, seen }));
    const state: AgentsState = { sessions, quiet: this.#quiet() };
    this.#o.store.set("agents", state);
  }
}
