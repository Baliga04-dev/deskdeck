// Number formatting for tiles.

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function bytes(n: number, digits = 1): string {
  let value = n;
  let unit = 0;
  // Three digits at most: 1000 KB is "1.0 MB" already, so a number keeps to the room it has.
  while (value >= 999.5 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = value >= 99.95 || unit === 0 ? Math.round(value).toString() : value.toFixed(digits);
  return `${shown} ${UNITS[unit]}`;
}

/** "1.6 MB/s", "16 MB/s", "230 KB/s": never wider than three digits, because it changes every second. */
export function rate(bytesPerSecond: number): string {
  return `${bytes(bytesPerSecond).replace(/^(\d\d)\.\d/, "$1")}/s`;
}

export function bitrate(kbps: number): string {
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}

export function percentOf(used: number, total: number): number {
  return total > 0 ? Math.round((used / total) * 100) : 0;
}

export type Level = "ok" | "warn" | "hot";

export function level(value: number, warnAt: number, hotAt: number): Level {
  return value >= hotAt ? "hot" : value >= warnAt ? "warn" : "ok";
}
