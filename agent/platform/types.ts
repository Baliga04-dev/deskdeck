// What the agent needs from the operating system. One implementation per OS, plus a demo one.

import type { MediaCommand, MicCommand, PowerCommand } from "../../shared/deck.ts";
import type { AudioState, BatteryState, MediaState, MixerApp } from "../../shared/protocol.ts";

export interface HostSnapshot {
  media: MediaState | null;
  audio: AudioState | null;
  /** Cumulative bytes since the adapters came up; the provider turns these into rates. */
  netBytes: { rx: number; tx: number } | null;
  battery: BatteryState | null;
}

export interface SnapshotOptions {
  /** Don't let the PC fall asleep by itself while it is plugged in. Holds until a snapshot says otherwise or the platform stops. */
  keepAwake?: boolean;
}

export interface Platform {
  readonly name: string;
  start(): void;
  stop(): void;
  launch(path: string, args: string[]): Promise<void>;
  openUrl(url: string): Promise<void>;
  sendKeys(vks: number[]): Promise<void>;
  media(command: MediaCommand): Promise<void>;
  volume(command: "up" | "down" | "toggleMute" | "set", value?: number): Promise<void>;
  mic(command: MicCommand, level?: number): Promise<void>;
  /** Programs that can make sound, with their own volumes; null where that can't be told. */
  mixer(): Promise<MixerApp[] | null>;
  /** Throws AppGoneError when that program has no sound open any more. */
  setMixer(app: string, change: { volume?: number; muted?: boolean }): Promise<void>;
  /** Locks, sleeps, shuts down... right now. The countdown before shutting down lives in PowerControl. */
  power(command: Exclude<PowerCommand, "cancel">): Promise<void>;
  /** Puts text on the PC's clipboard. */
  copyText(text: string): Promise<void>;
  /** The person's own Pictures folder, wherever they moved it (OneDrive does), or null when there is none. */
  picturesDir(): Promise<string | null>;
  /** The cover of what is playing, as a data: URL, or null. */
  artwork(): Promise<string | null>;
  /** Media, audio, network counters and battery in one call, or null if unsupported. */
  snapshot(opts?: SnapshotOptions): Promise<HostSnapshot | null>;
}

/** The program was closed, or its sound was, since the phone last heard. */
export class AppGoneError extends Error {
  constructor(app: string) {
    super(`${app} isn't using sound any more`);
  }
}

export class UnsupportedError extends Error {
  constructor(what: string, platform: string) {
    super(`${what} is not supported on ${platform} yet`);
  }
}
