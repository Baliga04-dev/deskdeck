// The focus timer on the phone: its words, its seconds and its line, for the view on the home screen and the edge.

import { secondsLeft } from "../../shared/focus.ts";
import type { FocusState } from "../../shared/protocol.ts";
import type { Store } from "./store.ts";

/** "18:20", "09:59", "104:00". Always two digits before the colon, so that nothing moves when ten minutes become nine. */
export function focusTime(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`;
}

/**
 * Makes the listener for the "focus" topic. It calls `draw` on every change and, while the time runs, just after each
 * second of it has passed, so that the number changes evenly. It stops when `node` leaves the page.
 */
export function eachSecond(store: Store, node: { isConnected: boolean }, draw: (f: FocusState | null, left: number) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    clearTimeout(timer);
    const f = store.get("focus") ?? null;
    const now = store.now();
    draw(f, f ? secondsLeft(f, now) : 0);
    if (f?.endsAt && f.endsAt > now) timer = setTimeout(() => node.isConnected && tick(), ((f.endsAt - now) % 1000) + 5);
  };
  return tick;
}

/** The line under the time: what waits, and only what really does. */
export function focusLine(store: Store): string {
  const f = store.get("focus");
  if (!f) return "";
  const state = store.get("agents");
  const agents = !!state?.sessions.length;
  const chat = !!store.get("chat")?.sources.some((s) => s.status === "live");
  if (f.over) {
    const n = store.get("missed")?.total ?? 0;
    return n ? `${n} chat ${n === 1 ? "message" : "messages"} waited for you` : "";
  }
  // Paused in the middle of a CS2 round, that is what they wait for.
  if (f.endsAt === null) return !agents ? "" : state.quiet ? "Agents wait until you're out of the round" : "Agents can reach you while it is paused";
  if (agents && chat) return "Agents and chat wait until it ends";
  return agents ? "Agents wait until it ends" : chat ? "Chat waits until it ends" : "";
}

/** It moves in steps you can only just see, so a long timer needn't be drawn every second. */
const STEP = 2;

/**
 * How a line round a rectangle with round corners is dashed when `left` (0 to 1) of the time is still to go. The browser
 * starts at the upper left corner and goes right; the line runs out like a clock hand, from the top in the middle.
 */
export function edgeDash(w: number, h: number, radius: number, left: number): { around: number; line: number; offset: number } {
  const around = 2 * (w + h) - 8 * radius + 2 * Math.PI * radius;
  const line = Math.min(around, Math.ceil((around * left) / STEP) * STEP);
  return { around, line, offset: line - (w / 2 - radius) };
}
