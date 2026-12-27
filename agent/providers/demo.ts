// Demo mode: a pretend PC and OBS, so the panel can be built and tried anywhere (npm run demo).
// Buttons really change the pretend state: go live, switch scenes, mute, change volume.

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MediaCommand, MicCommand, ObsCommand, PowerCommand } from "../../shared/deck.ts";
import type { MediaState, MixerApp, ObsState, RecapState } from "../../shared/protocol.ts";
import { describeAsk, type HookMessage } from "../claude/hook.ts";
import { createLogger } from "../log.ts";
import { MemoryObs } from "../obs/memory.ts";
import { AppGoneError, type HostSnapshot, type Platform } from "../platform/types.ts";
import { demoMatch } from "../show/demo.ts";
import { buildScenes, viewOfScene } from "../show/scenes.ts";
import type { StateStore } from "../state.ts";
import { OFFLINE_OBS, missingScene, type ObsControl, type ObsOptions } from "./obs.ts";
import { Poller, type Provider } from "./provider.ts";
import type { ObsLink, ObsListener } from "./show.ts";

const log = createLogger("demo");
const GB = 1024 ** 3;
export const DEMO_CS2_TOKEN = "demo";
export const DEMO_AGENTS_TOKEN = "demo";
const DEMO_QUESTION = {
  questions: [
    {
      question: "Which icon set should the panel use?",
      header: "Icons",
      options: [
        { label: "Lucide", description: "Thin lines, the same weight as the text" },
        { label: "Phosphor", description: "Six weights, a little rounder" },
        { label: "Keep our own", description: "28 icons, nothing to install" },
      ],
      multiSelect: false,
    },
  ],
};

const svg = (body: string, w = 640, h = 360) =>
  "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${body}</svg>`);

/** Stand-ins for what OBS would show. */
const DEMO_GAME =
  '<rect width="640" height="360" fill="#8d7a5c"/><path d="M0 150 150 120v240H0zM640 130 470 110v250h170z" fill="#6d5b42"/>' +
  '<path d="M230 118h180v120H230z" fill="#a8926d"/><path d="M290 140h60v98h-60z" fill="#3b3226"/><path d="M0 250h640v110H0z" fill="#7a6850"/>' +
  '<path d="m380 360 70-120 26 10-46 110z" fill="#23262b"/><circle cx="50" cy="46" r="34" fill="#12161c" opacity=".75"/>' +
  '<path d="M316 180h8M320 176v8" stroke="#3dff7a" stroke-width="2"/>';
const DEMO_FACE = (x: number, y: number, w: number) =>
  `<g transform="translate(${x} ${y}) scale(${w / 160})"><rect width="160" height="90" fill="#2c3440"/><circle cx="80" cy="42" r="19" fill="#c99b76"/>` +
  '<path d="M44 90c2-18 16-26 36-26s34 8 36 26z" fill="#16202c"/><path d="M60 40a20 20 0 0 1 40 0v5h-5v-9H65v9h-5z" fill="#0d1116"/></g>';
const DEMO_TEXT = (text: string) =>
  `<rect width="640" height="360" fill="#080b0f"/><text x="40" y="200" font-family="sans-serif" font-weight="700" font-size="54" fill="#f1f3f6">${text}</text>`;

