// HTTP: panel files for everyone, /pair and /health for this PC only, WebSocket upgrade on /ws.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { WS_PATH } from "../shared/protocol.ts";
import type { Hub } from "./hub.ts";
import type { OverlayFeed } from "./show/overlay.ts";
import { createLogger, errorMessage } from "./log.ts";
import { receivePicture } from "./pictures.ts";

const log = createLogger("http");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** `homes`: the PC's fixed addresses, which the panel checks before it moves there. */
const panelCsp = (homes: string[]) =>
  `default-src 'self'; connect-src 'self' ws: wss: ${homes.join(" ")}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; ` +
  "script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const PAIR_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

export interface ServerOptions {
  staticDir: string;
  hub: Hub;
  port: () => number;
  pairPage: () => Promise<string>;
  health: () => Record<string, unknown>;
  resetPairing: () => void;
  /** Origins of the PC's fixed addresses, e.g. "http://192.168.0.50:8765". */
  homes?: () => string[];
  /** Feeds the stream's own screens in OBS. */
  overlay?: OverlayFeed | null;
  /** A game state message from CS2. False when it doesn't carry our token. */
  cs2?: ((body: unknown) => boolean) | null;
  /** Saves a picture a paired phone made, and says what the file is called. */
  savePicture?: ((png: Buffer) => Promise<string>) | null;
  /** What a coding agent is up to (agent/claude/hook.ts). False when it doesn't carry our token. */
  agents?: ((body: unknown) => boolean) | null;
  /** How much of Claude's limits is gone (agent/claude/status.ts). False when it doesn't carry our token. */
  usage?: ((body: unknown) => boolean) | null;
}

/** CS2's messages are a few KB and an agent's less than one; anything bigger is neither. */
const MAX_BODY_BYTES = 256 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

export function isLoopback(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

/** Blocks DNS rebinding: a PC-only page must be addressed as localhost, not some other name. */
export function isLocalHostHeader(req: IncomingMessage, port: number): boolean {
  const host = (req.headers.host ?? "").toLowerCase();
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host);
}

/** The path that was asked for, or "" when it can't be read: "//" is no address, and asking for it must not take the agent down. */
const pathOf = (req: IncomingMessage) => URL.parse(req.url ?? "/", "http://placeholder")?.pathname ?? "";

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extra,
  });
  res.end(body);
}

export function createServer(opts: ServerOptions): Server {
  const server = createHttpServer(async (req, res) => {
    try {
      const path = pathOf(req);
      const pcOnly = path === "/pair" || path === "/pair/reset" || path === "/health" || path === "/cs2" || path === "/agents" || path === "/usage" || path.startsWith("/overlay/");

      if (pcOnly) {
        if (!isLoopback(req) || !isLocalHostHeader(req, opts.port())) {
          send(res, 403, "Open this page on the PC itself: http://127.0.0.1:" + opts.port() + path, "text/plain; charset=utf-8");
          return;
        }
        if (path === "/pair" && req.method === "GET") {
          send(res, 200, await opts.pairPage(), MIME[".html"]!, { "Content-Security-Policy": PAIR_CSP });
        } else if (path === "/pair/reset" && req.method === "POST") {
          const origin = req.headers.origin;
          if (origin && origin !== `http://${req.headers.host}`) {
            send(res, 403, "Cross-site request refused", "text/plain; charset=utf-8");
            return;
          }
          opts.resetPairing();
          res.writeHead(303, { Location: "/pair" });
          res.end();
        } else if (path === "/cs2" && req.method === "POST") {
          const ok = opts.cs2?.(await readJson(req)) ?? false;
          send(res, ok ? 200 : 403, "", "text/plain; charset=utf-8");
        } else if (path === "/agents" && req.method === "POST") {
          const ok = opts.agents?.(await readJson(req)) ?? false;
          send(res, ok ? 200 : 403, "", "text/plain; charset=utf-8");
        } else if (path === "/usage" && req.method === "POST") {
          const ok = opts.usage?.(await readJson(req)) ?? false;
          send(res, ok ? 200 : 403, "", "text/plain; charset=utf-8");
        } else if (path === "/overlay/events" && req.method === "GET" && opts.overlay) {
          opts.overlay.open(res);
        } else if (path.startsWith("/overlay/pictures/") && req.method === "GET" && opts.overlay) {
          const picture = await opts.overlay.picture(decodeURIComponent(path.slice("/overlay/pictures/".length)));
          if (picture) send(res, 200, picture.body, picture.type);
          else send(res, 404, "Not found", "text/plain; charset=utf-8");
        } else if (path === "/health" && req.method === "GET") {
          send(res, 200, JSON.stringify(opts.health(), null, 2), MIME[".json"]!);
        } else {
          send(res, 405, "Method not allowed", "text/plain; charset=utf-8");
        }
        return;
      }

      if (path === "/pictures" && req.method === "POST" && opts.savePicture) {
        const { status, text } = await receivePicture(req, opts.hub, opts.savePicture);
        // The rest of something far too big is not worth reading.
        if (status === 413) res.once("finish", () => req.destroy());
        send(res, status, text, "text/plain; charset=utf-8", status === 413 ? { Connection: "close" } : {});
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method not allowed", "text/plain; charset=utf-8");
        return;
      }
      const name = path === "/" ? "index.html" : path.slice(1);
      const file = join(opts.staticDir, name);
      if (!SAFE_NAME.test(name) || !existsSync(file)) {
        send(res, 404, "Not found", "text/plain; charset=utf-8");
        return;
      }
      const type = MIME[extname(name).toLowerCase()] ?? "application/octet-stream";
      send(res, 200, await readFile(file), type, type.startsWith("text/html") ? { "Content-Security-Policy": panelCsp(opts.homes?.() ?? []) } : {});
    } catch (err) {
      log.error("request failed", err);
      if (!res.headersSent) send(res, 500, "Internal error: " + errorMessage(err), "text/plain; charset=utf-8");
      else res.end();
    }
  });

  server.on("upgrade", (req, socket, head) => {
    // From here on nobody else listens: a phone that hangs up badly would end the agent.
    socket.on("error", () => socket.destroy());
    if (pathOf(req) !== WS_PATH) {
      socket.destroy();
      return;
    }
    opts.hub.handleUpgrade(req, socket, head);
  });

  return server;
}
