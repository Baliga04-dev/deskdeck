// Windows' volume mixer knows sound sessions: one program can have several, from several processes.
// Here they become one entry per program, with the name you know it by.

import type { MixerApp } from "../../shared/protocol.ts";

export interface SoundSession {
  /** The program's file name without ".exe". */
  exe: string;
  /** What the file calls itself, e.g. "Counter-Strike 2", or "". */
  description: string;
  volume: number;
  muted: boolean;
}

/** Where the file's own words are missing or say something else than people do. By file name, lower case. */
const NAMES: Record<string, string> = {
  brave: "Brave",
  chrome: "Chrome",
  cs2: "CS2",
  csgo: "CS:GO",
  discord: "Discord",
  discordcanary: "Discord",
  firefox: "Firefox",
  itunes: "iTunes",
  javaw: "Java",
  leagueclientux: "League client",
  msedge: "Edge",
  "ms-teams": "Teams",
  obs64: "OBS",
  opera: "Opera",
  "microsoft.media.player": "Media Player",
  slack: "Slack",
  spotify: "Spotify",
  steam: "Steam",
  telegram: "Telegram",
  tidal: "TIDAL",
  vlc: "VLC",
  "whatsapp.root": "WhatsApp",
  wmplayer: "Media Player",
  zoom: "Zoom",
};

/** Programs that make sound under a second file name. */
const PARTS: Record<string, string> = { steamwebhelper: "steam" };

/** What a kit calls every program made with it. */
const SAYS_NOTHING = new Set(["electron", "chromium", "application", "unity player", "unity playback engine", "bootstrappackagedgame"]);
/** Longer than this it is a sentence, not a name. */
const MAX_DESCRIPTION = 28;

export function knownName(exe: string): string | undefined {
  const key = exe.toLowerCase();
  return Object.hasOwn(NAMES, key) ? NAMES[key] : undefined;
}

export function appName(exe: string, description = ""): string {
  const known = knownName(exe);
  if (known) return known;
  const text = description.replace(/\.exe$/i, "").trim();
  if (text && text.length <= MAX_DESCRIPTION && !SAYS_NOTHING.has(text.toLowerCase())) return text;
  return exe.charAt(0).toUpperCase() + exe.slice(1);
}

function appId(exe: string): string {
  const id = exe.toLowerCase();
  return Object.hasOwn(PARTS, id) ? PARTS[id]! : id;
}

/** The file names behind an entry of the mixer. */
export function exesOf(id: string): string[] {
  return [id, ...Object.keys(PARTS).filter((exe) => PARTS[exe] === id)];
}

/** One entry per program: as loud as its loudest session, and muted only when all of them are. */
export function groupSessions(sessions: readonly SoundSession[]): MixerApp[] {
  const apps = new Map<string, MixerApp>();
  for (const s of sessions) {
    const id = appId(s.exe);
    if (!id) continue;
    const app = apps.get(id);
    if (!app) {
      apps.set(id, { id, name: appName(id === s.exe.toLowerCase() ? s.exe : id, s.description), volume: s.volume, muted: s.muted });
    } else {
      app.volume = Math.max(app.volume, s.volume);
      app.muted &&= s.muted;
    }
  }
  return [...apps.values()];
}
