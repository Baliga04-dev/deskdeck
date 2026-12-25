// How much of Claude's usage limits is gone, as Claude Code last said. Owns the "usage" topic.

import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

export interface UsageOptions {
  store: StateStore;
  token: string;
}

export class UsageProvider implements Provider {
  readonly name = "usage";
  #o: UsageOptions;

  constructor(opts: UsageOptions) {
    this.#o = opts;
    this.#o.store.set("usage", null);
  }

  start(): void {}
  stop(): void {}
  status(): string {
    return "nothing heard yet";
  }

  /** A message from agent/claude/status.ts. False when it isn't ours. */
  receive(_body: unknown): boolean {
    return false;
  }
}
