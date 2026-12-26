// The volume of each program on this PC. Owns the "mixer" topic, and reads it only while a phone looks at it.

import type { ActionDef } from "../../shared/deck.ts";
import type { MixerApp } from "../../shared/protocol.ts";
import { createLogger, errorMessage } from "../log.ts";
import { AppGoneError, type Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import { Poller, type Provider } from "./provider.ts";

const log = createLogger("mixer");
const READ_EVERY_MS = 1000;
/** A phone that looks at the mixer says so every few seconds; this long after the last time, nobody does. */
const WATCH_HOLD_MS = 7000;
const STALE_AFTER_FAILURES = 5;

export type MixerAction = Extract<ActionDef, { type: "mixer" }>;
export interface MixerControl {
  run(def: MixerAction): Promise<void>;
}

/**
 * Puts programs where you saw them last, so a strip is never somewhere else than a moment ago: `places` is every id seen
 * so far, in order. New programs come after the others, by name.
 */
export function keepPlaces(places: readonly string[], apps: readonly MixerApp[]): { places: string[]; apps: MixerApp[] } {
  const seen = new Set(places);
  const fresh = apps.filter((a) => !seen.has(a.id)).sort((a, b) => a.name.localeCompare(b.name, "en"));
  const next = [...places, ...fresh.map((a) => a.id)];
  const place = new Map(next.map((id, i) => [id, i]));
  return { places: next, apps: [...apps].sort((a, b) => place.get(a.id)! - place.get(b.id)!) };
}

export class MixerProvider implements Provider, MixerControl {
  readonly name = "mixer";
  #store: StateStore;
  #platform: Platform;
  #now: () => number;
  #poller = new Poller(READ_EVERY_MS, () => this.#tick());
  #until = 0;
  #places: string[] = [];
  #failures = 0;
  #lastError = "";

  constructor(store: StateStore, platform: Platform, now: () => number = Date.now) {
    this.#store = store;
    this.#platform = platform;
    this.#now = now;
    this.#store.set("mixer", null);
  }

  /** Nothing to do until a phone asks. */
  start(): void {}

  /** The last list stays in the store: coming back to the page shows it at once, and a moment later what is true now. */
  stop(): void {
    this.#poller.stop();
  }

  status(): string {
    if (!this.#poller.running) return "nobody is looking";
    if (this.#failures > 0) return `failing: ${this.#lastError}`;
    return `${this.#store.get("mixer")?.apps.length ?? 0} programs`;
  }

  async run(def: MixerAction): Promise<void> {
    if (def.command === "watch") {
      this.#until = this.#now() + WATCH_HOLD_MS;
      this.#poller.start();
      return;
    }
    const app = def.app;
    if (!app) throw new Error(`"${def.command}" needs an "app"`);
    try {
      if (def.command === "toggleMute") {
        const current = (await this.#platform.mixer())?.find((a) => a.id === app);
        if (!current) throw new AppGoneError(app);
        await this.#platform.setMixer(app, { muted: !current.muted });
      } else {
        if (def.level === undefined) throw new Error('"set" needs a "level"');
        // Turning a muted program up means you want to hear it, as with the PC's own volume.
        await this.#platform.setMixer(app, def.level > 0 ? { volume: def.level, muted: false } : { volume: 0 });
      }
    } catch (err) {
      if (!(err instanceof AppGoneError)) throw err;
      throw new AppGoneError(this.#store.get("mixer")?.apps.find((a) => a.id === app)?.name ?? app);
    } finally {
      await this.#read();
    }
  }

  async #tick(): Promise<void> {
    if (this.#now() > this.#until) return this.#poller.stop();
    await this.#read();
  }

  async #read(): Promise<void> {
    let apps: MixerApp[] | null;
    try {
      apps = await this.#platform.mixer();
      this.#failures = 0;
    } catch (err) {
      this.#failures++;
      this.#lastError = errorMessage(err);
      if (this.#failures === 1) log.warn(`could not read the volume mixer: ${this.#lastError}`);
      if (this.#failures === STALE_AFTER_FAILURES) this.#store.set("mixer", null);
      return;
    }
    // Not a PC with a mixer DeskDeck can read.
    if (!apps) return this.#store.set("mixer", null);
    const kept = keepPlaces(this.#places, apps);
    this.#places = kept.places;
    this.#store.set("mixer", { apps: kept.apps });
  }
}
