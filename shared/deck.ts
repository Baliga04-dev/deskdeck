// Types for config/deck.jsonc: the one file that describes pages, widgets and actions.
// Shared by the agent (validation, actions) and the panel (rendering).

export type MediaCommand = "playpause" | "next" | "previous" | "stop";
export type VolumeCommand = "up" | "down" | "toggleMute" | "set";
export type MicCommand = "toggle" | "mute" | "unmute" | "set";
/** watch: a phone is looking at the mixer, so read it for a few seconds more. */
export type MixerCommand = "watch" | "set" | "toggleMute";
/** close: it is over and you have seen that. */
export type FocusCommand = "start" | "pause" | "resume" | "add" | "end" | "close";
/** close: put the recap away. open: bring it back. copy: as text, to the PC's clipboard. clips: open the folder OBS saves them in. */
export type RecapCommand = "close" | "open" | "copy" | "clips";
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
/** What viewers see. Each view is one OBS scene; see agent/show/scenes.ts for what is in it. */
export type ShowView = "starting" | "game" | "clean" | "camera" | "brb" | "ending";
/** Where the camera sits over the game: clear of the radar, kill feed, health and ammo. */
export type CameraSpot = "left" | "leftLow" | "right" | "rightLow";
export type CameraSize = "s" | "m" | "l";
/** How a game window that isn't 16:9 fills the stream. */
export type GameFit = "fit" | "stretch";
export type ShowCommand = "view" | "auto" | "back" | "camera" | "fit" | "setup" | "watch" | "pictures";
export type KitCommand = "pick" | "title" | "copy";
export type KitPart = "title" | "description" | "twitchTags" | "youtubeTags";

export const MEDIA_COMMANDS: readonly MediaCommand[] = ["playpause", "next", "previous", "stop"];
export const VOLUME_COMMANDS: readonly VolumeCommand[] = ["up", "down", "toggleMute", "set"];
export const MIC_COMMANDS: readonly MicCommand[] = ["toggle", "mute", "unmute", "set"];
export const MIXER_COMMANDS: readonly MixerCommand[] = ["watch", "set", "toggleMute"];
export const FOCUS_COMMANDS: readonly FocusCommand[] = ["start", "pause", "resume", "add", "end", "close"];
export const RECAP_COMMANDS: readonly RecapCommand[] = ["close", "open", "copy", "clips"];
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
export const SHOW_VIEWS: readonly ShowView[] = ["starting", "game", "clean", "camera", "brb", "ending"];
export const CAMERA_SPOTS: readonly CameraSpot[] = ["left", "leftLow", "right", "rightLow"];
export const CAMERA_SIZES: readonly CameraSize[] = ["s", "m", "l"];
export const GAME_FITS: readonly GameFit[] = ["fit", "stretch"];
export const SHOW_COMMANDS: readonly ShowCommand[] = ["view", "auto", "back", "camera", "fit", "setup", "watch", "pictures"];
export const KIT_COMMANDS: readonly KitCommand[] = ["pick", "title", "copy"];
export const KIT_PARTS: readonly KitPart[] = ["title", "description", "twitchTags", "youtubeTags"];
/** Views where you are away from the stream: the camera is off and the mic is muted. */
export const AWAY_VIEWS: readonly ShowView[] = ["starting", "brb", "ending"];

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
  | { type: "mic"; command: MicCommand; level?: number }
  /** One program's volume. set takes `app` and `level`; toggleMute takes `app`. */
  | { type: "mixer"; command: MixerCommand; app?: string; level?: number }
  /** The focus timer. start and add take `minutes`. */
  | { type: "focus"; command: FocusCommand; minutes?: number }
  /** What happened in the last stream. */
  | { type: "recap"; command: RecapCommand }
  /**
   * OBS. setScene takes `scene`; toggleMute takes `input`; setVolume takes `input` and `value` (fader 0–100);
   * moment switches to `scene` and, when `input` is given, mutes (`mute: true`) or unmutes it in the same tap.
   */
  | { type: "obs"; command: ObsCommand; scene?: string; input?: string; value?: number; mute?: boolean }
  | { type: "power"; command: PowerCommand }
  /** What viewers see: pick a view, hand it to Auto, place the camera, build the OBS scenes. */
  | { type: "show"; command: ShowCommand; view?: ShowView; on?: boolean; spot?: CameraSpot; size?: CameraSize; fit?: GameFit }
  /** Stream details from config/stream.jsonc: pick a set or a title, or copy a part to the PC's clipboard. */
  | { type: "kit"; command: KitCommand; set?: string; index?: number; part?: KitPart }
  /** Your coding agents. seen: you know this session waits for you, so it stops calling. */
  | { type: "agents"; command: "seen"; session: string }
  /** What chat said while you were alive in a round or in focus. seen: you've read it. */
  | { type: "missed"; command: "seen" }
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
    /** The one place on the home screen that changes: what you missed, a focus timer, the match, and the song otherwise. */
    | { type: "now" }
    /** A big key on the home screen that opens another page, with one live fact under its name. */
    | ({ type: "door"; note?: string } & DoorDef)
    /** A live picture of what viewers see, refreshed about once a second while you look at it. */
    | { type: "show-preview" }
    /** Auto plus one key per view. */
    | { type: "show-keys" }
    /** BRB / I'm back and the mic, as two keys you can't miss. */
    | { type: "show-quick" }
    /** Where the camera sits over the game, how big it is, and camera on or off. */
    | { type: "show-camera" }
    /** Ready-written titles, description and tags, copied to the PC with a tap. */
    | { type: "stream-kit"; links?: { label: string; action: string }[] }
    /** Coding agents on this PC: who is working, who waits for you and for what. */
    | { type: "agents" }
    /** How much of Claude's five-hour and weekly limits is gone, against how much of the time has. */
    | { type: "usage" }
    /** One tall strip for the PC's sound, for each program that makes some, and for the mic: drag to set, tap to mute. */
    | { type: "app-mixer" }
    /** What happened in the last stream. Covers the tiles under it once a stream ends, and is not there otherwise. */
    | { type: "stream-recap" }
    | { type: "spacer" }
  );

