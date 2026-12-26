// Writes down what happens in a stream and sums it up when it ends. Owns the "recap" topic.
//
// Everything comes from what is there already: OBS says when you are live and when a replay is saved, the show when
// viewers see BRB and what CS2 is doing, chat what is said. While you are live the topic is null and nothing goes to the
// phone; the notes are kept in a small file so that a restart in the middle doesn't lose them.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { ActionDef } from "../../shared/deck.ts";
import type { Cs2State, RecapState } from "../../shared/protocol.ts";
import { duration, recapText } from "../../shared/recap.ts";
import { createLogger, errorMessage } from "../log.ts";
import { savePicture } from "../pictures.ts";
import type { Platform } from "../platform/types.ts";
import { CS2_TIMEOUT_MS } from "../show/cs2.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";
import type { ObsLink } from "./show.ts";

const log = createLogger("recap");

/** Stopped and started again within this time is one stream. */
export const RESUME_MS = 5 * 60_000;
/** Anything shorter was a test. */
export const MIN_STREAM_MS = 2 * 60_000;
/** When the connection to OBS drops, the stream may well go on: this long before it counts as over. */
export const LOST_MS = 20_000;
/** Back in the same match after this long still counts as the same one. */
const REJOIN_MS = 10 * 60_000;
/** A match that is over this soon after we first saw it was played before the stream. */
const OVER_BEFORE_MS = 60_000;
/** Two breaks this close together are one: a tap on the wrong key in between. */
const BREAK_GAP_MS = 30_000;
const MIN_BREAK_MS = 10_000;
const SAVE_MS = 60_000;
export const MAX_MATCHES = 64;
export const MAX_BREAKS = 64;
export const MAX_CLIPS = 200;
/** Chat is counted in at most this many slices of time, which double in length when they run out. */
export const FINE_SLICES = 120;
const FIRST_SLICE_MS = 2000;
/** What the phone draws. */
export const SLICES = 54;
/** Warming up: no rounds, so nothing to win. */
const ENDLESS = new Set(["Deathmatch", "Arms Race"]);

export type RecapAction = Extract<ActionDef, { type: "recap" }>;
export interface RecapControl {
  run(def: RecapAction): Promise<void>;
}

type Score = RecapState["matches"][number]["score"];
type Stats = NonNullable<RecapState["stats"]>;

export interface MatchNote {
  map: string;
  score: Score;
  stats: Stats | null;
  from: number;
  to: number;
  finished: boolean;
}

export interface ChatCount {
  total: number;
  /** Length of one slice in ms. */
  width: number;
  counts: number[];
}

/** A stream as it happens. */
export interface Notes {
  startedAt: number;
  /** When it was last known to be live. */
  seenAt: number;
  /** null while it runs, or when nobody saw it end. */
  endedAt: number | null;
  matches: MatchNote[];
  breaks: { from: number; to: number }[];
  clips: number[];
  chat: ChatCount | null;
}

interface Saved {
  notes: Notes | null;
  last: RecapState | null;
  /** Where OBS put the newest clip. Stays on the PC. */
  clipFolder: string | null;
}

const NOTHING: Saved = { notes: null, last: null, clipFolder: null };

export interface RecapOptions {
  store: StateStore;
  platform: Pick<Platform, "openUrl" | "copyText" | "picturesDir">;
  /** Where the last stream is kept, so a restart doesn't lose it. null keeps it in memory. */
  path: string | null;
  obs?: ObsLink | null;
  /** Your name on the stream's own screens. */
  name?: () => string;
  /** Demo mode: what to show for a stream, however short. */
  pretend?: (endedAt: number) => RecapState;
  now?: () => number;
  folderExists?: (path: string) => boolean;
}

// ---------------------------------------------------------------- pure parts

const rounds = (s: Score): number => s.us + s.them;

/** CS2 says the match is over, with the scoreboard up. Only for messages whose token was checked. */
export function isMatchOver(body: unknown): boolean {
  return (body as { map?: { phase?: unknown } } | null)?.map?.phase === "gameover";
}

