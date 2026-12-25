// The focus timer. Owns the "focus" topic. While it runs, agents' questions wait as they do in a CS2 round
// (agents.ts), and what chat says to you is kept for afterwards (missed.ts).

import type { ActionDef } from "../../shared/deck.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const MINUTE = 60_000;
/** Long enough for any sitting, and it keeps "+5 min" from piling up. */
export const MAX_MINUTES = 240;
/** "25 minutes done" is news for a while, then the slot is needed for something else. */
export const OVER_MS = 5 * MINUTE;
/** A pause that nobody ends would keep the slot, and what chat said, for good. */
export const PAUSE_MS = 120 * MINUTE;

export type FocusAction = Extract<ActionDef, { type: "focus" }>;
export interface FocusControl {
  run(def: FocusAction): void;
}

/** In ms. Runs while `endsAt` is set, is over once `left` is 0, and is paused otherwise. */
interface Timer {
  total: number;
  endsAt: number | null;
  left: number;
}

export class FocusProvider implements Provider, FocusControl {
  readonly name = "focus";
  #store: StateStore;
  #now: () => number;
  #timer: Timer | null = null;
  #wake: NodeJS.Timeout | null = null;

  constructor(store: StateStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
    this.#set(null);
  }

  /** A PC that was asleep may have slept through the end. */
  start(): void {
    this.#look();
  }

  // The time runs on when no phone is looking.
  stop(): void {}

  status(): string {
    const t = this.#timer;
    if (!t) return "no timer";
    if (t.endsAt !== null) return `${Math.ceil((t.endsAt - this.#now()) / MINUTE)} min left`;
    return t.left ? "paused" : "over";
  }

  run(def: FocusAction): void {
    this.#look();
    const t = this.#timer;
    const minutes = Math.min(MAX_MINUTES, def.minutes ?? 0) * MINUTE;
    switch (def.command) {
      case "start":
        if (!minutes) throw new Error('needs "minutes"');
        return this.#go(minutes, minutes);
      case "end":
        return this.#set(null);
      case "close":
        // Another phone may have started the next one just before.
        if (t && !t.left && t.endsAt === null) this.#set(null);
        return;
    }
    if (!t) throw new Error("There is no focus timer running");
    // Two phones, or a tap just as the time runs out: what is so already is no mistake.
    switch (def.command) {
      case "pause":
        if (t.endsAt !== null) this.#set({ total: t.total, endsAt: null, left: t.endsAt - this.#now() });
        return;
      case "resume":
        if (t.endsAt === null && t.left) this.#go(t.total, t.left);
        return;
      case "add": {
        const paused = t.endsAt === null && t.left > 0;
        const left = Math.min(MAX_MINUTES * MINUTE, (t.endsAt === null ? t.left : t.endsAt - this.#now()) + minutes);
        const total = Math.min(MAX_MINUTES * MINUTE, t.total + minutes);
        if (paused) this.#set({ total, endsAt: null, left });
        // Also when it ran out a moment ago: you asked for more time, so it goes on.
        else this.#go(total, left);
      }
    }
  }

  #go(total: number, left: number): void {
    this.#set({ total, endsAt: this.#now() + left, left });
  }

  /** Moves on if the time for it has come. */
  #look(): void {
    const t = this.#timer;
    if (t?.endsAt && this.#now() >= t.endsAt) this.#set({ total: t.total, endsAt: null, left: 0 });
  }

  #set(t: Timer | null): void {
    this.#timer = t;
    if (this.#wake) clearTimeout(this.#wake);
    this.#wake = null;
    if (t) {
      const running = t.endsAt !== null;
      this.#wake = setTimeout(() => {
        if (!running) return this.#set(null);
        this.#look();
        // Fired early, because the PC's clock was put back.
        if (this.#timer === t) this.#set(t);
      }, t.endsAt !== null ? t.endsAt - this.#now() : t.left ? PAUSE_MS : OVER_MS);
      this.#wake.unref();
    }
    this.#store.set("focus", t && {
      total: Math.round(t.total / 1000),
      endsAt: t.endsAt,
      left: t.endsAt === null ? Math.ceil(t.left / 1000) : 0,
      over: t.endsAt === null && !t.left,
    });
  }
}
