// Writes down what happens in a stream and sums it up when it ends. Owns the "recap" topic.

import type { ActionDef } from "../../shared/deck.ts";
import type { Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

export type RecapAction = Extract<ActionDef, { type: "recap" }>;
export interface RecapControl {
  run(def: RecapAction): Promise<void>;
}

export interface RecapOptions {
  store: StateStore;
  platform: Platform;
  /** Where the last stream is kept, so a restart doesn't lose it. null keeps it in memory. */
  path: string | null;
}

export class RecapProvider implements Provider, RecapControl {
  readonly name = "recap";
  #o: RecapOptions;

  constructor(opts: RecapOptions) {
    this.#o = opts;
    this.#o.store.set("recap", null);
  }

  start(): void {}
  stop(): void {}
  status(): string {
    return "no stream yet";
  }

  async run(_def: RecapAction): Promise<void> {}
}