/** "01:02:03" in ms. */
function elapsed(timecode: string | undefined): number {
  const [h, m, s] = (timecode ?? "").split(":").map(Number);
  const ms = ((h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0)) * 1000;
  return Number.isFinite(ms) ? ms : 0;
}

/** Counts one message at `at` ms into the stream. */
export function countChat(chat: ChatCount, at: number): void {
  while (at >= chat.width * FINE_SLICES) {
    chat.counts = Array.from({ length: Math.ceil(chat.counts.length / 2) }, (_, i) => chat.counts[i * 2]! + (chat.counts[i * 2 + 1] ?? 0));
    chat.width *= 2;
  }
  const slice = Math.floor(at / chat.width);
  while (chat.counts.length <= slice) chat.counts.push(0);
  chat.counts[slice]!++;
  chat.total++;
}

/** The same messages in `n` equal slices of a stream of `length` ms. One that lies across two is shared out. */
export function sliceChat(chat: ChatCount, length: number, n = SLICES): number[] {
  const out = new Array<number>(n).fill(0);
  const wide = length / n;
  chat.counts.forEach((count, i) => {
    const from = i * chat.width;
    const to = Math.min(from + chat.width, length);
    if (!count || to <= from) return;
    for (let s = Math.floor(from / wide); s < n && s * wide < to; s++) {
      out[s]! += (count * (Math.min(to, (s + 1) * wide) - Math.max(from, s * wide))) / (to - from);
    }
  });
  return out.map((v) => Math.round(v * 10) / 10);
}

/**
 * The folder in a path that came from OBS. OBS writes Windows paths with forward slashes, which Explorer opens the wrong
 * folder for. Anything that isn't a full path is refused.
 */
