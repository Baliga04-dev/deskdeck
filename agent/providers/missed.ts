// What chat said to you while you were alive in a CS2 round. Owns the "missed" topic: empty while you play, there when
// you are out of the round, and gone again when the next one starts.

import { pick, worth } from "../../shared/missed.ts";
import type { ChatMessage } from "../../shared/protocol.ts";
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
  #playing = false;
  /** When you went into the last round, and when you were out of it. */
  #inAt = 0;
  #outAt = 0;
  /** Messages looked at already. Never more than the chat topic holds, which is what they are compared with. */
  #known = new Set<string>();
  #list: ChatMessage[] = [];
  #timer: NodeJS.Timeout | null = null;

  constructor(store: StateStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
    store.onChange((topic) => {
      if (topic === "show") this.#round();
      if (topic === "chat") this.#listen();
    });
    this.#publish();
  }

  // Rounds and chat come in by themselves; there is nothing to poll.
  start(): void {}
  stop(): void {}

  status(): string {
    return this.#playing ? `keeping ${this.#list.length} for after the round` : `${this.#list.length} to read`;
  }

  /** You've read them. */
  seen(): void {
    if (this.#playing) return;
    this.#outAt = 0;
    this.#clear();
  }

  #round(): void {
    const playing = this.#store.get("show")?.cs2.playing === true;
    if (playing === this.#playing) return;
    this.#playing = playing;
    if (playing) {
      this.#inAt = this.#now();
      this.#clear();
      return;
    }
    this.#outAt = this.#now();
    this.#publish();
    this.#timer = setTimeout(() => this.#clear(), KEEP_MS);
    this.#timer.unref();
  }

  #listen(): void {
    const messages = this.#store.get("chat")?.messages ?? [];
    const fresh = messages.filter((m) => !this.#known.has(m.id));
    this.#known = new Set(messages.map((m) => m.id));
    if (!this.#playing && this.#now() - this.#outAt > LATE_MS) return;
    const missed = fresh.filter((m) => worth(m) > 0 && m.at > this.#inAt - BACKLOG_MS && (this.#playing || m.at <= this.#outAt));
    if (!missed.length) return;
    this.#list.push(...missed);
    if (!this.#playing) this.#publish();
  }

  #clear(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#list = [];
    this.#publish();
  }

  #publish(): void {
    this.#store.set("missed", this.#playing ? { from: "round", messages: [], total: 0 } : { from: "round", messages: pick(this.#list, MAX_MISSED), total: this.#list.length });
  }
}
