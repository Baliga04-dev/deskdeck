// Small choices worth remembering across restarts (Auto on or off, the chosen stream details).
// Kept in config/local.json, which git ignores.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ShowView } from "../../shared/deck.ts";

export interface LocalChoices {
  auto: boolean;
  /** The mic was muted by hand before going away, so coming back leaves it muted. */
  micWasMuted: boolean;
  /** Where "I'm back" returns to when Auto is off. */
  previous: ShowView | null;
  kitSet: string;
  kitTitle: number;
}

const DEFAULTS: LocalChoices = { auto: true, micWasMuted: false, previous: null, kitSet: "", kitTitle: 0 };

export class LocalStore {
  #path: string | null;
  #data: LocalChoices;

  /** `null` keeps everything in memory (demo, tests). */
  constructor(path: string | null) {
    this.#path = path;
    let saved: Partial<LocalChoices> = {};
    try {
      if (path && existsSync(path)) saved = JSON.parse(readFileSync(path, "utf8")) as Partial<LocalChoices>;
    } catch {
      // unreadable: start from the defaults
    }
    this.#data = { ...DEFAULTS, ...saved };
  }

  get data(): Readonly<LocalChoices> {
    return this.#data;
  }

  set(change: Partial<LocalChoices>): void {
    const next = { ...this.#data, ...change };
    if (JSON.stringify(next) === JSON.stringify(this.#data)) return;
    this.#data = next;
    if (this.#path) writeFileSync(this.#path, JSON.stringify(next, null, 2) + "\n");
  }
}
