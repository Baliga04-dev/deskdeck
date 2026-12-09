// Types for config/deck.jsonc: the one file that describes pages, widgets and actions.
// Shared by the agent (validation, actions) and the panel (rendering).

export type MediaCommand = "playpause" | "next" | "previous" | "stop";
export type VolumeCommand = "up" | "down" | "toggleMute" | "set";
export type MicCommand = "toggle" | "mute" | "unmute";
export type ObsCommand =
  | "toggleStream"
  | "startStream"
  | "stopStream"
  | "toggleRecord"
  | "toggleRecordPause"
  | "toggleReplayBuffer"
  | "saveReplay"
  | "setScene"
  | "toggleMute"
  | "setVolume"
  | "moment"
  | "launch";
/** lock, sleep and screenOff happen at once; the others wait out a short countdown that can be cancelled. */
export type PowerCommand = "lock" | "sleep" | "screenOff" | "shutdown" | "restart" | "hibernate" | "signout" | "cancel";
/** Power commands that end the Windows session, so they wait `power.graceSeconds` first. */
export type DelayedPowerCommand = "shutdown" | "restart" | "hibernate" | "signout";
export type TigaCommand = "ask" | "confirm" | "cancel" | "reminderDone" | "pause" | "resume" | "clear";

export const MEDIA_COMMANDS: readonly MediaCommand[] = ["playpause", "next", "previous", "stop"];
export const VOLUME_COMMANDS: readonly VolumeCommand[] = ["up", "down", "toggleMute", "set"];
export const MIC_COMMANDS: readonly MicCommand[] = ["toggle", "mute", "unmute"];
export const OBS_COMMANDS: readonly ObsCommand[] = [
  "toggleStream",
  "startStream",
  "stopStream",
  "toggleRecord",
  "toggleRecordPause",
  "toggleReplayBuffer",
  "saveReplay",
  "setScene",
  "toggleMute",
  "setVolume",
  "moment",
  "launch",
];
export const POWER_COMMANDS: readonly PowerCommand[] = ["lock", "sleep", "screenOff", "shutdown", "restart", "hibernate", "signout", "cancel"];
export const DELAYED_POWER_COMMANDS: readonly DelayedPowerCommand[] = ["shutdown", "restart", "hibernate", "signout"];
export const TIGA_COMMANDS: readonly TigaCommand[] = ["ask", "confirm", "cancel", "reminderDone", "pause", "resume", "clear"];
/** Longest command the phone can send to Tiga (Tiga's own phone API accepts 500). */
export const TIGA_MAX_TEXT = 500;

export function isDelayedPower(command: PowerCommand): command is DelayedPowerCommand {
  return (DELAYED_POWER_COMMANDS as readonly string[]).includes(command);
}

/** What the PC does when a button is pressed. Lives only on the PC; the phone sends the name. */
export type ActionDef =
  | { type: "launch"; path: string; args?: string[] }
  | { type: "url"; url: string }
  | { type: "keys"; combo: string }
  | { type: "media"; command: MediaCommand }
  | { type: "volume"; command: VolumeCommand; step?: number; level?: number }
  | { type: "mic"; command: MicCommand }
  /**
   * OBS. setScene takes `scene`; toggleMute takes `input`; setVolume takes `input` and `value` (fader 0–100);
   * moment switches to `scene` and, when `input` is given, mutes (`mute: true`) or unmutes it in the same tap.
   */
  | { type: "obs"; command: ObsCommand; scene?: string; input?: string; value?: number; mute?: boolean }
  | { type: "power"; command: PowerCommand }
  /** Talks to Tiga. "ask" sends `text` as if typed in Tiga's chat; confirm / cancel / reminderDone take an `id`. */
  | { type: "tiga"; command: TigaCommand; text?: string; id?: string }
  | { type: "sequence"; steps: string[]; delayMs?: number };

export type ActionType = ActionDef["type"];

/** A stream "moment" key: one tap switches the scene and sets the mic, like a Stream Deck multi-action. */
export interface MomentDef {
  label: string;
  scene: string;
  /** What the tap does to the mic. Default "keep". */
  mic?: "mute" | "unmute" | "keep";
  icon?: string;
}

/** One fader on the OBS mixer tile. */
export interface MixerChannel {
  /** The OBS audio source, exactly as named in OBS. */
  input: string;
  label?: string;
}

export const DEFAULT_MIC_INPUT = "Mic/Aux";

export const DEFAULT_MOMENTS: readonly MomentDef[] = [
  { label: "Starting", scene: "Starting Soon", mic: "mute", icon: "timer" },
  { label: "Live", scene: "Live", mic: "unmute", icon: "broadcast" },
  { label: "BRB", scene: "BRB", mic: "mute", icon: "coffee" },
  { label: "Ending", scene: "Ending", mic: "mute", icon: "flag" },
];

