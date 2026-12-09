// Keeps the "obs" topic in sync with OBS Studio and runs OBS commands from the phone.

import type { ObsCommand } from "../../shared/deck.ts";
import type { ObsState } from "../../shared/protocol.ts";
import { createLogger, errorMessage } from "../log.ts";
import { EVENTS_GENERAL, EVENTS_INPUTS, EVENTS_OUTPUTS, EVENTS_SCENES, ObsClient } from "../obs/client.ts";
import { assessHealth, dbToFader, faderToDb, trimSamples, type HealthSample } from "../obs/health.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("obs");
const RECONNECT_MS = 3000;
const STATUS_POLL_MS = 2000;

export interface ObsOptions {
  scene?: string;
  input?: string;
  /** setVolume: fader position 0–100. */
  value?: number;
  /** moment: mute (true) or unmute (false) `input` along with the scene change. */
  mute?: boolean;
}

export interface ObsControl {
  run(command: ObsCommand, options: ObsOptions): Promise<void>;
}

/** The "no scene" error people actually understand. */
export function missingScene(scene: string | undefined): Error {
  return new Error(`No scene named "${scene ?? ""}" in OBS: add it under Scenes in OBS`);
}

export const OFFLINE_OBS: ObsState = {
  connected: false,
  error: null,
  canLaunch: false,
  streaming: false,
  recording: false,
  recordPaused: false,
  replayBuffer: null,
  scene: null,
  scenes: [],
  inputs: [],
  stream: null,
  record: null,
};

/** "01:02:03.456" → "01:02:03". */
export function trimTimecode(timecode: unknown): string {
  return typeof timecode === "string" ? timecode.replace(/\.\d+$/, "") : "00:00:00";
}

interface StreamStatus {
  outputActive: boolean;
  outputReconnecting: boolean;
  outputTimecode: string;
  outputDuration: number;
  outputBytes: number;
  outputSkippedFrames: number;
  outputTotalFrames: number;
}

interface ObsStats {
  renderSkippedFrames: number;
  renderTotalFrames: number;
  outputSkippedFrames: number;
  outputTotalFrames: number;
}

export interface ObsSettings {
  url: string;
  password: string;
  /** Replaces the generic "not running" message, e.g. "OBS Studio isn't installed on this PC". */
  offlineHint?: string | null;
  /** OBS is installed here and DeskDeck can open it. */
  canLaunch?: boolean;
}

export class ObsProvider implements Provider, ObsControl {
  readonly name = "obs";
  #store: StateStore;
  #settings: () => ObsSettings;
  #launch: (() => Promise<void>) | null;
  #client = new ObsClient();
  #state: ObsState = { ...OFFLINE_OBS };
  #running = false;
  #reconnect: NodeJS.Timeout | null = null;
  #poll: NodeJS.Timeout | null = null;
  #lastBytes: { bytes: number; at: number } | null = null;
  #samples: HealthSample[] = [];
  #lastLoggedError = "";

