// The WebSocket protocol between the phone panel and the PC agent.
// JSON text frames. See docs/system-design.md §3.

import type { CameraSize, CameraSpot, DelayedPowerCommand, GameFit, PanelLayout, ShowView } from "./deck.ts";

/** 3: chat topic, OBS volumes and stream health, stream page widgets. 2: power. */
export const PROTOCOL_VERSION = 3;
export const WS_PATH = "/ws";

/** Close codes the agent uses. */
export const CLOSE_AUTH = 4401;
export const CLOSE_RATE_LIMITED = 4429;
export const CLOSE_TIMEOUT = 4408;
/** The phone's page is older than the PC's: it should reload, and keep its pairing. */
export const CLOSE_PROTOCOL = 4426;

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
  /** Where the song was at `at` (epoch ms), in seconds; null when the app doesn't say. */
  timeline: { position: number; duration: number; at: number } | null;
}

export interface AudioState {
  /** Master volume 0–100, or null if there is no output device. */
  volume: number | null;
  muted: boolean | null;
  micMuted: boolean | null;
  /** Mic level 0–100, or null when there is no mic or it can't be told. */
  micVolume: number | null;
}

/** One program that can make sound, with its own volume as in Windows' volume mixer. */
export interface MixerApp {
  /** What Windows calls it, e.g. "cs2": stays the same between visits, and is what actions name. */
  id: string;
  /** What you call it, e.g. "CS2". */
  name: string;
  /** 0–100, a share of the PC's own volume. */
  volume: number;
  muted: boolean;
}

/** Read only while a phone looks at the mixer. */
export interface MixerState {
  /** In an order that doesn't jump around while you look. */
  apps: MixerApp[];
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
  /** Audio sources. `volume` is the fader position 0–100 (OBS dB, -60 to 0), null if OBS didn't say. */
  inputs: { name: string; muted: boolean; volume: number | null }[];
  stream: {
    timecode: string;
    kbps: number;
    /** Frames dropped by the network since the stream started, in percent. */
    droppedPct: number;
    reconnecting: boolean;
    /** How the last ~10 seconds went. */
    health: StreamHealth;
    /** What is wrong, in a few words, when health isn't "good". */
    issue: string | null;
  } | null;
  record: { timecode: string } | null;
  /** Why the last attempt to go live failed (no stream key, server unreachable), until the next attempt. */
  streamError: string | null;
}

export type StreamHealth = "good" | "warn" | "bad";

export type ChatPlatform = "twitch" | "youtube";

export interface ChatSource {
  platform: ChatPlatform;
  /** The channel being read, as configured. */
  channel: string;
  /** connecting → live (reading chat); waiting = YouTube channel isn't live yet. */
  status: "connecting" | "live" | "waiting" | "error";
  /** One line about the status, e.g. why it failed. */
  detail: string | null;
}

export interface ChatMessage {
  /** Unique per platform; prefixed with the platform. */
  id: string;
  platform: ChatPlatform;
  /** "event": a sub, raid, new member or similar notice. */
  kind: "message" | "event";
  author: string;
  /** The name colour the viewer picked on Twitch, or null. */
  color: string | null;
  text: string;
  /** Epoch ms. */
  at: number;
  role: "owner" | "mod" | "vip" | "member" | null;
  /** Super Chat amount or Bits, as the platform shows it. */
  paid: string | null;
  /** The viewer's first message ever in this channel (Twitch tells us). */
  first: boolean;
  /** Mentions you (your channel name or a chat.highlight word). */
  mention: boolean;
}

export interface ChatState {
  /** Only the platforms that are set up in deck.jsonc. */
  sources: ChatSource[];
  /** Oldest first, the last 60. */
  messages: ChatMessage[];
}

/** Chat worth coming back to, from while you were alive in a CS2 round or in focus: mentions, paid messages, first-timers, subs and raids. */
export interface MissedState {
  /** What kept you from it. */
  from: "round" | "focus";
  /** Oldest first, and only once you are out of the round. When there were too many, the ones that matter most. */
  messages: ChatMessage[];
  /** How many there were in all. */
  total: number;
}

