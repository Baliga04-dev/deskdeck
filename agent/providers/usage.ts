// How much of Claude's usage limits is gone, as Claude Code last said. Owns the "usage" topic.
// Claude Code only speaks up when a session here gets a reply. What you use elsewhere (the web, your phone) counts too and
// shows with the next reply, so what is known can be old; the panel says how old.

import { readFileSync, writeFileSync } from "node:fs";
import type { UsageState, UsageWindow } from "../../shared/protocol.ts";
import type { StatusMessage } from "../claude/status.ts";
import { tokensMatch } from "../hub.ts";
import { createLogger, errorMessage } from "../log.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("usage");
const HOUR = 3600_000;
export const SESSION_MS = 5 * HOUR;
export const WEEK_MS = 7 * 24 * HOUR;
/** This PC's clock and Claude's can differ a little. */
const SLACK_MS = HOUR / 2;

export interface UsageOptions {
  store: StateStore;
  token: string;
  /** Where the last word is kept, so a restart doesn't lose it. null keeps it in memory. */
  path: string | null;
  now?: () => number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** undefined when it can't be right. null when it isn't there, or over already. */
function readWindow(raw: unknown, length: number, now: number): UsageWindow | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isObj(raw)) return undefined;
  const { used, resetsAt } = raw;
  if (typeof used !== "number" || !(used >= 0 && used <= 100)) return undefined;
  if (typeof resetsAt !== "number" || !(resetsAt > 0 && resetsAt <= now + length + SLACK_MS)) return undefined;
  return resetsAt > now ? { used, resetsAt } : null;
}

function readMessage(body: unknown, now: number): StatusMessage | null {
  if (!isObj(body) || typeof body.at !== "number" || !(body.at > 0)) return null;
  const session = readWindow(body.session, SESSION_MS, now);
  const week = readWindow(body.week, WEEK_MS, now);
  // A clock in WSL can run ahead of the one on Windows.
  return session === undefined || week === undefined ? null : { session, week, at: Math.min(body.at, now) };
}

/** The same at a later time. A limit that has started again is at zero, and after a week without a word nothing is known. */
export function later(state: UsageState, now: number): UsageState {
  if (now - state.at > WEEK_MS) return { session: null, week: null, at: state.at };
  const renew = (w: UsageWindow | null) => (w && w.resetsAt <= now && w.used ? { ...w, used: 0 } : w);
  return { session: renew(state.session), week: renew(state.week), at: state.at };
}

export class UsageProvider implements Provider {
  readonly name = "usage";
  #o: UsageOptions;
  #now: () => number;
  #state: UsageState | null = null;
  #running = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(opts: UsageOptions) {
    this.#o = opts;
    this.#now = opts.now ?? Date.now;
    this.#state = this.#load();
    this.#publish();
  }

  // Claude Code reports whether or not a phone is looking, so only the clock starts and stops.
  start(): void {
    this.#running = true;
    this.#publish();
  }

  stop(): void {
    this.#running = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  status(): string {
    if (!this.#state) return "nothing heard yet";
    const { session, week, at } = this.#state;
    return session || week ? `heard ${Math.round((this.#now() - at) / 60_000)} min ago` : "linked, no limits heard yet";
  }

  /** A message from agent/claude/status.ts. False when it isn't ours. */
  receive(body: unknown): boolean {
    if (!isObj(body) || typeof body.token !== "string" || !tokensMatch(body.token, this.#o.token)) return false;
    const m = readMessage(body, this.#now());
    if (!m) return false;
    const before = this.#state;
    // Sessions report side by side, and one that has been idle can repeat what it heard long ago.
    if (before && (m.at < before.at || (!m.session && !m.week))) return true;
    // One that is missing hasn't changed as far as anyone has said.
    this.#state = { session: m.session ?? before?.session ?? null, week: m.week ?? before?.week ?? null, at: m.at };
    this.#publish();
    this.#save();
    return true;
  }

  #publish(): void {
    const now = this.#now();
    if (this.#state) this.#state = later(this.#state, now);
    this.#o.store.set("usage", this.#state);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const next = [this.#state?.session, this.#state?.week].flatMap((w) => (w && w.resetsAt > now ? [w.resetsAt - now] : []));
    if (this.#running && next.length) this.#timer = setTimeout(() => this.#publish(), Math.min(...next));
  }

  #load(): UsageState | null {
    if (!this.#o.path) return null;
    try {
      const saved = JSON.parse(readFileSync(this.#o.path, "utf8")) as UsageState;
      const now = this.#now();
      // One that ended while DeskDeck was off has started again, and that is worth showing.
      const read = (w: UsageWindow | null, length: number) => (w && w.resetsAt <= now ? { used: 0, resetsAt: Number(w.resetsAt) } : readWindow(w, length, now) ?? null);
      return Number.isFinite(saved.at) ? { session: read(saved.session, SESSION_MS), week: read(saved.week, WEEK_MS), at: Math.min(saved.at, now) } : null;
    } catch {
      // Not there yet, or unreadable: the next reply says it again.
      return null;
    }
  }

  #save(): void {
    if (!this.#o.path) return;
    try {
      writeFileSync(this.#o.path, JSON.stringify(this.#state) + "\n");
    } catch (err) {
      log.warn(`couldn't keep Claude's limits for after a restart: ${errorMessage(err)}`);
    }
  }
}
