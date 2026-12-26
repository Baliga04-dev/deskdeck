// The strip of rounds on the match screen: one mark for every round that was played, is being played or may still come.

import type { Cs2State } from "../../shared/protocol.ts";
import { HALF, OVERTIME_HALF, matchLength } from "../../shared/rounds.ts";

export interface Mark {
  /** "none" keeps a place free, so the others stay where they are. */
  is: "won" | "lost" | "now" | "next" | "none";
  /** The first round of a second half or an overtime stands a little apart. */
  apart: boolean;
}

/** Where nobody knows how long the match gets, the marks are as wide as in a match that goes the distance. */
const USUAL = 24;

export function roundMarks({ mode, rounds, round }: Pick<Cs2State, "mode" | "rounds" | "round">): Mark[] {
  if (!rounds) return [];
  const half = HALF[mode ?? ""];
  const playing = round !== null && round > rounds.length;
  const reached = rounds.length + (playing ? 1 : 0);
  const total = half ? matchLength(reached, half) : Math.max(USUAL, reached);
  const won = rounds.filter(Boolean).length;
  // More than half of all rounds: the match is over, and what is left of it is never played.
  const more = half !== undefined && Math.max(won, rounds.length - won) <= total / 2;
  return Array.from({ length: total }, (_, i) => ({
    is: i < rounds.length ? (rounds[i] ? "won" : "lost") : i < reached ? "now" : more ? "next" : "none",
    apart: half !== undefined && (i === half || (i >= 2 * half && (i - 2 * half) % (2 * OVERTIME_HALF) === 0)),
  }));
}