/** What Counter-Strike 2 says it is doing (Valve's Game State Integration). */
export interface Cs2State {
  /** off: not running, or not linked yet. */
  status: "off" | "menu" | "match";
  /** The settings file is in CS2's cfg folder. */
  linked: boolean;
  /** "Mirage", or null outside a match. */
  map: string | null;
  mode: string | null;
  /** Rounds won: yours first when the side is known. null in modes without rounds. */
  score: { us: number; them: number } | null;
  stats: { kills: number; deaths: number; assists: number } | null;
  /** Every round so far, oldest first: true is won. null when CS2 doesn't say, or what it says doesn't add up to the score. */
  rounds: boolean[] | null;
  /** The round being played or about to be, from 1. null outside a match, in warmup and in modes without rounds. */
  round: number | null;
  /** You are alive in a live round. False whenever that isn't certain. */
  playing: boolean;
}

/** A focus timer, kept on the PC so that every phone shows the same one. Agents wait while it runs, chat until it is over. */
export interface FocusState {
  /** How long it was set for, in seconds, with what was added since. */
  total: number;
  /** Epoch ms when it ends; null while it is paused or over. */
  endsAt: number | null;
  /** Seconds left while it is paused; 0 otherwise. */
  left: number;
  /** It ran out, and you haven't closed it or started another. */
  over: boolean;
}

/** How much of one of Claude's usage limits is gone. */
export interface UsageWindow {
  /** 0–100. */
  used: number;
  /** Epoch ms when it starts again from zero. In the past: it did, `used` is 0 and nothing has been heard since. */
  resetsAt: number;
}

/** Claude's usage limits, as Claude Code last said. Only Pro, Max and Ultra plans have them. Neither: Claude Code is linked, but hasn't said. */
export interface UsageState {
  /** The five-hour limit. */
  session: UsageWindow | null;
  week: UsageWindow | null;
  /** Epoch ms when Claude Code heard so. */
  at: number;
}

/** What happened in a stream, once it is over. Times are epoch ms. */
export interface RecapState {
  startedAt: number;
  endedAt: number;
  matches: { map: string; score: { us: number; them: number }; from: number; to: number; /** It ended during the stream. */ finished: boolean }[];
  /** While viewers saw BRB. */
  breaks: { from: number; to: number }[];
  /** When a replay was saved. */
  clips: number[];
  /** Your kills, deaths and assists over all matches. */
  stats: { kills: number; deaths: number; assists: number } | null;
  /** Messages in chat. `counts` has them in equal slices of the stream, for a graph; null when no chat was read. */
  chat: { total: number; counts: number[] } | null;
  /** Your name on the stream's own screens, for the picture. "" when there is none. */
  name: string;
  /** You put it away. It stays here so that every phone can bring it back. */
  closed: boolean;
}

export interface ShowState {
  /** What viewers see, or null when OBS shows a scene that isn't one of DeskDeck's. */
  view: ShowView | null;
  /** Epoch ms since this view is up. */
  since: number;
  /** DeskDeck switches between game and camera by itself. */
  auto: boolean;
  /** Why Auto shows what it shows, e.g. "In a match on Mirage". */
  reason: string;
  /** Views whose OBS scene is missing or empty. */
  missing: ShowView[];
  /** The scene builder is at work. */
  busy: boolean;
  /** How the last setup went, until the next one. */
  note: { ok: boolean; text: string } | null;
  camera: { on: boolean; spot: CameraSpot | null; size: CameraSize | null } | null;
  fit: GameFit | null;
  cs2: Cs2State;
}

/** What the stream's own screens (Starting, BRB, Ending, the camera frame) are given. Stays on the PC. */
export interface OverlayData {
  view: ShowView | null;
  since: number;
  startMinutes: number;
  name: string;
  title: string;
  /** Twitch channel name, or "". */
  twitch: string;
  /** YouTube handle with its @, or "". */
  youtube: string;
  /** Where the camera is over the game, as shares of the picture; null when it is off. */
  camera: { x: number; y: number; w: number; h: number } | null;
  cs2: Cs2State;
  /** File names of your own BRB pictures. */
  pictures: string[];
}

/** A small picture of the stream, sent only while a phone is looking at it. */
export interface PreviewState {
  image: string;
}

/** One ready-written set of stream details, with the rank already filled in. */
export interface KitSet {
  id: string;
  label: string;
  titles: string[];
  description: string;
  twitchTags: string[];
  youtubeTags: string[];
}

export interface KitState {
  sets: KitSet[];
  /** Id of the chosen set. */
  set: string;
  /** Index of the chosen title in that set. */
  title: number;
  /** Why config/stream.jsonc couldn't be read. */
  error: string | null;
}

