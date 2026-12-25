// What chat said to you while you were alive in a CS2 round or in focus. Owns the "missed" topic: empty meanwhile, and
// there afterwards. What a round kept goes when the next one starts, or after a while; what a focus timer kept stays
// until you have seen it or play a round.

import { inFocus } from "../../shared/focus.ts";
import { pick, worth } from "../../shared/missed.ts";
import type { ChatMessage, MissedState } from "../../shared/protocol.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

/** After the last round of a match no next one clears the list, so it goes by itself. */
export const KEEP_MS = 5 * 60_000;
/** YouTube chat is fetched every few seconds, so what was said before you died can arrive after it. */
const LATE_MS = 15_000;
/** Connecting to a chat brings its last lines along. Older than this they aren't from this round, even if a clock is off. */
const BACKLOG_MS = 60_000;
/** More than the phone has room for, even upright. */
export const MAX_MISSED = 12;

export interface MissedControl {
  seen(): void;
}

export class MissedProvider implements Provider, MissedControl {
  readonly name = "missed";
  #store: StateStore;
  #now: () => number;
  /** Either of these keeps the list back; they can overlap. */
  #playing = false;
  #focus = false;
  #from: MissedState["from"] = "round";
  /** When you were last gone from chat, and since when you are back. */
  #inAt = 0;
  #outAt = 0;
  /** Messages looked at already. Never more than the chat topic holds, which is what they are compared with. */
  #known = new Set<string>();
  /** All that count. In a long focus, a chat that connects again brings back lines the chat topic has long let go of. */
  #counted = new Set<string>();
  /** The ones that matter most. */
  #list: ChatMessage[] = [];
  #timer: NodeJS.Timeout | null = null;

  constructor(store: StateStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
    store.onChange((topic) => {
      if (topic === "show" || topic === "focus") this.#look();
      if (topic === "chat") this.#listen();
    });
    this.#publish();
  }

  // Rounds, focus and chat come in by themselves; there is nothing to poll.
  start(): void {}
  stop(): void {}

  status(): string {
    return this.#away ? `keeping ${this.#counted.size} for later` : `${this.#counted.size} to read`;
  }

  /** You've read them. */
  seen(): void {
    if (this.#away) return;
    this.#outAt = 0;
    this.#clear();
  }

  get #away(): boolean {
    return this.#playing || this.#focus;
  }

  #look(): void {
    const playing = this.#store.get("show")?.cs2.playing === true;
    const timer = this.#store.get("focus");
    const focus = inFocus(timer);
    if (playing === this.#playing && focus === this.#focus) return;
    const was = this.#away;
    // Not while there is a timer, even one that is over: its view covers the list, so nobody has seen it yet.
    const nextRound = playing && !this.#playing && !timer;
    if (focus) this.#from = "focus";
    else if (nextRound) this.#from = "round";
    this.#playing = playing;
    this.#focus = focus;

    if (this.#away) {
      if (!was) this.#inAt = this.#now();
      if (nextRound) this.#clear();
      else this.#hold();
      return;
    }
    this.#outAt = this.#now();
    this.#publish();
    if (this.#from === "focus") return;
    this.#timer = setTimeout(() => this.#clear(), KEEP_MS);
    this.#timer.unref();
  }

  #listen(): void {
    const messages = this.#store.get("chat")?.messages ?? [];
    const fresh = messages.filter((m) => !this.#known.has(m.id));
    this.#known = new Set(messages.map((m) => m.id));
    if (!this.#away && this.#now() - this.#outAt > LATE_MS) return;
    const missed = fresh.filter(
      (m) => worth(m) > 0 && !this.#counted.has(m.id) && m.at > this.#inAt - BACKLOG_MS && (this.#away || m.at <= this.#outAt),
    );
    if (!missed.length) return;
    for (const m of missed) this.#counted.add(m.id);
    this.#list = pick([...this.#list, ...missed], MAX_MISSED);
    if (!this.#away) this.#publish();
  }

  /** Out of sight, but kept. */
  #hold(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#publish();
  }

  #clear(): void {
    this.#list = [];
    this.#counted.clear();
    this.#hold();
  }

  #publish(): void {
    const from = this.#from;
    this.#store.set("missed", this.#away ? { from, messages: [], total: 0 } : { from, messages: this.#list, total: this.#counted.size });
  }
}
