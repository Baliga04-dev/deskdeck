// How a CS2 match is cut up: two halves, then overtimes of three rounds a side. The PC needs it to tell who was on which
// side in a round, the phone to draw the rounds.

/** Rounds in a half, by mode. The others have no halves, or not always the same ones. */
export const HALF: Readonly<Partial<Record<string, number>>> = { Premier: 12, Competitive: 12, Wingman: 8 };
export const OVERTIME_HALF = 3;

/**
 * How often the teams have changed sides before this round (from 1). An overtime begins on the sides the round before it
 * was played on, and they change halfway through it.
 */
export function swapsBefore(round: number, half: number): number {
  if (round <= 2 * half) return round <= half ? 0 : 1;
  return 1 + Math.floor((round - 1 - 2 * half + OVERTIME_HALF) / (2 * OVERTIME_HALF));
}

/** How many rounds the match has when it goes all the way, with as many overtimes as this round needs. */
export function matchLength(round: number, half: number): number {
  const overtime = 2 * OVERTIME_HALF;
  return 2 * half + Math.max(0, Math.ceil((round - 2 * half) / overtime)) * overtime;
}
