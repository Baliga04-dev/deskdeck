// The volume of each program on this PC. Owns the "mixer" topic, and reads it only while a phone looks at it.

import type { ActionDef } from "../../shared/deck.ts";
import type { Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

export type MixerAction = Extract<ActionDef, { type: "mixer" }>;
export interface MixerControl {
  run(def: MixerAction): Promise<void>;
}

export class MixerProvider implements Provider, MixerControl {
  readonly name = "mixer";
  #store: StateStore;
  #platform: Platform;

  constructor(store: StateStore, platform: Platform) {
    this.#store = store;
    this.#platform = platform;
    this.#store.set("mixer", null);
  }

  start(): void {}
  stop(): void {}
  status(): string {
    return `nobody is looking (${this.#platform.name})`;
  }

  async run(_def: MixerAction): Promise<void> {}
}
