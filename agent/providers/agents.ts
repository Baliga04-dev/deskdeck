// Your coding agents: which are working, which wait for you, and when to say so. Owns the "agents" topic, and "asks":
// the questions a phone may answer, once you have let one (agent/approver.ts).
// While you are alive in a CS2 round, or a focus timer runs, nothing calls for you; the question comes up afterwards.

import { randomUUID } from "node:crypto";
import type { ActionDef } from "../../shared/deck.ts";
import { isRunning } from "../../shared/focus.ts";
import type { AgentAsk, AgentSession, AgentsState, AnswerMessage } from "../../shared/protocol.ts";
import { answerFor, readAsk, type AskContent } from "../claude/ask.ts";
import { proofOf, type HookEvent, type HookMessage } from "../claude/hook.ts";
import { tokensMatch } from "../hub.ts";
import { createLogger } from "../log.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("agents");
const SWEEP_MS = 60_000;
/** After a no, Claude Code says within a tenth of a second that it goes on. */
const GOES_ON_MS = 3000;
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

/** A hook that waits for the phone's answer, next to Claude Code's own question on the PC. */
interface Waiting extends AskContent {
  id: string;
  tool: string;
  input: unknown;
  /** Lets the hook go: with what it prints for Claude Code, or null when the question is no longer the phone's. */
  reply: (output: string | null) => void;
}

interface Ask extends Pick<AgentSession, "state" | "what"> {
  waiting?: Waiting;
}

