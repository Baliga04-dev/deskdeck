// A fingerprint of the panel files the PC serves. Phones get it in the welcome and reload themselves when it
// changes, so an update never needs a manual reload, let alone a new pairing.

import { createHash } from "node:crypto";
import { statSync, type Stats } from "node:fs";
import { join } from "node:path";

export const PANEL_FILES = ["index.html", "app.js", "styles.css"];

export function panelFingerprint(dir: string, files = PANEL_FILES, stat: (path: string) => Pick<Stats, "size" | "mtimeMs"> = statSync): string {
  const hash = createHash("sha1");
  for (const file of files) {
    try {
      const s = stat(join(dir, file));
      hash.update(`${file}:${s.size}:${s.mtimeMs};`);
    } catch {
      hash.update(`${file}:missing;`);
    }
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * Checks the fingerprint every `intervalMs` and calls `onChange` once it has changed and then held still for
 * one more check, so phones never reload into a half-written bundle. Returns a stop function.
 */
export function watchPanel(current: () => string, onChange: (build: string) => void, intervalMs = 2000): () => void {
  let known = current();
  let candidate: string | null = null;
  const timer = setInterval(() => {
    const next = current();
    if (next === known) {
      candidate = null;
    } else if (next !== candidate) {
      candidate = next;
    } else {
      known = next;
      candidate = null;
      onChange(next);
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
