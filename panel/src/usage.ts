// What Claude's usage limits come to, in words. No page needed, so it can be tested.

import type { UsageState, UsageWindow } from "../../shared/protocol.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The two limits. `old`: how long ago Claude Code spoke before its word is dated instead of trusted. */
export const LIMITS = {
  session: { name: "5 hours", length: 5 * HOUR, parts: 5, old: HOUR, round: 5 * MINUTE },
  week: { name: "Week", length: 7 * DAY, parts: 7, old: 6 * HOUR, round: HOUR },
} as const;
export type LimitKey = keyof typeof LIMITS;

export interface Ruler {
  /** "62%", or "" when nobody has said. */
  percent: string;
  /** 0–100, for the bar. */
  used: number;
  /** 0–1 of the time, for the thin tick. null when it isn't running. */
  gone: number | null;
  /** The one thing worth knowing about it. */
  says: string;
  /** It runs out too early, or has. */
  warn: boolean;
  resets: string;
}

/**
 * When the limit is used up if you go on as you did since it started. Infinity when that is never, null in the first
 * tenth of the time: one long question right at the start says nothing about the hours after it.
 */
export function runsOutAt({ used, resetsAt }: UsageWindow, length: number, now: number): number | null {
  const start = resetsAt - length;
  const gone = now - start;
  if (gone < length / 10) return null;
  return used > 0 ? start + (gone / used) * 100 : Infinity;
}

const clock = (at: number, clock24h: boolean) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: !clock24h });

/** "1:10 AM", with the day when the time alone could be another one: "Mon 9:30 AM". */
export function when(at: number, now: number, clock24h: boolean): string {
  const near = Math.abs(at - now) < 8 * HOUR || new Date(at).toDateString() === new Date(now).toDateString();
  return near ? clock(at, clock24h) : `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${clock(at, clock24h)}`;
}

/** "2 h ago", "3 days ago". */
export function ago(ms: number): string {
  const hours = Math.floor(ms / HOUR);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

export function ruler(key: LimitKey, w: UsageWindow | null, at: number, now: number, clock24h: boolean): Ruler {
  const { length, old, round } = LIMITS[key];
  const none = { percent: "", used: 0, gone: null, says: "No number yet", warn: false, resets: "" };
  if (!w) return none;
  if (w.resetsAt <= now) {
    const time = when(w.resetsAt, now, clock24h);
    return { ...none, percent: "0%", says: `Started over ${/^\d/.test(time) ? "at " : ""}${time}` };
  }
  const resets = when(w.resetsAt, now, clock24h);
  const shared = {
    // 99.6 is not used up.
    percent: `${w.used >= 100 ? 100 : Math.min(99, Math.round(w.used))}%`,
    used: w.used,
    gone: Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / length)),
    resets: `Resets ${resets}`,
  };
  // The one thing that stays true however long ago it was said.
  if (w.used >= 100) return { ...shared, says: `Used up until ${resets}`, warn: true, resets: "" };
  if (now - at >= old) return { ...shared, says: ago(now - at), warn: false };
  const out = runsOutAt(w, length, now);
  if (out === null) return { ...shared, says: "", warn: false };
  // A few minutes short of five hours is within what a guess like this is off by.
  if (out > w.resetsAt - length / 30) return { ...shared, says: "On pace", warn: false };
  const about = Math.round(out / round) * round;
  return { ...shared, says: about - now < round ? "About to run out" : `Runs out about ${when(about, now, clock24h)}`, warn: true };
}

/** Why there is nothing to show: Claude Code isn't linked, or it is and hasn't said. null when there are numbers. */
export function missing(state: UsageState | null | undefined): "link" | "reply" | null {
  return state?.session || state?.week ? null : state ? "reply" : "link";
}
