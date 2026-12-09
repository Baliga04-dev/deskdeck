// Demo mode: a pretend PC and OBS, so the panel can be built and tried anywhere (npm run demo).
// Buttons really change the pretend state: go live, switch scenes, mute, change volume.

import type { MediaCommand, MicCommand, ObsCommand, PowerCommand } from "../../shared/deck.ts";
import type { MediaState, ObsState } from "../../shared/protocol.ts";
import { createLogger } from "../log.ts";
import type { HostSnapshot, Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import { OFFLINE_OBS, missingScene, type ObsControl, type ObsOptions } from "./obs.ts";
import { Poller, type Provider } from "./provider.ts";

const log = createLogger("demo");
const GB = 1024 ** 3;

const TRACKS: Omit<MediaState, "status">[] = [
  { title: "Midnight Drive", artist: "Neon Coast", album: "Afterglow", app: "Spotify" },
  { title: "Paper Planes Over Pune", artist: "The Monsoon Club", album: "Rooftops", app: "Spotify" },
  { title: "Lo-fi beats to stream to", artist: "Chillhop Radio", album: "", app: "Chrome" },
];

/** A smooth wobble between min and max, plus noise, never below zero. */
function wave(t: number, period: number, min: number, max: number, jitter = 0): number {
  const v = min + ((Math.sin((t / period) * Math.PI * 2) + 1) / 2) * (max - min) + (Math.random() - 0.5) * jitter;
  return Math.max(0, Math.round(v * 10) / 10);
}

const pct = (v: number) => Math.min(100, v);

function timecode(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

export class DemoWorld implements Platform, ObsControl, Provider {
  readonly name = "demo";
  #store: StateStore;
  #poller = new Poller(1000, () => this.#tick());
  #t = 0;
  #track = 0;
  #playing = true;
  #volume = 42;
  #muted = false;
  #micMuted = false;
  #obs: ObsState = {
    ...OFFLINE_OBS,
    connected: true,
    scene: "Live",
    scenes: ["Starting Soon", "Live", "Just Chatting", "BRB", "Ending"],
    inputs: [
      { name: "Mic/Aux", muted: false, volume: 88 },
      { name: "Desktop Audio", muted: false, volume: 64 },
      { name: "Music", muted: false, volume: 35 },
      { name: "Discord", muted: true, volume: 70 },
    ],
    replayBuffer: true,
  };
  #liveSince: number | null = null;
  #recSince: number | null = null;

  constructor(store: StateStore) {
    this.#store = store;
  }

  // ---- Provider ----
  start(): void {
    this.#poller.start();
  }
  stop(): void {
    this.#poller.stop();
  }
  status(): string {
    return this.#poller.running ? "running (demo data)" : "stopped";
  }

  #tick(): void {
    const t = this.#t++;
    const gaming = this.#obs.streaming;
    const cores = Array.from({ length: 16 }, (_, i) => pct(wave(t + i * 3, 23 + i, gaming ? 35 : 5, gaming ? 85 : 40, 12)));
    this.#store.set("system", {
      hostname: "DEMO-LAPTOP",
      cpu: Math.round((cores.reduce((a, b) => a + b, 0) / cores.length) * 10) / 10,
      cores,
      ramUsed: (gaming ? 11.2 : 8.4) * GB + wave(t, 40, 0, 100) * 0.008 * GB,
      ramTotal: 15.7 * GB,
      disks: [{ mount: "C:\\", used: 402 * GB, total: 951 * GB }],
      uptime: 3 * 3600 + 1240 + t,
    });
    this.#store.set("gpu", {
      name: "GeForce RTX 5060 Laptop GPU",
      util: pct(wave(t, 17, gaming ? 70 : 2, gaming ? 98 : 18, 6)),
      temp: Math.round(wave(t, 60, gaming ? 68 : 44, gaming ? 79 : 52)),
      vramUsed: (gaming ? 5.6 : 0.6) * GB,
      vramTotal: 8 * GB,
      power: Math.round(wave(t, 30, gaming ? 70 : 4, gaming ? 95 : 12) * 10) / 10,
    });
    this.#store.set("media", { ...TRACKS[this.#track]!, status: this.#playing ? "playing" : "paused" });
    this.#store.set("audio", { volume: this.#volume, muted: this.#muted, micMuted: this.#micMuted });
    this.#store.set("net", {
      rx: Math.round(wave(t, 9, 20_000, 2_400_000, 300_000)),
      tx: gaming ? 780_000 + Math.round(Math.random() * 60_000) : Math.round(wave(t, 13, 2_000, 90_000)),
    });
    this.#store.set("battery", { percent: Math.max(5, 87 - Math.floor(t / 120)), charging: false });

    const now = Date.now();
    this.#obs = {
      ...this.#obs,
      stream: this.#liveSince
        ? {
            timecode: timecode((now - this.#liveSince) / 1000),
            kbps: 6000 + Math.round(Math.random() * 400 - 200),
            droppedPct: 0.1,
            reconnecting: false,
            // A rough patch every couple of minutes, to show what the health strip does.
            ...(Math.floor((now - this.#liveSince) / 1000) % 120 > 105
              ? { health: "warn" as const, issue: "Network dropping frames · lower bitrate" }
              : { health: "good" as const, issue: null }),
          }
        : null,
      record: this.#recSince ? { timecode: timecode((now - this.#recSince) / 1000) } : null,
    };
    this.#store.set("obs", this.#obs);
  }

  // ---- Platform ----
  async launch(path: string): Promise<void> {
    log.info(`would launch ${path}`);
  }
  async openUrl(url: string): Promise<void> {
    log.info(`would open ${url}`);
  }
  async sendKeys(vks: number[]): Promise<void> {
    log.info(`would press keys ${vks.map((k) => "0x" + k.toString(16)).join("+")}`);
  }
  async media(command: MediaCommand): Promise<void> {
    if (command === "playpause") this.#playing = !this.#playing;
    if (command === "next") this.#track = (this.#track + 1) % TRACKS.length;
    if (command === "previous") this.#track = (this.#track + TRACKS.length - 1) % TRACKS.length;
    if (command === "stop") this.#playing = false;
    this.#tick();
  }
  async volume(command: "up" | "down" | "toggleMute" | "set", value?: number): Promise<void> {
    if (command === "up") this.#volume = Math.min(100, this.#volume + (value ?? 5));
    if (command === "down") this.#volume = Math.max(0, this.#volume - (value ?? 5));
    if (command === "set") this.#volume = Math.round(value ?? this.#volume);
    if (command === "toggleMute") this.#muted = !this.#muted;
    this.#tick();
  }
  async mic(command: MicCommand): Promise<void> {
    this.#micMuted = command === "toggle" ? !this.#micMuted : command === "mute";
    this.#tick();
  }
  async power(command: Exclude<PowerCommand, "cancel">): Promise<void> {
    log.info(`would ${command} the PC (pretend)`);
  }
  async snapshot(): Promise<HostSnapshot | null> {
    return null;
  }

  // ---- ObsControl ----
  async run(command: ObsCommand, options: ObsOptions): Promise<void> {
    const o = this.#obs;
    switch (command) {
      case "toggleStream":
      case "startStream":
      case "stopStream": {
        const live = command === "toggleStream" ? !o.streaming : command === "startStream";
        this.#liveSince = live ? Date.now() : null;
        this.#obs = { ...o, streaming: live };
        break;
      }
      case "toggleRecord":
        this.#recSince = o.recording ? null : Date.now();
        this.#obs = { ...o, recording: !o.recording, recordPaused: false };
        break;
      case "toggleRecordPause":
        this.#obs = { ...o, recordPaused: !o.recordPaused };
        break;
      case "toggleReplayBuffer":
        this.#obs = { ...o, replayBuffer: !o.replayBuffer };
        break;
      case "saveReplay":
        log.info("replay saved (pretend)");
        break;
      case "launch":
        log.info("would open OBS (pretend)");
        break;
      case "setScene":
        if (!o.scenes.includes(options.scene ?? "")) throw new Error(`no scene named "${options.scene}"`);
        this.#obs = { ...o, scene: options.scene ?? o.scene };
        break;
      case "toggleMute":
        if (!o.inputs.some((i) => i.name === options.input)) throw new Error(`no OBS input named "${options.input}"`);
        this.#obs = { ...o, inputs: o.inputs.map((i) => (i.name === options.input ? { ...i, muted: !i.muted } : i)) };
        break;
      case "setVolume":
        if (!o.inputs.some((i) => i.name === options.input)) throw new Error(`no OBS input named "${options.input}"`);
        this.#obs = { ...o, inputs: o.inputs.map((i) => (i.name === options.input ? { ...i, volume: options.value ?? 0 } : i)) };
        break;
      case "moment": {
        if (!o.scenes.includes(options.scene ?? "")) throw missingScene(options.scene);
        const inputs =
          options.input === undefined || options.mute === undefined
            ? o.inputs
            : o.inputs.map((i) => (i.name === options.input ? { ...i, muted: options.mute! } : i));
        this.#obs = { ...o, scene: options.scene ?? o.scene, inputs };
        break;
      }
    }
    this.#tick();
  }
}