interface Session extends AgentSession {
  /** Open questions, by who asked. Shown once Claude Code says nobody is answering. */
  asks: Map<string, Ask>;
  /** The one of them that is shown. */
  shown: Ask | null;
  /** Called when whoever got a no is heard from again. */
  goesOn: { who: string; done: () => void } | null;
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
  /** There is a phone that may answer. Without one no hook is kept waiting. */
  canAnswer?: () => boolean;
  /** What the answers are signed with (see the hook). */
  answerKey?: string;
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
    if (m.event === "end") this.#forget(m.session);
    else this.#apply(this.#session(m), m);
    this.#publish();
    return true;
  }

  /**
   * A question from the hook, which waits for what this resolves to: a signed answer from the phone, or null when you
   * answer on the PC. False when it isn't ours. `gone` fires when the hook itself is no longer there.
   */
  async ask(body: unknown, gone: AbortSignal): Promise<{ output: string; proof: string } | null | false> {
    const m = readMessage(body, this.#o.token);
    if (!m || m.event !== "ask") return false;
    const s = this.#session(m);
    this.#apply(s, m);
    const { tool, input, folder, nonce } = body as Record<string, unknown>;
    const ask = s.asks.get(m.who);
    const key = this.#o.answerKey;
    const content = typeof tool === "string" && this.#o.canAnswer?.() ? readAsk(tool, input, typeof folder === "string" ? folder : "") : null;
    // An ask that is older than the last answer was never put down.
    if (!ask || m.at < s.settledAt || !content || !key || typeof nonce !== "string" || !nonce || gone.aborted) {
      this.#publish();
      return null;
    }
    const output = await new Promise<string | null>((reply) => {
      const waiting: Waiting = { id: randomUUID(), tool: tool as string, input, ...content, reply };
      ask.waiting = waiting;
      // Claude Code ends its hooks when you say no there, or close it.
      gone.addEventListener("abort", () => {
        if (ask.waiting === waiting) this.#letGo(ask);
        this.#publish();
      });
      this.#publish();
    });
    return output === null ? null : { output, proof: proofOf(key, nonce, output) };
  }

  /** The phone's answer. Only the hub calls this, for the one phone that may. */
  async answer({ ask: id, yes, picks }: Pick<AnswerMessage, "ask" | "yes" | "picks">): Promise<void> {
    if (!this.#o.canAnswer?.()) throw new Error("No phone may answer Claude Code");
    const s = [...this.#sessions.values()].find((x) => x.shown?.waiting?.id === id);
    const waiting = s?.shown?.waiting;
    const [who] = [...(s?.asks ?? [])].find(([, a]) => a === s?.shown) ?? [];
    if (!s || !waiting || who === undefined) throw new Error("That question is gone: it was answered on the PC, or Claude moved on");
    const output = answerFor(waiting.input, waiting, { yes, picks });
    log.info(`${waiting.questions.length ? "answered" : yes ? "allowed" : "denied"} from the phone: ${waiting.tool} in ${s.name}`);
    waiting.reply(output);
    delete s.shown!.waiting;
    this.#next(s, who);
    this.#publish();
    if (yes) return;
    await new Promise<void>((done, fail) => {
      const late = setTimeout(() => {
        s.goesOn = null;
        fail(new Error("Claude Code hasn't stopped it. If you had said yes on the PC, that came first. Have a look there"));
      }, GOES_ON_MS);
      s.goesOn = {
        who,
        done: () => {
          clearTimeout(late);
          done();
        },
      };
    });
  }

  /** No phone may answer any more: every question is the PC's again. */
  letGoOfAll(): void {
    for (const s of this.#sessions.values()) for (const ask of s.asks.values()) this.#letGo(ask);
    this.#publish();
  }

  run(def: AgentsAction): void {
    const s = this.#sessions.get(def.session);
    if (!s) throw new Error("That agent is already gone");
    s.seen = true;
    this.#publish();
  }

  #session(m: HookMessage): Session {
    let s = this.#sessions.get(m.session);
    if (!s) {
      const now = this.#now();
      s = { id: m.session, name: m.name, state: "working", what: null, since: now, seen: false, asks: new Map(), shown: null, goesOn: null, heardAt: now, promptAt: 0, settledAt: 0 };
      this.#sessions.set(m.session, s);
    }
    s.heardAt = this.#now();
    return s;
  }

  #forget(id: string): void {
    const s = this.#sessions.get(id);
    if (s) this.#clear(s);
    this.#sessions.delete(id);
  }

  #letGo(ask: Ask | null | undefined): void {
    ask?.waiting?.reply(null);
    delete ask?.waiting;
  }

  #clear(s: Session): void {
    for (const ask of s.asks.values()) this.#letGo(ask);
    s.asks.clear();
  }

  /** Whoever asked has an answer. Shows what else is open, or that Claude is at work. */
  #next(s: Session, who: string): void {
    this.#letGo(s.asks.get(who));
    s.asks.delete(who);
    if (!asking(s)) return;
    const next = [...s.asks.values()].at(-1);
    if (next) this.#show(s, next);
    else this.#set(s, "working");
  }

  #show(s: Session, ask: Ask): void {
    const before = s.shown;
    this.#set(s, ask.state, ask.what);
    // Two questions can read the same in one line, and still be two.
    if (before && before !== ask) Object.assign(s, { since: this.#now(), seen: false });
    s.shown = ask;
  }

  #apply(s: Session, m: HookMessage): void {
    // A helper that asks or gets its answer says nothing about the others. The rest is about the whole session.
    if (s.goesOn && m.event !== "waiting" && (s.goesOn.who === m.who || (m.event !== "ask" && m.event !== "answered"))) {
      s.goesOn.done();
      s.goesOn = null;
    }
    switch (m.event) {
      case "prompt":
        // Claude can move to another folder as it works; the one you started in is the one you know it by.
        s.name = m.name;
        s.promptAt = m.at;
        s.settledAt = m.at;
        this.#clear(s);
        return this.#set(s, "working");
      case "ask":
        if (m.at < s.settledAt) return;
        // One at a time each: a new question means the one before has its answer.
        this.#letGo(s.asks.get(m.who));
        s.asks.delete(m.who);
        s.asks.set(m.who, { state: m.question ? "question" : "permission", what: m.what ?? null });
        return;
      case "waiting": {
        // Sent just as you answered.
        if (m.at < s.settledAt) return;
        // Asking to reach the network is the one question that comes without its details.
        const ask = [...s.asks.values()].at(-1);
        return ask ? this.#show(s, ask) : this.#set(s, "permission");
      }
      case "answered":
        s.settledAt = Math.max(s.settledAt, m.at);
        return this.#next(s, m.who);
      case "paused":
        return this.#set(s, "working", "Waiting for its helpers");
      case "done":
      case "stopped":
      case "interrupted":
        // The end of a turn, arriving after the next one began.
        if (m.at < s.promptAt) return;
        this.#clear(s);
        s.settledAt = m.at;
        this.#set(s, m.event === "stopped" ? "stopped" : "done", m.what ?? null);
        // You stopped it yourself, so you know.
        if (m.event === "interrupted") s.seen = true;
    }
  }

  #set(s: Session, state: AgentSession["state"], what: string | null = null): void {
    s.shown = null;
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
      if (now - s.heardAt > (s.state === "done" ? FORGET_DONE_MS : FORGET_MS)) this.#forget(s.id);
    }
    // Who waits for you comes first, longest wait on top; then who is working; then the latest to finish.
    const rank = (s: Session) => (asking(s) || s.state === "stopped" ? 0 : s.state === "working" ? 1 : 2);
    const sessions = [...this.#sessions.values()]
      .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.since - a.since : a.since - b.since))
      .slice(0, MAX_SESSIONS)
      .map(({ id, name, state, what, since, seen }): AgentSession => ({ id, name, state, what, since, seen }));
    const state: AgentsState = { sessions, quiet: this.#quiet() };
    const asks = sessions.flatMap(({ id }): AgentAsk[] => {
      const waiting = this.#sessions.get(id)!.shown?.waiting;
      return waiting ? [{ id: waiting.id, session: id, parts: waiting.parts, questions: waiting.questions }] : [];
    });
    // The question first: when the one line about it arrives, the phone has the rest.
    this.#o.store.set("asks", asks.length ? asks : null);
    this.#o.store.set("agents", state);
  }
}