export const DEFAULT_MIXER: readonly MixerChannel[] = [
  { input: "Mic/Aux", label: "Mic" },
  { input: "Desktop Audio", label: "Desktop" },
  { input: "Music", label: "Music" },
];

interface Placement {
  /** Column, 1-based. */
  x: number;
  /** Row, 1-based. */
  y: number;
  /** Width in columns (default 1). */
  w?: number;
  /** Height in rows (default 1). */
  h?: number;
  /** Optional caption shown on the tile. */
  title?: string;
  /** Optional accent colour (CSS colour). */
  color?: string;
}

export type WidgetDef = Placement &
  (
    | { type: "clock"; seconds?: boolean }
    | { type: "cpu" }
    | { type: "ram" }
    | { type: "gpu" }
    | { type: "network" }
    | { type: "disk"; drive?: string }
    | { type: "battery" }
    | { type: "media" }
    | { type: "volume" }
    | {
        type: "button";
        action: string;
        label?: string;
        icon?: string;
        args?: Record<string, string | number | boolean>;
        /** Require a press-and-hold (for things like ending a stream). */
        hold?: boolean;
        /** Dotted state path; the button lights up while it is truthy, e.g. "obs.streaming". */
        activeWhen?: string;
      }
    | { type: "obs-status" }
    | { type: "obs-scenes" }
    | { type: "obs-mute"; input: string; label?: string }
    /** Go live / end, live timer, stream health, a mic key you can't miss, record. */
    | { type: "obs-live"; mic?: string }
    /** Starting / Live / BRB / Ending keys (or your own): scene + mic in one tap. */
    | { type: "obs-moments"; mic?: string; moments?: MomentDef[] }
    /** Volume faders with mute for OBS audio sources. */
    | { type: "obs-mixer"; inputs?: MixerChannel[] }
    /** Twitch and YouTube chat together, read-only. Channels are set in "chat". */
    | { type: "stream-chat" }
    | {
        type: "power";
        /** Which buttons, in order. Default: lock, sleep, restart, shutdown. */
        buttons?: Exclude<PowerCommand, "cancel">[];
      }
    | { type: "tiga-chat" }
    | { type: "tiga-status" }
    | { type: "spacer" }
  );

export type WidgetType = WidgetDef["type"];

export const WIDGET_TYPES: readonly WidgetType[] = [
  "clock",
  "cpu",
  "ram",
  "gpu",
  "network",
  "disk",
  "battery",
  "media",
  "volume",
  "button",
  "obs-status",
  "obs-scenes",
  "obs-mute",
  "obs-live",
  "obs-moments",
  "obs-mixer",
  "stream-chat",
  "power",
  "tiga-chat",
  "tiga-status",
  "spacer",
];

export const POWER_BUTTONS: readonly Exclude<PowerCommand, "cancel">[] = ["lock", "sleep", "restart", "shutdown"];

export interface PageDef {
  id: string;
  title: string;
  /** Icon name for the page's tab (see panel/src/icons.ts). */
  icon?: string;
  /** Accent colour for this page: tabs, highlights, the chat. */
  accent?: string;
  columns: number;
  rows: number;
  widgets: WidgetDef[];
}

export interface PanelSettings {
  /** Nudge everything by a pixel or two every few minutes to protect AMOLED screens. */
  pixelShift: boolean;
  /** Dim the panel after this many minutes without a touch. 0 = never. */
  dimAfterMinutes: number;
  clock24h: boolean;
}

export interface Deck {
  server: { host: string; port: number };
  obs: { enabled: boolean; url: string };
  /** Tiga, the assistant running in WSL; DeskDeck uses its phone-remote API. */
  tiga: { enabled: boolean; url: string };
  /** Where the stream-chat tile reads chat from. Empty = that platform is off. */
  chat: {
    /** Twitch channel name, e.g. "yourname". */
    twitch: string;
    /** YouTube handle ("@yourname") or channel id ("UC…"). */
    youtube: string;
    /** Words that light a message up (your name is always included). */
    highlight: string[];
  };
  /** Seconds to wait (with a Cancel button on the phone) before shutting down, restarting or signing out. */
  power: { graceSeconds: number };
  gpu: { enabled: boolean };
  system: { disks: string[] };
  panel: PanelSettings;
  actions: Record<string, ActionDef>;
  pages: PageDef[];
}

/** The part of the deck the phone receives. Never contains action definitions. */
export interface PanelLayout {
  pages: PageDef[];
  panel: PanelSettings;
}

export function toPanelLayout(deck: Deck): PanelLayout {
  return { pages: deck.pages, panel: deck.panel };
}
