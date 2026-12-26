// A stream in words: the headline and the line under it on the phone, and the text for the PC's clipboard.
// What is missing is left out, never said to be zero.

import type { RecapState } from "./protocol.ts";

type Match = RecapState["matches"][number];

/** "2 h 41 min", "3 h", "47 min". */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
}

/** "5 clips", "1 clip", "12,480 chat messages", or "" for none. */
export function many(n: number, one: string, more = `${one}s`): string {
  return n > 0 ? `${n.toLocaleString("en-US")} ${n === 1 ? one : more}` : "";
}

export type Outcome = "won" | "lost" | "drew" | "open";

/** open: you left early, or it was still going when the stream ended. */
export function outcome(m: Match): Outcome {
  if (!m.finished) return "open";
  return m.score.us > m.score.them ? "won" : m.score.us < m.score.them ? "lost" : "drew";
}

const list = (words: string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? ""));

export const headline = (r: RecapState): string => `${duration(r.endedAt - r.startedAt)} live`;

function wins(matches: Match[]): string {
  const over = matches.map(outcome).filter((o) => o !== "open");
  if (over.length > 1) return `Won ${over.filter((o) => o === "won").length} of ${over.length}`;
  return over[0] ? { won: "Won the match", lost: "Lost the match", drew: "Drew the match", open: "" }[over[0]] : "";
}

/** "Won 2 of 3, 52 / 44 / 13, 5 clips, 318 chat messages". */
export function recapLine(r: RecapState): string {
  const { stats } = r;
  return [
    wins(r.matches),
    stats && `${stats.kills} / ${stats.deaths} / ${stats.assists}`,
    many(r.clips.length, "clip"),
    many(r.chat?.total ?? 0, "chat message"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** More maps than this read like a list of the whole game. */
const MAX_MAPS = 4;

function matchWords(matches: Match[]): string {
  const over = matches.filter((m) => m.finished);
  const played = over.length ? over : matches;
  if (!played.length) return "";
  const maps = [...new Set(played.map((m) => m.map))];
  const where = maps.length > MAX_MAPS ? `${maps.length} maps` : list(maps);
  if (!over.length) return `Played ${where}.`;
  if (over.length === 1) {
    const { us, them } = over[0]!.score;
    return `${{ won: "Won", lost: "Lost", drew: "Drew", open: "" }[outcome(over[0]!)]} ${us} to ${them} on ${where}.`;
  }
  const all = over.length === 2 ? "both matches" : `all ${over.length} matches`;
  const won = over.filter((m) => outcome(m) === "won").length;
  const lost = over.filter((m) => outcome(m) === "lost").length;
  if (won === over.length) return `Won ${all} on ${where}.`;
  if (lost === over.length) return `Lost ${all} on ${where}.`;
  return won ? `Won ${won} of ${over.length} on ${where}.` : `Played ${over.length} matches on ${where}.`;
}

/** "2 h 41 min live. Won 2 of 3 on Mirage, Inferno and Ancient. 52 kills, 5 clips." */
export function recapText(r: RecapState): string {
  const made = [many(r.stats?.kills ?? 0, "kill"), many(r.clips.length, "clip")].filter(Boolean);
  // With no match to tell about, the people who came by are the story.
  if (!r.matches.length) made.push(...[many(r.chat?.total ?? 0, "chat message")].filter(Boolean));
  return [`${headline(r)}.`, matchWords(r.matches), made.length ? `${made.join(", ")}.` : ""].filter(Boolean).join(" ");
}
