// The WebSocket protocol between the phone panel and the PC agent.
// JSON text frames. See docs/system-design.md §3.

import type { DelayedPowerCommand, PanelLayout } from "./deck.ts";

/** 2: power and tiga topics, power / tiga widgets, obs.canLaunch. */
export const PROTOCOL_VERSION = 2;
export const WS_PATH = "/ws";

/** Close codes the agent uses. */
export const CLOSE_AUTH = 4401;
export const CLOSE_RATE_LIMITED = 4429;
export const CLOSE_TIMEOUT = 4408;

export interface SystemState {
  hostname: string;
  /** Overall CPU use, 0–100. */
  cpu: number;
  /** Per-core use, 0–100. */
  cores: number[];
  ramUsed: number;
  ramTotal: number;
  disks: { mount: string; used: number; total: number }[];
  /** Seconds since boot. */
  uptime: number;
}

export interface GpuState {
  name: string;
  util: number;
  temp: number | null;
  vramUsed: number;
  vramTotal: number;
  /** Watts. */
  power: number | null;
}

export type MediaStatus = "playing" | "paused" | "stopped" | "unknown";

export interface MediaState {
  title: string;
  artist: string;
  album: string;
  app: string;
  status: MediaStatus;
}

export interface AudioState {
  /** Master volume 0–100, or null if there is no output device. */
  volume: number | null;
  muted: boolean | null;
  micMuted: boolean | null;
}

export interface NetState {
  /** Bytes per second. */
  rx: number;
  tx: number;
}

export interface BatteryState {
  percent: number;
  charging: boolean;
}

export interface ObsState {
  connected: boolean;
  /** Human-readable reason when not connected. */
  error: string | null;
  /** OBS is installed on this PC but not connected, so the phone can offer "Open OBS". */
  canLaunch: boolean;
  streaming: boolean;
  recording: boolean;
  recordPaused: boolean;
  /** null when the replay buffer is not enabled in OBS. */
  replayBuffer: boolean | null;
  scene: string | null;
  scenes: string[];
  inputs: { name: string; muted: boolean }[];
  stream: { timecode: string; kbps: number; droppedPct: number; reconnecting: boolean } | null;
  record: { timecode: string } | null;
}

export interface PowerState {
  /** A shutdown / restart / sign-out counting down; the phone shows it with a Cancel button. */
  pending: { command: DelayedPowerCommand; secondsLeft: number } | null;
  /** Why the last power command failed, until the next one. */
  error: string | null;
}

/** Something Tiga did, or wants a tap to do, while answering. */
export interface TigaAction {
  tool: string;
  ok: boolean;
  /** Tiga's own status, e.g. "done" or "needs_confirmation". */
  status: string;
  /** Set when Tiga is waiting for Confirm / Cancel. */
  pendingId: string;
  summary: string;
  error: string;
  /** What happened after a Confirm / Cancel tap on the phone. */
  outcome: "" | "working" | "confirmed" | "cancelled" | "failed";
}

export interface TigaMessage {
  id: number;
  from: "you" | "tiga";
  text: string;
  /** Epoch ms on the PC. */
  at: number;
  actions: TigaAction[];
  /** The request failed; the text says why. */
  failed?: boolean;
}

export interface TigaState {
  connected: boolean;
  /** Why Tiga can't be reached, in plain words. */
  error: string | null;
  /** "Tiga stop" was said: Tiga does nothing until "resume". */
  paused: boolean;
  /** A command is on its way; Tiga's answer is still coming. */
  busy: boolean;
  messages: TigaMessage[];
  /** Reminders that are due now. */
  reminders: { id: number; text: string }[];
}

export interface StateMap {
  system: SystemState | null;
  gpu: GpuState | null;
  media: MediaState | null;
  audio: AudioState | null;
  net: NetState | null;
  battery: BatteryState | null;
  obs: ObsState | null;
  power: PowerState | null;
  tiga: TigaState | null;
}

export type Topic = keyof StateMap;

export const TOPICS: readonly Topic[] = ["system", "gpu", "media", "audio", "net", "battery", "obs", "power", "tiga"];

export interface AgentInfo {
  version: string;
  hostname: string;
  platform: string;
  demo: boolean;
}

export type ActionArgs = Record<string, string | number | boolean>;

// ---- phone → PC ----

export type ClientMessage =
  | { type: "hello"; token: string; protocol: number; client?: string }
  | { type: "action"; id: number; action: string; args?: ActionArgs }
  | { type: "ping" };

// ---- PC → phone ----

export type ErrorCode = "auth_failed" | "rate_limited" | "bad_message" | "protocol";

export type StateMessage = { [T in Topic]: { type: "state"; topic: T; data: StateMap[T] } }[Topic];

export type ServerMessage =
  | { type: "welcome"; layout: PanelLayout; state: Partial<StateMap>; agent: AgentInfo }
  | { type: "layout"; layout: PanelLayout }
  | StateMessage
  | { type: "result"; id: number; ok: boolean; error?: string }
  | { type: "error"; code: ErrorCode; message: string }
  | { type: "pong" };