export function cleanFolder(path: unknown, isFile = false): string | null {
  if (typeof path !== "string" || path.length > 1000 || /[\u0000-\u001f"]/.test(path)) return null;
  const p = /^([a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path) ? win32 : path.startsWith("/") ? posix : null;
  return p && p.normalize(isFile ? p.dirname(path) : path);
}

/** Notes to recap. `endedAt` closes what was still going on. */
export function sumUp(n: Notes, endedAt: number, name: string): RecapState {
  const inside = (t: number) => Math.min(Math.max(t, n.startedAt), endedAt);
  // Somebody who left in the warmup didn't play that map.
  const played = n.matches.filter((m) => rounds(m.score) > 0);
  const stats = played.reduce<Stats | null>(
    (sum, { stats: s }) => (s ? { kills: (sum?.kills ?? 0) + s.kills, deaths: (sum?.deaths ?? 0) + s.deaths, assists: (sum?.assists ?? 0) + s.assists } : sum),
    null,
  );
  return {
    startedAt: n.startedAt,
    endedAt,
    matches: played.map(({ map, score, from, to, finished }) => ({ map, score, from: inside(from), to: inside(to), finished })),
    breaks: n.breaks.map((b) => ({ from: inside(b.from), to: inside(b.to) })).filter((b) => b.to - b.from >= MIN_BREAK_MS),
    clips: n.clips.map(inside),
    stats,
    chat: n.chat && { total: n.chat.total, counts: sliceChat(n.chat, endedAt - n.startedAt) },
    name,
    closed: false,
  };
}

// ---- the file: ours, but anything can happen to a file, so all of it is checked ----

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
/** Before this century's end; `new Date` takes it. */
const isTime = (v: unknown): v is number => isCount(v) && v < 4e12;
const isList = <T>(v: unknown, max: number, ok: (item: unknown) => item is T): v is T[] => Array.isArray(v) && v.length <= max && v.every(ok);
const isSpan = (v: unknown): v is { from: number; to: number } => isObject(v) && isTime(v.from) && isTime(v.to) && v.to >= v.from;
const isStats = (v: unknown): v is Stats => isObject(v) && isCount(v.kills) && isCount(v.deaths) && isCount(v.assists);
const isMatch = (v: unknown): v is RecapState["matches"][number] =>
  isObject(v) && typeof v.map === "string" && v.map.length <= 60 && typeof v.finished === "boolean" && isObject(v.score) && isCount(v.score.us) && isCount(v.score.them) && isSpan(v);
const isMatchNote = (v: unknown): v is MatchNote => isObject(v) && (v.stats === null || isStats(v.stats)) && isMatch(v);

const isNotes = (v: unknown): v is Notes =>
  isObject(v) &&
  isTime(v.startedAt) &&
  isTime(v.seenAt) &&
  v.seenAt >= v.startedAt &&
  (v.endedAt === null || (isTime(v.endedAt) && v.endedAt >= v.startedAt)) &&
  isList(v.matches, MAX_MATCHES, isMatchNote) &&
  isList(v.breaks, MAX_BREAKS, isSpan) &&
  isList(v.clips, MAX_CLIPS, isTime) &&
  (v.chat === null || (isObject(v.chat) && isCount(v.chat.total) && isCount(v.chat.width) && v.chat.width >= 1 && isList(v.chat.counts, FINE_SLICES, isCount)));

const isRecap = (v: unknown): v is RecapState =>
  isObject(v) &&
  isTime(v.startedAt) &&
  isTime(v.endedAt) &&
  v.endedAt > v.startedAt &&
  isList(v.matches, MAX_MATCHES, isMatch) &&
  isList(v.breaks, MAX_BREAKS, isSpan) &&
  isList(v.clips, MAX_CLIPS, isTime) &&
  (v.stats === null || isStats(v.stats)) &&
  (v.chat === null || (isObject(v.chat) && isCount(v.chat.total) && isList(v.chat.counts, FINE_SLICES, isCount))) &&
  typeof v.name === "string" &&
  v.name.length <= 100 &&
  typeof v.closed === "boolean";

/** What the file says, without the parts that make no sense. */
export function readSaved(text: string): Saved {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return NOTHING;
  }
  if (!isObject(raw)) return NOTHING;
  return {
    notes: isNotes(raw.notes) ? raw.notes : null,
    last: isRecap(raw.last) ? raw.last : null,
    clipFolder: cleanFolder(raw.clipFolder),
  };
}

// ---------------------------------------------------------------- the provider

export class RecapProvider implements Provider, RecapControl {
  readonly name = "recap";
  #o: RecapOptions;
  #now: () => number;
  #notes: Notes | null;
  #last: RecapState | null;
  #clipFolder: string | null;

  /** OBS says the stream is on. */
  #live = false;
  #liveAt = 0;
  /** The notes are about the stream that is on. A moment later than `live`: first it has to be clear which stream this is. */
  #noting = false;
  #inMatch = false;
  /** A match that was over before the stream began, with its scoreboard still up. */
  #oldMatch: { map: string; rounds: number } | null = null;
  /** When we could see again, if you were in a match as we lost sight: until then it wasn't you who was away. */
  #backAt = 0;
  #onBreak = false;
  #lost: NodeJS.Timeout | null = null;

  /** Messages counted already. Never more than the chat topic holds, which is what they are compared with. */
  #known = new Set<string>();
  /** Chat from before this isn't counted: it is the backlog, or was counted before a restart. */
  #chatFrom = 0;

  #savedAt = 0;
  #dirty = false;
  #saveFailed = false;

  constructor(opts: RecapOptions) {
    this.#o = opts;
    this.#now = opts.now ?? Date.now;
    const { notes, last, clipFolder } = this.#load();
    this.#notes = notes;
    this.#last = last;
    this.#clipFolder = clipFolder;
    this.#chatFrom = notes?.seenAt ?? 0;
    opts.store.onChange((topic) => {
      if (topic === "obs") this.#follow();
      if (topic === "show") this.#watch();
      if (topic === "chat") this.#listen();
    });
    opts.obs?.listen({
      ready: () => {},
      gone: () => {},
      event: (type, data) => {
        if (type === "ReplayBufferSaved") this.#clip(data.savedReplayPath);
      },
    });
    this.#publish();
  }

  start(): void {
    // The agent was stopped in the middle of a stream: OBS gets a moment to say whether it is still on.
    if (this.#unended && !this.#live) this.#waitForObs();
  }

  stop(): void {
    this.#stopWaiting();
    if (this.#dirty) this.#write();
  }

  status(): string {
    if (this.#noting) return `noting: ${this.#notes!.matches.length} matches, ${this.#notes!.clips.length} clips`;
    return this.#last ? `last stream: ${duration(this.#last.endedAt - this.#last.startedAt)}` : "no stream yet";
  }

  async run(def: RecapAction): Promise<void> {
    if (def.command === "clips") return this.#openClips();
    if (!this.#last) throw new Error("There is no stream to look back on yet");
    if (def.command === "copy") return this.#o.platform.copyText(recapText(this.#last));
    this.#last = { ...this.#last, closed: def.command === "close" };
    this.#save(true);
    this.#publish();
  }

  /** Saves the picture a phone drew of the last stream. Returns the file's name. */
  async savePicture(png: Buffer): Promise<string> {
    if (!this.#last) throw new Error("There is no stream to look back on yet");
    const dir = await this.#o.platform.picturesDir();
    if (!dir) throw new Error("This PC has no Pictures folder");
    return savePicture(dir, new Date(this.#last.startedAt), png);
  }

  /** CS2 shows the final scoreboard. Comes right after the show has taken in the same message. */
  matchOver(): void {
    const m = this.#notes?.matches.at(-1);
    if (!this.#noting || !this.#inMatch || !m || m.finished) return;
    m.finished = true;
    m.to = this.#now();
    if (m.to - m.from < OVER_BEFORE_MS) {
      this.#oldMatch = { map: m.map, rounds: rounds(m.score) };
      this.#notes!.matches.pop();
      this.#inMatch = false;
    }
    this.#save(true);
  }

  // ---- when the stream starts and ends ----

  /** Notes of a stream nobody saw end. */
  get #unended(): boolean {
    return this.#notes !== null && this.#notes.endedAt === null;
  }

  #follow(): void {
    const obs = this.#o.store.get("obs");
    const now = this.#now();
    if (obs?.connected && obs.streaming) {
      if (!this.#live) {
        this.#live = true;
        this.#liveAt = now;
        this.#stopWaiting();
        this.#publish();
      }
      // How long OBS has been live tells which stream this is, and comes a moment later. Don't wait for ever.
      if (!this.#noting && (obs.stream || now - this.#liveAt > 5000)) this.#begin(now - elapsed(obs.stream?.timecode));
      if (!this.#noting) return;
      this.#notes!.seenAt = now;
      this.#save(false);
      return;
    }
    if (obs?.connected) {
      if (this.#live) this.#end(now);
      else if (this.#unended) this.#end(this.#notes!.seenAt);
      return;
    }
    // Without OBS there is no telling whether you are still live.
    if (this.#live && !this.#lost) this.#waitForObs();
  }

  #waitForObs(): void {
    this.#stopWaiting();
    if (this.#live && !this.#noting) this.#begin(this.#liveAt);
    this.#settle(this.#notes!.seenAt);
    this.#live = this.#noting = false;
    this.#lost = setTimeout(() => {
      this.#lost = null;
      if (this.#unended) this.#end(this.#notes!.seenAt);
    }, LOST_MS);
    this.#lost.unref();
  }

  #stopWaiting(): void {
    if (this.#lost) clearTimeout(this.#lost);
    this.#lost = null;
  }

  /** Closes the match and the break that are going on. */
  #settle(at: number): void {
    if (this.#inMatch) this.#leaveMatch(at);
    const last = this.#notes!.breaks.at(-1);
    if (this.#onBreak && last) last.to = Math.max(last.from, at);
    this.#inMatch = this.#onBreak = false;
  }

  /** Goes on with the notes there are when this is still the same stream, or starts new ones. */
  #begin(startedAt: number): void {
    const now = this.#now();
    const n = this.#notes;
    if (n && this.#isSame(n, startedAt)) {
      const m = n.matches.at(-1);
      this.#backAt = m && m.to >= (n.endedAt ?? n.seenAt) - 2 * SAVE_MS ? now : 0;
      n.endedAt = null;
    } else {
      this.#backAt = 0;
      this.#notes = { startedAt, seenAt: now, endedAt: null, matches: [], breaks: [], clips: [], chat: null };
      this.#chatFrom = startedAt;
      this.#known.clear();
    }
    this.#noting = true;
    this.#oldMatch = null;
    this.#watch();
    this.#listen();
    this.#save(true);
  }

  #isSame(n: Notes, startedAt: number): boolean {
    const gap = startedAt - (n.endedAt ?? n.seenAt);
    // It was on already when we last saw it. OBS counts whole seconds.
    if (gap < 3000) return true;
    // A minute of trying things out isn't the start of the stream that comes after it.
    return gap < RESUME_MS && (n.endedAt ?? n.seenAt) - n.startedAt >= MIN_STREAM_MS;
  }

  #end(at: number): void {
    this.#stopWaiting();
    if (this.#live && !this.#noting) this.#begin(this.#liveAt);
    const n = this.#notes!;
    this.#settle(at);
    n.endedAt = at;
    this.#live = this.#noting = false;
    const name = (this.#o.name?.() ?? "").slice(0, 100);
    if (this.#o.pretend) this.#last = { ...this.#o.pretend(at), name };
    else if (at - n.startedAt >= MIN_STREAM_MS) this.#last = sumUp(n, at, name);
    log.info(`stream over after ${duration(at - n.startedAt)}: ${n.matches.length} matches, ${n.clips.length} clips`);
    this.#save(true);
    this.#publish();
  }

  // ---- what happens in it ----

  #watch(): void {
    const show = this.#o.store.get("show");
    if (!this.#noting || !show) return;
    this.#match(show.cs2);
    this.#break(show.view === "brb");
  }

  #match(cs2: Cs2State): void {
    const n = this.#notes!;
    const now = this.#now();
    if (cs2.status !== "match" || !cs2.map || ENDLESS.has(cs2.mode ?? "")) {
      // "off" means nothing was heard for a while: that is when you left.
      if (this.#inMatch) this.#leaveMatch(now - (cs2.status === "off" ? CS2_TIMEOUT_MS : 0));
      return;
    }
    const { map, stats } = cs2;
    let m = n.matches.at(-1);
    const score = cs2.score ?? (m?.map === map ? m.score : { us: 0, them: 0 });
    if (this.#oldMatch?.map === map && rounds(score) >= this.#oldMatch.rounds) return;
    this.#oldMatch = null;
    // The score only goes up, so a lower one is a new match, on the same map too. Left and back in time is the same one.
    const back = !!m && rounds(m.score) > 0 && now - Math.max(m.to, this.#backAt) < REJOIN_MS;
    const same = m?.map === map && rounds(score) >= rounds(m.score) && (m.finished ? rounds(score) === rounds(m.score) : this.#inMatch || back);
    if (!m || !same) {
      if (this.#inMatch) this.#leaveMatch(now);
      this.#inMatch = false;
      const before = n.matches.at(-1);
      // Left before a round was over: there is nothing to tell about it.
      if (before && rounds(before.score) === 0) n.matches.pop();
      if (n.matches.length >= MAX_MATCHES) return;
      // Your numbers from the last match can hang around until CS2 sends the new ones.
      const old = before?.stats && JSON.stringify(before.stats) === JSON.stringify(stats);
      m = { map, score, stats: old ? null : stats, from: now, to: now, finished: false };
      n.matches.push(m);
      this.#inMatch = true;
      this.#save(true);
      return;
    }
    this.#inMatch = true;
    m.score = score;
    if (!m.finished) m.to = now;
    // Loading back into a match can show zeros for a moment. Deaths never go down, but for the end of the warmup.
    if (stats && (!m.stats || stats.deaths >= m.stats.deaths || rounds(score) === 0)) m.stats = stats;
    this.#save(false);
  }

  #leaveMatch(at: number): void {
    this.#inMatch = false;
    const m = this.#notes!.matches.at(-1);
    if (!m || m.finished) return;
    m.to = Math.max(m.from, at);
    this.#save(true);
  }

  #break(on: boolean): void {
    const { breaks } = this.#notes!;
    const now = this.#now();
    const last = breaks.at(-1);
    if (on && !this.#onBreak) {
      if (last && now - last.to < BREAK_GAP_MS) last.to = now;
      else if (breaks.length < MAX_BREAKS) breaks.push({ from: now, to: now });
      else return;
    } else if (this.#onBreak && last) {
      last.to = now;
    }
    if (on === this.#onBreak) return;
    this.#onBreak = on;
    this.#save(true);
  }

  #clip(path: unknown): void {
    if (!this.#noting) return;
    this.#clipFolder = cleanFolder(path, true) ?? this.#clipFolder;
    const { clips } = this.#notes!;
    if (clips.length < MAX_CLIPS) clips.push(this.#now());
    this.#save(true);
  }

  #listen(): void {
    const chat = this.#o.store.get("chat");
    const n = this.#notes;
    if (!this.#noting || !n || !chat) return;
    const fresh = chat.messages.filter((m) => m.kind === "message" && m.at >= this.#chatFrom && !this.#known.has(m.id));
    this.#known = new Set(chat.messages.map((m) => m.id));
    if (fresh.length || chat.sources.some((s) => s.status === "live")) n.chat ??= { total: 0, width: FIRST_SLICE_MS, counts: [] };
    if (!fresh.length) return;
    const longest = Math.max(0, this.#now() - n.startedAt);
    // The platforms' clocks can be a little ahead.
    for (const m of fresh) countChat(n.chat!, Math.min(Math.max(0, m.at - n.startedAt), longest));
    this.#save(false);
  }

  // ---- actions ----

  /** Only ever a folder OBS named: the phone just says "open it". */
  async #openClips(): Promise<void> {
    const { obs, platform, folderExists = existsSync } = this.#o;
    let folder = this.#clipFolder;
    if (!folder || !folderExists(folder)) {
      if (!obs?.connected) throw new Error("Open OBS first: it knows where your clips are");
      folder = await obs.call<{ recordDirectory?: unknown }>("GetRecordDirectory").then((r) => cleanFolder(r.recordDirectory));
      if (!folder || !folderExists(folder)) throw new Error("The folder OBS saves clips in isn't there. Check OBS > Settings > Output");
    }
    await platform.openUrl(folder);
  }

  // ---- keeping it ----

  #publish(): void {
    this.#o.store.set("recap", this.#live || this.#unended ? null : this.#last);
  }

  #load(): Saved {
    const { path } = this.#o;
    if (!path) return NOTHING;
    try {
      return readSaved(readFileSync(path, "utf8"));
    } catch {
      return NOTHING; // not there yet
    }
  }

  /** Something worth keeping happened. The rest (a score, chat, the time) can wait for the next minute. */
  #save(event: boolean): void {
    this.#dirty = true;
    if (event || this.#now() - this.#savedAt >= SAVE_MS) this.#write();
  }

  #write(): void {
    this.#dirty = false;
    this.#savedAt = this.#now();
    const { path } = this.#o;
    if (!path) return;
    // What is going on right now lasts at least until now.
    const n = this.#notes;
    if (this.#inMatch && n && !n.matches.at(-1)!.finished) n.matches.at(-1)!.to = this.#savedAt;
    if (this.#onBreak && n) n.breaks.at(-1)!.to = this.#savedAt;
    const saved: Saved = { notes: this.#notes, last: this.#last, clipFolder: this.#clipFolder };
    try {
      // Written next to it and then swapped, so a power cut leaves the old file or the new one, never half of one.
      writeFileSync(`${path}.tmp`, JSON.stringify(saved));
      renameSync(`${path}.tmp`, path);
      this.#saveFailed = false;
    } catch (err) {
      if (!this.#saveFailed) log.warn(`could not write ${path}: ${errorMessage(err)}`);
      this.#saveFailed = true;
      // Tried again within a minute while you are live, or else when DeskDeck stops.
      this.#dirty = true;
    }
  }
}