  constructor(store: StateStore, settings: () => ObsSettings, launch: (() => Promise<void>) | null = null) {
    this.#store = store;
    this.#settings = settings;
    this.#launch = launch;
    this.#client.on("event", (type, data) => this.#onEvent(type, data));
    this.#client.on("close", (reason) => {
      log.info(`disconnected: ${reason}`);
      this.#publish({ ...OFFLINE_OBS, error: reason });
      this.#stopPolling();
      this.#scheduleReconnect();
    });
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    void this.#connect();
  }

  stop(): void {
    this.#running = false;
    if (this.#reconnect) clearTimeout(this.#reconnect);
    this.#reconnect = null;
    this.#stopPolling();
    this.#client.close();
  }

  status(): string {
    if (!this.#running) return "stopped";
    return this.#state.connected ? "connected" : `waiting: ${this.#state.error ?? "connecting"}`;
  }

  async run(command: ObsCommand, options: ObsOptions): Promise<void> {
    const c = this.#client;
    if (command === "launch") {
      if (c.connected) throw new Error("OBS is already open");
      if (!this.#launch) throw new Error("DeskDeck can only open OBS on Windows");
      await this.#launch();
      return;
    }
    if (!c.connected) throw new Error(this.#state.error ?? "OBS is not connected");
    switch (command) {
      case "toggleStream":
        await c.call("ToggleStream");
        break;
      case "startStream":
        await c.call("StartStream");
        break;
      case "stopStream":
        await c.call("StopStream");
        break;
      case "toggleRecord":
        await c.call("ToggleRecord");
        break;
      case "toggleRecordPause":
        await c.call("ToggleRecordPause");
        break;
      case "toggleReplayBuffer":
        await c.call("ToggleReplayBuffer");
        break;
      case "saveReplay":
        if (!this.#state.replayBuffer) throw new Error("Replay buffer is off: start it in OBS first");
        await c.call("SaveReplayBuffer");
        break;
      case "setScene":
        await c.call("SetCurrentProgramScene", { sceneName: options.scene });
        break;
      case "toggleMute":
        await c.call("ToggleInputMute", { inputName: options.input });
        break;
      case "setVolume":
        await c.call("SetInputVolume", { inputName: options.input, inputVolumeDb: faderToDb(options.value ?? 0) });
        break;
      case "moment":
        await this.#moment(options);
        break;
    }
  }

  /** Scene + mic in one tap. Muting happens before the switch and unmuting after it, so nothing leaks. */
  async #moment({ scene, input, mute }: ObsOptions): Promise<void> {
    const c = this.#client;
    // Ask OBS rather than trusting our copy: right after connecting, the scene list may not be in yet.
    const list = await c.call<{ scenes: { sceneName: string }[] }>("GetSceneList");
    if (!scene || !list.scenes.some((s) => s.sceneName === scene)) throw missingScene(scene);
    const setMic = input !== undefined && mute !== undefined;
    if (setMic && !this.#state.inputs.some((i) => i.name === input)) {
      throw new Error(`No audio source named "${input}" in OBS`);
    }
    if (setMic && mute) await c.call("SetInputMute", { inputName: input, inputMuted: true });
    await c.call("SetCurrentProgramScene", { sceneName: scene });
    if (setMic && !mute) await c.call("SetInputMute", { inputName: input, inputMuted: false });
  }

  // ---- connection ----

  async #connect(): Promise<void> {
    if (!this.#running) return;
    const { url, password, offlineHint, canLaunch } = this.#settings();
    try {
      await this.#client.connect(url, password, EVENTS_GENERAL | EVENTS_SCENES | EVENTS_INPUTS | EVENTS_OUTPUTS);
      this.#lastLoggedError = "";
      log.info(`connected to ${url}`);
      await this.#refreshAll();
    } catch (err) {
      let message = errorMessage(err);
      if (offlineHint && message.startsWith("OBS is not running")) message = offlineHint;
      if (message !== this.#lastLoggedError) log.info(message);
      this.#lastLoggedError = message;
      this.#publish({ ...OFFLINE_OBS, error: message, canLaunch: Boolean(canLaunch && this.#launch) });
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect(): void {
    if (!this.#running || this.#reconnect) return;
    this.#reconnect = setTimeout(() => {
      this.#reconnect = null;
      void this.#connect();
    }, RECONNECT_MS);
  }

  async #refreshAll(): Promise<void> {
    const c = this.#client;
    const [scenes, stream, record, replay] = await Promise.allSettled([
      c.call<{ currentProgramSceneName: string; scenes: { sceneName: string; sceneIndex: number }[] }>("GetSceneList"),
      c.call<StreamStatus>("GetStreamStatus"),
      c.call<{ outputActive: boolean; outputPaused: boolean; outputTimecode: string }>("GetRecordStatus"),
      c.call<{ outputActive: boolean }>("GetReplayBufferStatus"),
    ]);
    const next: ObsState = { ...OFFLINE_OBS, connected: true };
    if (scenes.status === "fulfilled") {
      next.scene = scenes.value.currentProgramSceneName;
      next.scenes = sortScenes(scenes.value.scenes);
    }
    if (stream.status === "fulfilled") next.streaming = stream.value.outputActive;
    if (record.status === "fulfilled") {
      next.recording = record.value.outputActive;
      next.recordPaused = record.value.outputPaused;
    }
    next.replayBuffer = replay.status === "fulfilled" ? replay.value.outputActive : null;
    next.inputs = await this.#loadInputs();
    this.#publish(next);
    this.#updatePolling();
  }

  async #loadInputs(): Promise<ObsState["inputs"]> {
    const c = this.#client;
    const list = await c.call<{ inputs: { inputName: string }[] }>("GetInputList").catch(() => ({ inputs: [] }));
    const results = await Promise.allSettled(
      list.inputs.map(async (input) => {
        const mute = await c.call<{ inputMuted: boolean }>("GetInputMute", { inputName: input.inputName });
        const volume = await c
          .call<{ inputVolumeDb: number }>("GetInputVolume", { inputName: input.inputName })
          .then((r) => dbToFader(r.inputVolumeDb))
          .catch(() => null);
        return { name: input.inputName, muted: mute.inputMuted, volume };
      }),
    );
    // Inputs without audio reject GetInputMute; they are simply left out.
    return results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  }

  // ---- events ----

  #onEvent(type: string, data: Record<string, unknown>): void {
    const s = this.#state;
    switch (type) {
      case "CurrentProgramSceneChanged":
        this.#publish({ ...s, scene: data.sceneName as string });
        break;
      case "SceneListChanged":
        this.#publish({ ...s, scenes: sortScenes(data.scenes as { sceneName: string; sceneIndex: number }[]) });
        break;
      case "SceneNameChanged":
      case "SceneCreated":
      case "SceneRemoved":
      case "InputCreated":
      case "InputRemoved":
      case "InputNameChanged":
        void this.#refreshAll().catch(() => {});
        break;
      case "InputVolumeChanged": {
        const volume = dbToFader(data.inputVolumeDb);
        this.#publish({ ...s, inputs: s.inputs.map((i) => (i.name === data.inputName ? { ...i, volume } : i)) });
        break;
      }
      case "InputMuteStateChanged":
        this.#publish({
          ...s,
          inputs: s.inputs.map((i) => (i.name === data.inputName ? { ...i, muted: data.inputMuted as boolean } : i)),
        });
        break;
      case "StreamStateChanged":
        this.#publish({ ...s, streaming: data.outputActive as boolean, stream: data.outputActive ? s.stream : null });
        if (data.outputActive) {
          this.#lastBytes = null;
          this.#samples = [];
        }
        this.#updatePolling();
        break;
      case "RecordStateChanged":
        this.#publish({
          ...s,
          recording: data.outputActive as boolean,
          recordPaused: data.outputState === "OBS_WEBSOCKET_OUTPUT_PAUSED",
          record: data.outputActive ? s.record : null,
        });
        this.#updatePolling();
        break;
      case "ReplayBufferStateChanged":
        this.#publish({ ...s, replayBuffer: data.outputActive as boolean });
        break;
      case "ExitStarted":
        log.info("OBS is closing");
        break;
    }
  }

  // ---- live stats while streaming / recording ----

  #updatePolling(): void {
    const needed = this.#state.connected && (this.#state.streaming || this.#state.recording);
    if (needed && !this.#poll) {
      void this.#pollStatus();
      this.#poll = setInterval(() => void this.#pollStatus(), STATUS_POLL_MS);
    } else if (!needed) {
      this.#stopPolling();
    }
  }

  #stopPolling(): void {
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    this.#lastBytes = null;
    this.#samples = [];
  }

  async #pollStatus(): Promise<void> {
    const c = this.#client;
    try {
      const next: ObsState = { ...this.#state };
      if (this.#state.streaming) {
        const [s, stats] = await Promise.all([
          c.call<StreamStatus>("GetStreamStatus"),
          c.call<ObsStats>("GetStats").catch(() => null),
        ]);
        const now = Date.now();
        let kbps = this.#state.stream?.kbps ?? 0;
        if (this.#lastBytes && now > this.#lastBytes.at) {
          kbps = Math.max(0, Math.round(((s.outputBytes - this.#lastBytes.bytes) * 8) / (now - this.#lastBytes.at)));
        }
        this.#lastBytes = { bytes: s.outputBytes, at: now };
        this.#samples = trimSamples(
          [
            ...this.#samples,
            {
              at: now,
              netSkipped: s.outputSkippedFrames,
              netTotal: s.outputTotalFrames,
              encSkipped: stats?.outputSkippedFrames ?? 0,
              encTotal: stats?.outputTotalFrames ?? 0,
              renderSkipped: stats?.renderSkippedFrames ?? 0,
              renderTotal: stats?.renderTotalFrames ?? 0,
            },
          ],
          now,
        );
        const { health, issue } = assessHealth(this.#samples, {
          reconnecting: s.outputReconnecting,
          kbps,
          liveForMs: s.outputDuration ?? 0,
        });
        next.stream = {
          timecode: trimTimecode(s.outputTimecode),
          kbps,
          droppedPct: s.outputTotalFrames > 0 ? Math.round((s.outputSkippedFrames / s.outputTotalFrames) * 1000) / 10 : 0,
          reconnecting: s.outputReconnecting,
          health,
          issue,
        };
      }
      if (this.#state.recording) {
        const r = await c.call<{ outputTimecode: string; outputPaused: boolean }>("GetRecordStatus");
        next.record = { timecode: trimTimecode(r.outputTimecode) };
        next.recordPaused = r.outputPaused;
      }
      this.#publish(next);
    } catch {
      // disconnect handling happens in the close event
    }
  }

  #publish(state: ObsState): void {
    this.#state = state;
    this.#store.set("obs", state);
  }
}

/** OBS lists scenes bottom-up; the OBS window shows them top-down. Match the window. */
export function sortScenes(scenes: { sceneName: string; sceneIndex: number }[]): string[] {
  return [...scenes].sort((a, b) => b.sceneIndex - a.sceneIndex).map((s) => s.sceneName);
}
