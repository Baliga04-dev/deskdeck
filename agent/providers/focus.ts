// The focus timer. Owns the "focus" topic. Agents and chat wait while it runs, as they do in a CS2 round.

import type { ActionDef } from "../../shared/deck.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

export type FocusAction = Extract<ActionDef, { type: "focus" }>;
export interface FocusControl {
  run(def: FocusAction): void;
}

export class FocusProvider implements Provider, FocusControl {
  readonly name = "focus";
  #store: StateStore;

  constructor(store: StateStore) {
    this.#store = store;
    this.#store.set("focus", null);
  }

  start(): void {}
  stop(): void {}
  status(): string {
    return "no timer";
  }

  run(_def: FocusAction): void {}
}
