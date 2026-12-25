// The arithmetic behind the mixer's strips (see widgets/mixer.ts).

/** What a strip shows. */
export interface Sound {
  /** 0–100, or null where only muting works. */
  level: number | null;
  muted: boolean;
}

/** What the finger last asked for. */
export interface Asked extends Partial<Sound> {
  /** By then the PC has had its time to say the same (epoch ms on this phone). */
  until: number;
}

/** The finger's word counts until the PC agrees or has had its time: it answers late, and an old answer would make the strip jump. */
export function settled(pc: Sound, asked: Asked, now: number): boolean {
  if (now >= asked.until) return true;
  return (asked.level === undefined || asked.level === pc.level) && (asked.muted === undefined || asked.muted === pc.muted);
}

/** The level after the finger moved by `moved` px along a strip of `length` px. Keeps fractions, so slow drags add up. */
export function dragLevel(level: number, moved: number, length: number): number {
  return Math.min(100, Math.max(0, level + (moved / Math.max(1, length)) * 100));
}

export const TAP_MAX_MS = 400;
/** Less than this is a finger that didn't mean to move. */
export const SLOP = 8;

/** What a touch is so far: still nothing, a drag along the strip, or a swipe across it, which is for the page. */
export function gesture(along: number, across: number): "none" | "drag" | "swipe" {
  if (Math.abs(along) < SLOP && Math.abs(across) < SLOP) return "none";
  return Math.abs(along) > Math.abs(across) ? "drag" : "swipe";
}

/** This many strips fill the page: Everything, four programs and the mic. With fewer, the rest stays empty and nothing gets wider. */
const FULL = 6;

/**
 * How long each strip is across, in px. `total` is the room for all of them, `fixed` how many don't scroll (Everything
 * and the mic). Up to four programs are as wide as those two. More get narrower down to `min`, and then they scroll,
 * with half a strip in view to show that there is more.
 */
export function stripSizes(total: number, apps: number, fixed: number, gap: number, min: number): { fixed: number; app: number; scrolls: boolean } {
  const full = Math.max(0, (total - gap * (FULL - 1)) / FULL);
  const room = total - fixed * (full + gap);
  const fit = apps > 0 ? (room - gap * (apps - 1)) / apps : full;
  if (fit >= Math.min(full, min)) return { fixed: full, app: Math.min(full, fit), scrolls: false };
  const whole = Math.max(1, Math.floor((room - min / 2) / (min + gap)));
  return { fixed: full, app: (room - whole * gap) / (whole + 0.5), scrolls: true };
}

export type AppKind = "shooter" | "game" | "talk" | "music" | "web" | "stream" | "app";

const KINDS: Record<Exclude<AppKind, "app">, readonly string[]> = {
  shooter: ["cs2", "csgo", "valorant-win64-shipping", "r5apex", "overwatch"],
  game: ["steam", "epicgameslauncher", "leagueclientux", "league of legends", "dota2", "gta5", "gta5_enhanced", "fortniteclient-win64-shipping", "rocketleague", "minecraft.windows", "robloxplayerbeta"],
  talk: ["discord", "discordcanary", "ms-teams", "slack", "zoom", "telegram", "whatsapp.root", "skype", "ts3client_win64", "teamspeak"],
  music: ["spotify", "itunes", "applemusic", "tidal", "deezer", "vlc", "wmplayer", "microsoft.media.player", "foobar2000", "musicbee", "youtube music"],
  web: ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "zen"],
  stream: ["obs64", "obs32", "streamlabs obs", "streamlabs desktop"],
};

/** What sort of program this is, for its icon. */
export function appKind(id: string): AppKind {
  for (const [kind, ids] of Object.entries(KINDS)) if (ids.includes(id)) return kind as AppKind;
  return "app";
}