/** One session of a coding agent on this PC (Claude Code). */
export interface AgentSession {
  id: string;
  /** Its title, or the folder it works in. */
  name: string;
  /** permission: wants a yes or no. question: has one for you. stopped: an error ended its turn. done: your turn. */
  state: "working" | "permission" | "question" | "stopped" | "done";
  /** What it asks, or why it stopped, in one line. */
  what: string | null;
  /** Epoch ms since it is in this state. */
  since: number;
  /** You know about it, so it no longer calls for you. */
  seen: boolean;
}

export interface AgentsState {
  /** Those that wait for you first. */
  sessions: AgentSession[];
  /** You are alive in a CS2 round, or a focus timer runs: nothing calls for you until that is over. */
  quiet: boolean;
}

/** One thing Claude Code would use, under its name. `out` and `in`: text it takes out of a file, or puts in. */
export interface AskPart {
  label: string;
  text: string;
  kind?: "out" | "in";
}

export interface AskQuestion {
  text: string;
  options: { label: string; about: string }[];
  /** More than one may be picked. */
  several: boolean;
}

/** What an agent asks, in full. Only the phone that may answer is sent this. */
export interface AgentAsk {
  /** New for every question, so an answer is only ever for what was on the screen. */
  id: string;
  session: string;
  /** For a yes or a no: all of it, nothing left out. */
  parts: AskPart[];
  /** For a question: what to pick from. */
  questions: AskQuestion[];
}

export interface PowerState {
  /** A shutdown / restart / sign-out counting down; the phone shows it with a Cancel button. */
  pending: { command: DelayedPowerCommand; secondsLeft: number } | null;
  /** Why the last power command failed, until the next one. */
  error: string | null;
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
  chat: ChatState | null;
  missed: MissedState | null;
  show: ShowState | null;
  preview: PreviewState | null;
  kit: KitState | null;
  agents: AgentsState | null;
  /** What can be answered right now. A phone that may not answer never gets this topic. */
  asks: AgentAsk[] | null;
  focus: FocusState | null;
  usage: UsageState | null;
  mixer: MixerState | null;
  /** The last stream. null while one runs, and until there has been one. */
  recap: RecapState | null;
  /** Cover of what is playing, as a data: URL. */
  art: string | null;
}

export type Topic = keyof StateMap;

export const TOPICS: readonly Topic[] = ["system", "gpu", "media", "audio", "net", "battery", "obs", "power", "chat", "missed", "show", "preview", "kit", "agents", "asks", "focus", "usage", "mixer", "recap", "art"];

export interface AgentInfo {
  version: string;
  hostname: string;
  platform: string;
  demo: boolean;
  /** The PC's clock (epoch ms). A phone's own can be a few seconds off, which shows on a song's progress. */
  now: number;
  /** Changes whenever the panel files on the PC change. A phone that sees a new one reloads itself. */
  build?: string;
  /** The PC's fixed address, while it has one. A phone that came in on another address moves here. */
  address?: string;
  /** This phone may answer Claude Code. */
  answers?: boolean;
}

export type ActionArgs = Record<string, string | number | boolean>;

/** A yes, a no, or the picked options (their places in the list, per question). Not an action: no key can be set up to do this. */
export interface AnswerMessage {
  type: "answer";
  id: number;
  ask: string;
  yes: boolean;
  picks?: number[][];
}

// ---- phone → PC ----

export type ClientMessage =
  /** `secret` and `code`: only over https, see agent/approver.ts. */
  | { type: "hello"; token: string; protocol: number; client?: string; secret?: string; code?: string }
  | AnswerMessage
  | { type: "action"; id: number; action: string; args?: ActionArgs }
  | { type: "ping" };

// ---- PC → phone ----

export type ErrorCode = "auth_failed" | "rate_limited" | "bad_message" | "protocol";

export type StateMessage = { [T in Topic]: { type: "state"; topic: T; data: StateMap[T] } }[Topic];

export type ServerMessage =
  | { type: "welcome"; layout: PanelLayout; state: Partial<StateMap>; agent: AgentInfo }
  | { type: "layout"; layout: PanelLayout }
  /** The panel files on the PC changed: phones reload to pick them up. */
  | { type: "build"; build: string }
  | StateMessage
  | { type: "result"; id: number; ok: boolean; error?: string }
  | { type: "error"; code: ErrorCode; message: string }
  | { type: "pong" };