function demoCover(i: number): string {
  const [a, b, c] = [["#ff6b5e", "#7b2ff7", "#ffd05a"], ["#12c2a9", "#1b4965", "#ffe7c2"], ["#f2a65a", "#58355e", "#f4f1de"]][i % 3]!;
  return svg(
    `<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
      `<rect width="200" height="200" fill="url(#g)"/><circle cx="100" cy="92" r="46" fill="${c}"/><path d="M0 130h200v70H0z" fill="#0008"/>`,
    200,
    200,
  );
}

/** Seconds is how long it lasts; the radio doesn't say. */
const TRACKS: (Pick<MediaState, "title" | "artist" | "album" | "app"> & { seconds: number | null })[] = [
  { title: "Midnight Drive", artist: "Neon Coast", album: "Afterglow", app: "Spotify", seconds: 214 },
  { title: "Paper Planes Over Pune", artist: "The Monsoon Club", album: "Rooftops", app: "Spotify", seconds: 187 },
  { title: "Lo-fi beats to stream to", artist: "Chillhop Radio", album: "", app: "Chrome", seconds: null },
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

/** What the demo shows once you end its stream, however short that was: an evening of three matches. */
export function demoRecap(endedAt: number): RecapState {
  const startedAt = endedAt - (160 * 60 + 47) * 1000;
  const at = (minutes: number) => startedAt + Math.round(minutes * 60_000);
  return {
    startedAt,
    endedAt,
    matches: [
      { map: "Mirage", score: { us: 13, them: 9 }, from: at(9.1), to: at(49.8), finished: true },
      { map: "Inferno", score: { us: 11, them: 13 }, from: at(62.7), to: at(111.6), finished: true },
      { map: "Ancient", score: { us: 13, them: 7 }, from: at(120.9), to: at(155.8), finished: true },
    ],
    breaks: [
      { from: at(51.9), to: at(59.7) },
      { from: at(113), to: at(118.2) },
    ],
    clips: [26.2, 46.9, 83.7, 134.8, 153.6].map(at),
    stats: { kills: 52, deaths: 44, assists: 13 },
    chat: {
      total: 318,
      counts: [
        3, 3, 4, 4, 4, 5, 7, 7, 13, 15, 8, 5, 4, 4, 4, 11, 15, 7, 4, 2, 2, 2, 3, 3, 3, 1, 3, 6, 13, 8, 4, 3, 5, 5, 5, 5, 7, 6, 7, 7, 6, 5, 6, 5, 7, 14, 12, 3,
        2, 3, 3, 10, 11, 4,
      ],
    },
    name: "",
    closed: false,
  };
}

export class DemoWorld implements Platform, ObsControl, ObsLink, Provider {
  readonly name = "demo";
  #store: StateStore;
  #poller = new Poller(1000, () => this.#tick());
  #t = 0;
  #track = 0;
  #playing = true;
  /** Where the song was when it was last started, paused or changed, as Windows reports it. */
  #songAt = { position: 72, at: Date.now() };
  #volume = 42;
  #muted = false;
  #micMuted = false;
  #micVolume = 88;
  #apps: MixerApp[] = [
    { id: "cs2", name: "CS2", volume: 78, muted: false },
    { id: "discord", name: "Discord", volume: 52, muted: false },
    { id: "spotify", name: "Spotify", volume: 31, muted: false },
    { id: "chrome", name: "Chrome", volume: 64, muted: true },
  ];
  #mem = new MemoryObs();
  #listeners: ObsListener[] = [];
  #built: Promise<void> | null = null;
  #cs2: ((body: unknown) => void) | null = null;
  #agents: ((body: object) => void) | null = null;
  #tellUsage: ((body: unknown) => void) | null = null;
  /** Half of the five hours gone and more than half of the limit; a week that will do. */
  #limits = {
    session: { used: 62.3, resetsAt: Math.ceil((Date.now() + 145 * 60_000) / 600_000) * 600_000 },
    week: { used: 28.6, resetsAt: Math.ceil((Date.now() + 107 * 3600_000) / 1_800_000) * 1_800_000 },
  };
  #obs: ObsState = {
    ...OFFLINE_OBS,
    connected: true,
    scene: null,
    scenes: [],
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
    const mem = this.#mem;
    for (const i of this.#obs.inputs) mem.inputs.set(i.name, { kind: "wasapi_input_capture", settings: {}, muted: i.muted });
    mem.screenshot = () => this.#screenshot();
    mem.onEvent((type, data) => {
      if (type === "CurrentProgramSceneChanged") this.#obs = { ...this.#obs, scene: data.sceneName as string };
      if (type === "SceneCreated") this.#obs = { ...this.#obs, scenes: [...mem.scenes.keys()] };
      if (type === "InputMuteStateChanged") {
        this.#obs = { ...this.#obs, inputs: this.#obs.inputs.map((i) => (i.name === data.inputName ? { ...i, muted: data.inputMuted === true } : i)) };
      }
      for (const l of this.#listeners) l.event(type, data);
    });
  }

  // ---- ObsLink ----
  readonly connected = true;
  readonly call: ObsLink["call"] = async (type, data) => {
    const result = await this.#mem.call(type, data);
    if (type === "SetCurrentProgramScene" || type === "SetInputMute") this.#tick();
    return result as never;
  };
  listen(listener: ObsListener): void {
    this.#listeners.push(listener);
  }

  /** A pretend CS2 that goes in and out of a match, so Auto has something to follow. */
  playCs2(send: (body: unknown) => void): void {
    this.#cs2 = send;
  }

  /** Two pretend coding agents. They ask in the middle of a round, so there is something to hold back. */
  playAgents(send: (body: object) => void): void {
    this.#agents = send;
  }

  /** What those agents use up of Claude's limits. */
  playUsage(send: (body: unknown) => void): void {
    this.#tellUsage = send;
  }

  #screenshot(): string {
    const view = viewOfScene(this.#mem.program);
    if (view === "camera") return svg(DEMO_FACE(0, 0, 640));
    if (view === "game" || view === "clean") {
      const cam = this.#mem.scenes.get("Live")?.find((i) => i.sourceName === "Webcam");
      const t = (cam?.transform ?? {}) as { positionX?: number; positionY?: number; boundsWidth?: number };
      const k = 640 / 1920;
      return svg(DEMO_GAME + (view === "game" && cam?.sceneItemEnabled ? DEMO_FACE((t.positionX ?? 0) * k, (t.positionY ?? 0) * k, (t.boundsWidth ?? 0) * k) : ""));
    }
    return svg(DEMO_TEXT(view === "brb" ? "Back soon" : view === "ending" ? "Thanks for watching" : "Starting soon"));
  }

  #agentsTick(t: number): void {
    const say = (session: string, event: HookMessage["event"], what?: string, question = false) =>
      this.#agents?.({ token: DEMO_AGENTS_TOKEN, session, name: session, event, who: "main", what, question, at: Date.now() });
    const ask = (session: string, tool: string, input: Record<string, unknown>) =>
      this.#agents?.({ token: DEMO_AGENTS_TOKEN, session, name: session, event: "ask", who: "main", ...describeAsk(tool, input), at: Date.now(), tool, input, folder: `C:\\code\\${session}`, nonce: "demo" });
    const step = t % 150;
    // Seconds 24, 25 and 52 are in the thick of a round; the question shows once you are dead.
    if (step === 1) say("deskdeck", "prompt");
    if (step === 2) say("portfolio", "prompt");
    if (step === 24) ask("deskdeck", "Bash", { command: "npm run typecheck && npm test", description: "Run the test suite" });
    if (step === 25) say("deskdeck", "waiting");
    if (step === 44) say("deskdeck", "answered");
    if (step === 50) say("portfolio", "done");
    if (step === 52) ask("deskdeck", "AskUserQuestion", DEMO_QUESTION);
    if (step === 53) say("deskdeck", "waiting");
    if (step === 74) say("portfolio", "prompt");
    if (step === 90) say("portfolio", "stopped", "Hit the usage limit");
    if (step === 98) say("deskdeck", "answered");
    if (step === 119) say("portfolio", "prompt");
    if (step === 140) say("deskdeck", "done");
  }

  #usageTick(t: number): void {
    if (t % 45 !== 2) return;
    const { session, week } = this.#limits;
    const now = Date.now();
    const spent = 0.1 + Math.random() * 0.5;
    this.#limits = {
      session: session.resetsAt > now ? { ...session, used: Math.min(100, session.used + spent) } : { used: spent, resetsAt: now + 5 * 3600_000 },
      week: week.resetsAt > now ? { ...week, used: Math.min(100, week.used + spent / 9) } : { used: spent / 9, resetsAt: now + 7 * 24 * 3600_000 },
    };
    this.#tellUsage?.({ token: DEMO_AGENTS_TOKEN, ...this.#limits, at: now });
  }

  // ---- Provider ----
  start(): void {
    // The demo is both the platform and a provider, so it is started twice in a row.
    if (this.#poller.running) return;
    this.#poller.start();
    this.#built ??= this.#build().catch((err) => log.warn(`demo scenes: ${(err as Error).message}`));
    void this.#built.then(() => this.#listeners.forEach((l) => l.ready()));
  }

  /** The demo's OBS starts with its scenes already built. */
  async #build(): Promise<void> {
    await buildScenes(this.#mem.call, { overlayUrl: (page) => `about:blank#${page}`, camera: "" });
    await this.#mem.call("SetCurrentProgramScene", { sceneName: "Live" });
  }
  stop(): void {
    this.#poller.stop();
  }
  status(): string {
    return this.#poller.running ? "running (demo data)" : "stopped";
  }

  #tick(): void {
    const t = this.#t++;
    this.#cs2?.(demoMatch(t, DEMO_CS2_TOKEN));
    this.#agentsTick(t);
    this.#usageTick(t);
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
    const { seconds, ...song } = TRACKS[this.#track]!;
    if (seconds !== null && this.#songPosition() >= seconds) this.#songAt = { position: 0, at: Date.now() };
    this.#store.set("media", {
      ...song,
      status: this.#playing ? "playing" : "paused",
      timeline: seconds === null ? null : { ...this.#songAt, duration: seconds },
    });
    this.#store.set("art", demoCover(this.#track));
    this.#store.set("audio", { volume: this.#volume, muted: this.#muted, micMuted: this.#micMuted, micVolume: this.#micVolume });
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
              ? { health: "warn" as const, issue: "Frames are dropping. Lower the bitrate." }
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
  #songPosition(): number {
    return this.#songAt.position + (this.#playing ? (Date.now() - this.#songAt.at) / 1000 : 0);
  }
  async media(command: MediaCommand): Promise<void> {
    this.#songAt = { position: command === "playpause" ? this.#songPosition() : 0, at: Date.now() };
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
    else if (this.#volume > 0) this.#muted = false;
    this.#tick();
  }
  async mic(command: MicCommand, level?: number): Promise<void> {
    if (command === "set") this.#micVolume = level ?? this.#micVolume;
    else this.#micMuted = command === "toggle" ? !this.#micMuted : command === "mute";
    this.#tick();
  }
  async mixer(): Promise<MixerApp[] | null> {
    return this.#apps.map((a) => ({ ...a }));
  }
  async setMixer(app: string, change: { volume?: number; muted?: boolean }): Promise<void> {
    const target = this.#apps.find((a) => a.id === app);
    if (!target) throw new AppGoneError(app);
    Object.assign(target, change);
  }
  async power(command: Exclude<PowerCommand, "cancel">): Promise<void> {
    log.info(`would ${command} the PC (pretend)`);
  }
  async copyText(text: string): Promise<void> {
    log.info(`would copy ${text.length} characters`);
  }
  /** A real file, so the picture can be looked at, but out of the way of your own. */
  async picturesDir(): Promise<string> {
    return join(tmpdir(), "deskdeck-demo");
  }
  async artwork(): Promise<string | null> {
    return null;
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
        for (const l of this.#listeners) l.event("ReplayBufferSaved", { savedReplayPath: "C:/Users/Demo/Videos/Replay.mkv" });
        break;
      case "launch":
        log.info("would open OBS (pretend)");
        break;
      case "setScene":
        if (!o.scenes.includes(options.scene ?? "")) throw new Error(`no scene named "${options.scene}"`);
        await this.#mem.call("SetCurrentProgramScene", { sceneName: options.scene });
        break;
      case "toggleMute":
        if (!o.inputs.some((i) => i.name === options.input)) throw new Error(`no OBS input named "${options.input}"`);
        await this.#mem.call("SetInputMute", { inputName: options.input, inputMuted: !o.inputs.find((i) => i.name === options.input)!.muted });
        break;
      case "setVolume":
        if (!o.inputs.some((i) => i.name === options.input)) throw new Error(`no OBS input named "${options.input}"`);
        this.#obs = { ...o, inputs: o.inputs.map((i) => (i.name === options.input ? { ...i, volume: options.value ?? 0 } : i)) };
        break;
      case "moment": {
        if (!o.scenes.includes(options.scene ?? "")) throw missingScene(options.scene);
        if (options.input !== undefined && options.mute !== undefined) {
          await this.#mem.call("SetInputMute", { inputName: options.input, inputMuted: options.mute });
        }
        await this.#mem.call("SetCurrentProgramScene", { sceneName: options.scene });
        break;
      }
    }
    this.#tick();
  }
}
