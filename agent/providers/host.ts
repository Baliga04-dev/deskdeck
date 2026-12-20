// Media, audio, network rate and battery from the platform snapshot (the PowerShell helper on Windows).

import { createLogger, errorMessage } from "../log.ts";
import type { Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import { Poller, type Provider } from "./provider.ts";

const log = createLogger("host");
const STALE_AFTER_FAILURES = 5;
/** Seconds after a track starts to ask for its cover: some apps set it late, or leave the old one up at first. */
const ART_TRIES = [0, 2, 5];

export class HostProvider implements Provider {
  readonly name = "host";
  #store: StateStore;
  #platform: Platform;
  /** This runs only while a phone is connected or the stream is live, so that is when the PC stays awake. */
  #keepAwake: () => boolean;
  #poller = new Poller(1000, () => this.#tick());
  #lastNet: { rx: number; tx: number; at: number } | null = null;
  #failures = 0;
  #lastError = "";
  #track = "";
  #trackAge = 0;

  constructor(store: StateStore, platform: Platform, keepAwake: () => boolean = () => false) {
    this.#store = store;
    this.#platform = platform;
    this.#keepAwake = keepAwake;
  }

  start(): void {
    this.#lastNet = null;
    this.#track = "";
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
      snap = await this.#platform.snapshot({ keepAwake: this.#keepAwake() });
      this.#failures = 0;
    } catch (err) {
      this.#failures++;
      this.#lastError = errorMessage(err);
      if (this.#failures === 1) log.warn(`snapshot failed: ${this.#lastError}`);
      if (this.#failures === STALE_AFTER_FAILURES) {
        for (const topic of ["media", "audio", "net", "battery", "art"] as const) this.#store.set(topic, null);
      }
      return;
    }
    if (!snap) return;

    this.#store.set("media", snap.media);
    this.#store.set("audio", snap.audio);
    this.#store.set("battery", snap.battery);
    await this.#updateArt(snap.media ? `${snap.media.app}|${snap.media.title}|${snap.media.artist}` : "");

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

  async #updateArt(track: string): Promise<void> {
    if (track !== this.#track) {
      this.#track = track;
      this.#trackAge = 0;
      if (!track) this.#store.set("art", null);
    }
    if (track && ART_TRIES.includes(this.#trackAge)) this.#store.set("art", await this.#platform.artwork().catch(() => null));
    this.#trackAge++;
  }
}
