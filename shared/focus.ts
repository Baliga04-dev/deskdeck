// What the state of the focus timer means, the same on the PC and on the phones.

import type { FocusState } from "./protocol.ts";

type Focus = FocusState | null | undefined;

/** The time is running, so nothing may call for you. In a pause you are being interrupted already: then questions come through. */
export const isRunning = (f: Focus): boolean => !!f && f.endsAt !== null;

/** Started and not over yet, pauses included. */
export const inFocus = (f: Focus): boolean => !!f && !f.over;

/** Whole seconds to show at `now` (the PC's clock): all of them at the start, and 0 only once it is over. */
export function secondsLeft(f: FocusState, now: number): number {
  if (f.endsAt === null) return f.left;
  return Math.min(f.total, Math.max(0, Math.ceil((f.endsAt - now) / 1000)));
}
