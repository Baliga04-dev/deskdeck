// Every round of the match as won or lost. CS2 only says which side won a round, and the teams change sides, so who that was
// has to be worked out. What comes out is used only when it adds up to the score: a wrong history is worse than none.

import { swapsBefore } from "../../shared/rounds.ts";

export type Side = "CT" | "T";
export interface Score {
  us: number;
  them: number;
}

/** "ct_win_elimination", "t_win_bomb", "ct_win_defuse", ... */
const winner = (outcome: unknown): Side | null => {
  const side = typeof outcome === "string" ? /^(ct|t)_win_/.exec(outcome)?.[1] : undefined;
  return side ? (side === "ct" ? "CT" : "T") : null;
};

/**
 * Reads CS2's list of rounds, {"1": "ct_win_elimination", "2": "t_win_bomb", ...}, as won (true) or lost by us.
 * `side` is the one we are on now, `half` how many rounds a half has. Null when the list and the score don't tell the same story.
 */
export function readRounds(wins: unknown, side: Side, { us, them }: Score, half: number): boolean[] | null {
  const played = us + them;
  const list = typeof wins === "object" && wins !== null ? (wins as Record<string, unknown>) : {};
  // CS2 starts its list again in every overtime, so then the rounds before it are missing.
  if (us < 0 || them < 0 || Object.keys(list).length !== played) return null;
  if (played === 0) return [];
  const winners: Side[] = [];
  for (let round = 1; round <= played; round++) {
    const won = winner(list[round]);
    if (!won) return null;
    winners.push(won);
  }
  // Between two halves the change of sides may or may not have happened yet: the reading that fits the score is the right one.
  const readings = [...new Set([swapsBefore(played, half), swapsBefore(played + 1, half)])]
    .map((swaps) => winners.map((won, i) => (won === side) === ((swaps - swapsBefore(i + 1, half)) % 2 === 0)))
    .filter((rounds) => rounds.filter(Boolean).length === us);
  // At 6 – 6 both fit.
  return readings.length === 1 ? readings[0]! : null;
}

/** The rounds we knew, with the one that has ended since. Null when the score moved in any other way. */
export function carryOn(known: boolean[], { us, them }: Score): boolean[] | null {
  const won = us - known.filter(Boolean).length;
  const lost = them - known.filter((r) => !r).length;
  if (won === 0 && lost === 0) return known;
  if (won + lost !== 1 || won * lost !== 0) return null;
  return [...known, won === 1];
}
