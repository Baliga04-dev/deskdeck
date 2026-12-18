// What the stream's own screens (panel/src/overlay) show, pushed to OBS's browser sources over
// server-sent events. Only this PC can read it: see the loopback check in server.ts.

import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { OverlayData } from "../../shared/protocol.ts";

const PICTURE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
const MAX_PICTURES = 40;

/** Your own BRB pictures, by file name. */
export function listPictures(dir: string): string[] {
  try {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => Object.hasOwn(PICTURE_TYPES, extname(f).toLowerCase()) && !f.startsWith("."))
      .sort()
      .slice(0, MAX_PICTURES);
  } catch {
    return [];
  }
}

export class OverlayFeed {
  #data: () => OverlayData;
  #dir: string;
  #clients = new Set<ServerResponse>();
  #last = "";
  #beat: NodeJS.Timeout;

  constructor(data: () => OverlayData, picturesDir: string) {
    this.#data = data;
    this.#dir = picturesDir;
    this.#beat = setInterval(() => this.#clients.forEach((c) => c.write(": still here\n\n")), 20_000);
    this.#beat.unref();
  }

  /** Tells every screen when something they show has changed. */
  push(): void {
    if (this.#clients.size === 0) return;
    const text = JSON.stringify(this.#data());
    if (text === this.#last) return;
    this.#last = text;
    for (const c of this.#clients) c.write(`data: ${text}\n\n`);
  }

  open(res: ServerResponse): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    this.#last = JSON.stringify(this.#data());
    res.write(`retry: 2000\ndata: ${this.#last}\n\n`);
    this.#clients.add(res);
    res.on("close", () => this.#clients.delete(res));
  }

  /** Only names that are in the folder listing can be read, so a path can't wander off. */
  async picture(name: string): Promise<{ body: Buffer; type: string } | null> {
    if (!listPictures(this.#dir).includes(name)) return null;
    return { body: await readFile(join(this.#dir, name)), type: PICTURE_TYPES[extname(name).toLowerCase()]! };
  }

  close(): void {
    clearInterval(this.#beat);
    for (const c of this.#clients) c.end();
  }
}
