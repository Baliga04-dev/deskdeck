// How far the song is. Apps say so only now and then ("1:12, as of 9:41:07"), so the seconds in between are worked out here.

import type { MediaState } from "../../shared/protocol.ts";

type Song = Pick<MediaState, "status" | "timeline">;

/** Seconds into the song at `now` (the PC's clock). */
export function songPosition({ status, timeline }: Song, now: number): number {
  if (!timeline) return 0;
  const since = status === "playing" ? Math.max(0, (now - timeline.at) / 1000) : 0;
  return Math.min(timeline.position + since, timeline.duration);
}

/** "2:14", "1:02:03". */
export function songTime(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