/** Which live fact a door shows. */
export type DoorFact = "stream" | "pc" | "agents";
export const DOOR_FACTS: readonly DoorFact[] = ["stream", "pc", "agents"];

/** Opens a page, together with the other pages of its group. */
export interface DoorDef {
  page: string;
  label?: string;
  icon?: string;
  fact?: DoorFact;
}
/** More than this and a key gets too low for a finger once Home stands above them. */
export const MAX_RAIL = 6;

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
  "now",
  "door",
  "show-preview",
  "show-keys",
  "show-quick",
  "show-camera",
  "stream-kit",
  "agents",
  "usage",
  "app-mixer",
  "stream-recap",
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
  /** Pages with the same group share a row of tabs and can be swiped between. */
  group?: string;
  /** Home only: doors that stand on the left edge (at the bottom when the phone is upright), out of the grid. */
  rail?: DoorDef[];
  columns: number;
  rows: number;
  widgets: WidgetDef[];
}

export interface PanelSettings {
  /** Nudge everything by a pixel or two every few minutes to protect AMOLED screens. */
  pixelShift: boolean;
  /** Dim the panel after this many minutes without a touch. 0 = never. */
  dimAfterMinutes: number;
  /** Show only a dim clock after this many minutes without a touch, until something needs you. 0 = never. */
  restAfterMinutes: number;
  clock24h: boolean;
}

export interface Deck {
  server: {
    host: string;
    port: number;
    /** Addresses this PC always keeps on your network (set by the install). The phone uses the first. */
    addresses: string[];
  };
  obs: { enabled: boolean; url: string };
  /** Where the stream-chat tile reads chat from. Empty = that platform is off. */
  chat: {
    /** Twitch channel name, e.g. "yourname". */
    twitch: string;
    /** YouTube handle ("@yourname") or channel id ("UC…"). */
    youtube: string;
    /** Words that light a message up (your name is always included). */
    highlight: string[];
  };
  /** What viewers see: OBS scenes, overlays and the CS2 link. */
  show: {
    enabled: boolean;
    /** Your name on the stream's own screens. Empty = your Twitch channel name. */
    name: string;
    /** The OBS audio source that is your mic; muted on Starting, BRB and Ending. */
    mic: string;
    /** Countdown on the Starting screen. */
    startMinutes: number;
    /** Camera to use, as OBS lists it. Empty = the first real one. */
    camera: string;
  };
  /** Seconds to wait (with a Cancel button on the phone) before shutting down, restarting or signing out. */
  power: {
    graceSeconds: number;
    /** While a phone is on the deck and the PC is plugged in, the PC doesn't fall asleep by itself. */
    keepAwake: boolean;
  };
  agents: {
    /** While you are alive in a CS2 round, a question from a coding agent waits until you are out of it. */
    betweenRounds: boolean;
  };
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
