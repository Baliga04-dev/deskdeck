// HTTP: panel files for everyone, /pair and /health for this PC only, WebSocket upgrade on /ws.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { WS_PATH } from "../shared/protocol.ts";
import type { Hub } from "./hub.ts";
import { createLogger, errorMessage } from "./log.ts";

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
};

const PANEL_CSP =
  "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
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
      const url = new URL(req.url ?? "/", "http://placeholder");
      const path = url.pathname;
      const pcOnly = path === "/pair" || path === "/pair/reset" || path === "/health";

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
        } else if (path === "/health" && req.method === "GET") {
          send(res, 200, JSON.stringify(opts.health(), null, 2), MIME[".json"]!);
        } else {
          send(res, 405, "Method not allowed", "text/plain; charset=utf-8");
        }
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
      send(res, 200, await readFile(file), type, type.startsWith("text/html") ? { "Content-Security-Policy": PANEL_CSP } : {});
    } catch (err) {
      log.error("request failed", err);
      if (!res.headersSent) send(res, 500, "Internal error: " + errorMessage(err), "text/plain; charset=utf-8");
      else res.end();
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://placeholder").pathname;
    if (path !== WS_PATH) {
      socket.destroy();
      return;
    }
    opts.hub.handleUpgrade(req, socket, head);
  });

  return server;
}
