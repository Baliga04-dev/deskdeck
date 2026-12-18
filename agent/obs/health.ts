// Is the stream OK right now? Looks at the last ~10 seconds of OBS's frame counters, the way OBS's own
// Stats dock does, and names the one thing to fix. Also the fader ↔ dB mapping for the mixer.

import type { StreamHealth } from "../../shared/protocol.ts";

/** Counters from GetStreamStatus (network) and GetStats (encoder, render), all cumulative. */
export interface HealthSample {
  at: number;
  netSkipped: number;
  netTotal: number;
  encSkipped: number;
  encTotal: number;
  renderSkipped: number;
  renderTotal: number;
}

export const HEALTH_WINDOW_MS = 10_000;
const WARN = 0.01;
const BAD = 0.05;
/** Below this, after the first seconds, almost nothing is reaching the server. */
const MIN_KBPS = 100;
const SETTLE_MS = 8_000;

export const ISSUES = {
  reconnecting: "Reconnecting to the server",
  noData: "Nothing reaching the server",
  network: "Network is dropping frames: lower the bitrate",
  encoder: "Encoder can't keep up: pick a faster preset",
  render: "GPU is maxed out: cap your FPS in CS2",
} as const;

function ratio(skipped: number, total: number): number {
  return total > 0 && skipped > 0 ? skipped / total : 0;
}

/** Keeps the samples that cover the last window (plus the one just before it, as the baseline). */
export function trimSamples(samples: HealthSample[], now: number): HealthSample[] {
  const inside = samples.findIndex((s) => now - s.at <= HEALTH_WINDOW_MS);
  if (inside < 0) return samples.slice(-1);
  return samples.slice(Math.max(0, inside - 1));
}

export function assessHealth(
  samples: HealthSample[],
  live: { reconnecting: boolean; kbps: number; liveForMs: number },
): { health: StreamHealth; issue: string | null } {
  if (live.reconnecting) return { health: "bad", issue: ISSUES.reconnecting };
  if (live.liveForMs > SETTLE_MS && live.kbps < MIN_KBPS) return { health: "bad", issue: ISSUES.noData };
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last || first === last) return { health: "good", issue: null };

  // Worst first: the network is what viewers notice, then the encoder, then rendering.
  const checks: [number, string][] = [
    [ratio(last.netSkipped - first.netSkipped, last.netTotal - first.netTotal), ISSUES.network],
    [ratio(last.encSkipped - first.encSkipped, last.encTotal - first.encTotal), ISSUES.encoder],
    [ratio(last.renderSkipped - first.renderSkipped, last.renderTotal - first.renderTotal), ISSUES.render],
  ];
  for (const [value, issue] of checks) if (value >= BAD) return { health: "bad", issue };
  for (const [value, issue] of checks) if (value >= WARN) return { health: "warn", issue };
  return { health: "good", issue: null };
}

// ---- mixer faders: 0–100 on the phone, -60 dB … 0 dB in OBS (0 = silent) ----

const FLOOR_DB = -60;
/** OBS's own minimum. */
const SILENT_DB = -100;

export function faderToDb(position: number): number {
  if (position <= 0) return SILENT_DB;
  const p = Math.min(100, position) / 100;
  return Math.round((FLOOR_DB + p * -FLOOR_DB) * 10) / 10;
}

export function dbToFader(db: unknown): number | null {
  if (typeof db !== "number" || Number.isNaN(db)) return null;
  if (db <= FLOOR_DB) return 0;
  return Math.min(100, Math.round(((db - FLOOR_DB) / -FLOOR_DB) * 100));
}
