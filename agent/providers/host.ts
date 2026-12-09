// Media, audio, network rate and battery from the platform snapshot (the PowerShell helper on Windows).

import { createLogger, errorMessage } from "../log.ts";
import type { Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import { Poller, type Provider } from "./provider.ts";

const log = createLogger("host");
const STALE_AFTER_FAILURES = 5;

export class HostProvider implements Provider {
  readonly name = "host";
  #store: StateStore;
  #platform: Platform;
  #poller = new Poller(1000, () => this.#tick());
  #lastNet: { rx: number; tx: number; at: number } | null = null;
  #failures = 0;
  #lastError = "";

  constructor(store: StateStore, platform: Platform) {
    this.#store = store;
    this.#platform = platform;
  }

  start(): void {
    this.#lastNet = null;
    this.#poller.start();
  }

  stop(): void {
    this.#poller.stop();
  }

  status(): string {
    if (!this.#poller.running) return "stopped";
    return this.#failures > 0 ? `failing: ${this.#lastError}` : "running";
  }

  async #tick(): Promise<void> {
    let snap;
    try {
      snap = await this.#platform.snapshot();
      this.#failures = 0;
    } catch (err) {
      this.#failures++;
      this.#lastError = errorMessage(err);
      if (this.#failures === 1) log.warn(`snapshot failed: ${this.#lastError}`);
      if (this.#failures === STALE_AFTER_FAILURES) {
        for (const topic of ["media", "audio", "net", "battery"] as const) this.#store.set(topic, null);
      }
      return;
    }
    if (!snap) return;

    this.#store.set("media", snap.media);
    this.#store.set("audio", snap.audio);
    this.#store.set("battery", snap.battery);

    if (snap.netBytes) {
      const now = Date.now();
      const last = this.#lastNet;
      this.#lastNet = { ...snap.netBytes, at: now };
      if (last) {
        const seconds = (now - last.at) / 1000;
        // Counters reset when an adapter reconnects; clamp negative deltas to zero.
        const rate = (a: number, b: number) => (seconds > 0 ? Math.max(0, Math.round((a - b) / seconds)) : 0);
        this.#store.set("net", { rx: rate(snap.netBytes.rx, last.rx), tx: rate(snap.netBytes.tx, last.tx) });
      }
    }
  }
}
