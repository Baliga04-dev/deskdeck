// Power controls from the phone. Lock, sleep and screen-off happen at once. Shut down, restart,
// hibernate and sign out first count down `power.graceSeconds` (shown on the phone with a Cancel
// button), so a mistaken press costs nothing.

import { isDelayedPower, type DelayedPowerCommand, type PowerCommand } from "../shared/deck.ts";
import type { PowerState } from "../shared/protocol.ts";
import { createLogger, errorMessage } from "./log.ts";
import type { Platform } from "./platform/types.ts";
import type { StateStore } from "./state.ts";

const log = createLogger("power");

export const IDLE_POWER: PowerState = { pending: null, error: null };

export interface PowerTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const realTimers: PowerTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export class PowerControl {
  #store: StateStore;
  #platform: () => Platform;
  #graceSeconds: () => number;
  #timers: PowerTimers;
  #countdown: unknown = null;
  #state: PowerState = IDLE_POWER;

  constructor(store: StateStore, platform: () => Platform, graceSeconds: () => number, timers: PowerTimers = realTimers) {
    this.#store = store;
    this.#platform = platform;
    this.#graceSeconds = graceSeconds;
    this.#timers = timers;
    this.#publish(IDLE_POWER);
  }

  async run(command: PowerCommand): Promise<void> {
    if (command === "cancel") {
      if (this.#state.pending) log.info(`${this.#state.pending.command} cancelled`);
      this.#stopCountdown();
      this.#publish(IDLE_POWER);
      return;
    }
    if (!isDelayedPower(command)) {
      this.#publish({ ...this.#state, error: null });
      await this.#now(command, true);
      return;
    }
    const seconds = this.#graceSeconds();
    if (seconds <= 0) {
      this.#stopCountdown();
      this.#publish(IDLE_POWER);
      await this.#now(command, true);
      return;
    }
    // A second press replaces the countdown (for example: restart instead of shut down).
    this.#stopCountdown();
    log.info(`${command} in ${seconds} s unless cancelled`);
    this.#publish({ pending: { command, secondsLeft: seconds }, error: null });
    this.#countdown = this.#timers.setInterval(() => this.#tick(command), 1000);
  }

  #tick(command: DelayedPowerCommand): void {
    const left = (this.#state.pending?.secondsLeft ?? 1) - 1;
    if (left > 0) {
      this.#publish({ pending: { command, secondsLeft: left }, error: null });
      return;
    }
    this.#stopCountdown();
    this.#publish(IDLE_POWER);
    void this.#now(command, false);
  }

  /** Runs the command. Failures are published for the phone; `rethrow` also fails the action. */
  async #now(command: Exclude<PowerCommand, "cancel">, rethrow: boolean): Promise<void> {
    log.info(command);
    try {
      await this.#platform().power(command);
    } catch (err) {
      const message = errorMessage(err);
      log.warn(`${command} failed: ${message}`);
      this.#publish({ pending: null, error: message });
      if (rethrow) throw err;
    }
  }

  #stopCountdown(): void {
    if (this.#countdown !== null) this.#timers.clearInterval(this.#countdown);
    this.#countdown = null;
  }

  #publish(state: PowerState): void {
    this.#state = state;
    this.#store.set("power", state);
  }

  /** Stops a countdown without running it (the agent is shutting down). */
  dispose(): void {
    this.#stopCountdown();
  }
}
