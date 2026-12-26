// Counter-Strike 2's Game State Integration: the game POSTs what is happening to a local address, which
// is Valve's official way to read it (nothing touches the game itself). A small settings file in CS2's cfg
// folder turns it on; CS2 reads that file when it starts.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";
import type { Cs2State } from "../../shared/protocol.ts";
import { HALF } from "../../shared/rounds.ts";
import { tokensMatch } from "../hub.ts";
import { carryOn, readRounds } from "./rounds.ts";

/** CS2 sends a heartbeat every 10 s; silence for this long means it was closed. */
export const CS2_TIMEOUT_MS = 30_000;
export const CFG_NAME = "gamestate_integration_deskdeck.cfg";
const CFG_FOLDER = ["steamapps", "common", "Counter-Strike Global Offensive", "game", "csgo", "cfg"];

export const CS2_OFF: Cs2State = { status: "off", linked: false, map: null, mode: null, score: null, stats: null, rounds: null, round: null, playing: false };

/** What DeskDeck asks CS2 for. */
const DATA = ["provider", "map", "map_round_wins", "round", "player_id", "player_state", "player_match_stats"];
/** What it asked for before it drew the rounds. */
const OLD_DATA = DATA.filter((part) => part !== "map_round_wins");

export function cfgText(port: number, token: string, data: readonly string[] = DATA): string {
  return `"DeskDeck"
{
  "uri"       "http://127.0.0.1:${port}/cs2"
  "timeout"   "2.0"
  "buffer"    "0.1"
  "throttle"  "0.5"
  "heartbeat" "10.0"
  "auth"
  {
    "token" "${token}"
  }
  "data"
  {
${data.map((part) => `    ${`"${part}"`.padEnd(20)} "1"`).join("\n")}
  }
}
`;
}

export interface Files {
  exists(path: string): boolean;
  read(path: string): string;
  write(path: string, text: string): void;
}

const disk: Files = { exists: existsSync, read: (p) => readFileSync(p, "utf8"), write: (p, t) => writeFileSync(p, t) };

/** Steam's library folders, from its libraryfolders.vdf (games can live on any drive). */
export function parseLibraryFolders(vdf: string): string[] {
  return [...vdf.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\\\/g, "\\"));
}

/** CS2's cfg folder, or null when the game isn't installed. */
export function findCs2Cfg(env: Record<string, string | undefined> = process.env, files: Files = disk): string | null {
  const steam = win32.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam");
  const vdf = win32.join(steam, "steamapps", "libraryfolders.vdf");
  const libraries = [steam];
  try {
    if (files.exists(vdf)) libraries.push(...parseLibraryFolders(files.read(vdf)));
  } catch {
    // the default library is still worth a try
  }
  const found = libraries.filter((dir) => files.exists(win32.join(dir, ...CFG_FOLDER)));
  // Moved to another drive, the game can leave a folder with our own file behind. Steam's note about it is only where it is now.
  const library = found.find((dir) => files.exists(win32.join(dir, "steamapps", "appmanifest_730.acf"))) ?? found[0];
  return library ? win32.join(library, ...CFG_FOLDER) : null;
}

/** Writes the settings file when it is missing or out of date. Returns whether CS2 is linked. */
export function linkCs2(cfgDir: string | null, port: number, token: string, files: Files = disk): { linked: boolean; changed: boolean } {
  if (!cfgDir) return { linked: false, changed: false };
  const path = win32.join(cfgDir, CFG_NAME);
  const text = cfgText(port, token);
  if (files.exists(path) && files.read(path) === text) return { linked: true, changed: false };
  files.write(path, text);
  return { linked: true, changed: true };
}

/** With this port and token, whether or not it asks for everything DeskDeck can show today. */
export function isLinked(cfgDir: string | null, port: number, token: string, files: Files = disk): boolean {
  if (!cfgDir) return false;
  const path = win32.join(cfgDir, CFG_NAME);
  try {
    return files.exists(path) && [cfgText(port, token), cfgText(port, token, OLD_DATA)].includes(files.read(path));
  } catch {
    return false;
  }
}

/**
 * Brings a settings file from an older DeskDeck up to date, so nobody has to set up their scenes again for it. Leaves any
 * file alone that isn't word for word what DeskDeck wrote. Returns whether it changed something.
 */
export function updateCfg(cfgDir: string | null, port: number, token: string, files: Files = disk): boolean {
  if (!cfgDir) return false;
  const path = win32.join(cfgDir, CFG_NAME);
  if (!files.exists(path) || files.read(path) !== cfgText(port, token, OLD_DATA)) return false;
  files.write(path, cfgText(port, token));
  return true;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === "object" && v !== null ? (v as Obj) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** "de_mirage" → "Mirage", "workshop/123/de_thing" → "Thing". */
export function mapName(raw: string): string {
  const base = raw.split("/").pop()!.replace(/^(de|cs|ar|gd|dz)_/, "").replace(/_/g, " ").trim();
  return base.charAt(0).toUpperCase() + base.slice(1, 40);
}

const MODES: Record<string, string> = {
  competitive: "Competitive",
  premier: "Premier",
  casual: "Casual",
  deathmatch: "Deathmatch",
  scrimcomp2v2: "Wingman",
  gungameprogressive: "Arms Race",
  gungametrbomb: "Demolition",
};

/** No rounds to sit out: you are back in within seconds, until the match is over. */
const ENDLESS = new Set(["deathmatch", "gungameprogressive"]);

/** Alive in a live round. Anything unclear counts as no, so a fault never keeps something from you. */
function isPlaying(root: Obj, map: Obj, player: Obj, mine: boolean): boolean {
  // Otherwise: warmup, half time, or the scoreboard at the end.
  if (map.phase !== "live") return false;
  if (ENDLESS.has(String(map.mode))) return true;
  // While dead, the player here is the teammate you are watching, alive and well.
  return mine && obj(root.round).phase === "live" && (num(obj(player.state).health) ?? 0) > 0;
}

/**
 * The round being played, from 1. CS2's own number is how many are finished: it goes up the moment a round is won, and
 * that round stays on for a few seconds more (longer at half time).
 */
function roundNumber(map: Obj, round: Obj): number | null {
  const done = num(map.round);
  // Nothing in warmup counts.
  if (done === null || map.phase === "warmup" || ENDLESS.has(String(map.mode))) return null;
  const over = round.phase === "over" || map.phase === "intermission" || map.phase === "gameover";
  return Math.max(1, over ? done : done + 1);
}

const NO_MATCH: Omit<Cs2State, "linked"> = { status: "menu", map: null, mode: null, score: null, stats: null, rounds: null, round: null, playing: false };

/** Reads one GSI message. Returns null when it doesn't carry our token. */
export function parseGsi(body: unknown, token: string): Omit<Cs2State, "linked"> | null {
  const root = obj(body);
  const given = obj(root.auth).token;
  if (typeof given !== "string" || !tokensMatch(given, token)) return null;

  const map = obj(root.map);
  const name = typeof map.name === "string" ? map.name : "";
  // A map means a match. Player activity is no guide: opening the menu mid-round reports "menu" too.
  if (!name) return { ...NO_MATCH };

  const player = obj(root.player);
  const mine = obj(root.provider).steamid !== undefined && player.steamid === obj(root.provider).steamid;
  const ct = num(obj(map.team_ct).score);
  const t = num(obj(map.team_t).score);
  const onT = player.team === "T";
  // Deathmatch has no rounds to win: its score is 0 – 0 from start to end.
  const score = ct === null || t === null || ENDLESS.has(String(map.mode)) ? null : onT ? { us: t, them: ct } : { us: ct, them: t };
  const mode = typeof map.mode === "string" ? (MODES[map.mode] ?? null) : null;
  const half = HALF[mode ?? ""];
  const stats = obj(player.match_stats);
  const kills = num(stats.kills);
  return {
    status: "match",
    map: mapName(name),
    mode,
    score,
    // While dead, CS2 reports whoever you are watching: only your own numbers count.
    stats: mine && kills !== null ? { kills, deaths: num(stats.deaths) ?? 0, assists: num(stats.assists) ?? 0 } : null,
    rounds: score && half && (onT || player.team === "CT") ? readRounds(map.round_wins, onT ? "T" : "CT", score, half) : null,
    round: roundNumber(map, obj(root.round)),
    playing: isPlaying(root, map, player, mine),
  };
}

/** Holds the latest game state and notices when CS2 goes quiet. */
export class Cs2Link {
  #state: Omit<Cs2State, "linked"> = CS2_OFF;
  /** The rounds of this match, as far as they were ever known. */
  #rounds: boolean[] | null = null;
  #heardAt = 0;
  #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  receive(body: unknown, token: string): boolean {
    const next = parseGsi(body, token);
    if (!next) return false;
    const last = this.#state;
    const same = next.status === "match" && last.status === "match" && next.map === last.map && next.mode === last.mode;
    // Keep your own last numbers while you watch a teammate.
    if (same) next.stats ??= last.stats;
    this.#follow(next, same);
    this.#state = next;
    this.#heardAt = this.#now();
    return true;
  }

  /**
   * The rounds as the score went up while we watched. Better than CS2's own list, which starts again in every overtime and
   * which an older settings file doesn't ask for. That list is for a match we came into halfway.
   */
  #follow(next: Omit<Cs2State, "linked">, same: boolean): void {
    if (!same) this.#rounds = null;
    if (!next.score) return;
    const known = next.score.us === 0 && next.score.them === 0 ? [] : this.#rounds;
    next.rounds = (known && carryOn(known, next.score)) ?? next.rounds;
    // A message from the middle of changing sides fits nothing. The next one does again, so what we knew stays.
    if (next.rounds) this.#rounds = next.rounds;
  }

  get current(): Omit<Cs2State, "linked"> {
    return this.#now() - this.#heardAt > CS2_TIMEOUT_MS ? CS2_OFF : this.#state;
  }
}
