// Minimal OBS WebSocket v5 client (OBS Studio 28+ has the server built in).
// Protocol: https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import WebSocket from "ws";

const OP_HELLO = 0;
const OP_IDENTIFY = 1;
const OP_IDENTIFIED = 2;
const OP_EVENT = 5;
const OP_REQUEST = 6;
const OP_REQUEST_RESPONSE = 7;

export const EVENTS_GENERAL = 1 << 0;
export const EVENTS_SCENES = 1 << 2;
export const EVENTS_INPUTS = 1 << 3;
export const EVENTS_OUTPUTS = 1 << 6;
export const EVENTS_SCENE_ITEMS = 1 << 7;
/** Not in OBS's default set: only sent when asked for. */
export const EVENTS_ITEM_TRANSFORMS = 1 << 19;

/** One request to OBS. Scene code takes this rather than the client, so it can run against a stand-in. */
export type ObsCall = <T = Record<string, unknown>>(requestType: string, requestData?: Record<string, unknown>) => Promise<T>;

const CLOSE_REASONS: Record<number, string> = {
  4009: "OBS rejected the password: set obsPassword in config/secrets.json to the one in OBS → Tools → WebSocket Server Settings",
  4010: "this OBS is too old for DeskDeck (needs OBS 28 or newer)",
};

export function authResponse(password: string, salt: string, challenge: string): string {
  const secret = createHash("sha256").update(password + salt).digest("base64");
  return createHash("sha256").update(secret + challenge).digest("base64");
}

export class ObsRequestError extends Error {
  readonly code: number;
  constructor(requestType: string, code: number, comment?: string) {
    super(`OBS ${requestType} failed (${code}${comment ? `: ${comment}` : ""})`);
    this.code = code;
  }
}

interface Pending {
  type: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

type ObsEvents = {
  event: [type: string, data: Record<string, unknown>];
  close: [reason: string];
};

export class ObsClient extends EventEmitter<ObsEvents> {
  #ws: WebSocket | null = null;
  #pending = new Map<string, Pending>();
  #nextId = 1;
  #identified = false;

  get connected(): boolean {
    return this.#identified;
  }

  connect(url: string, password: string, eventSubscriptions: number, timeoutMs = 5000): Promise<void> {
    this.close();
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, "obswebsocket.json", { handshakeTimeout: timeoutMs });
      this.#ws = ws;
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => {
        finish(new Error("OBS did not answer in time"));
        ws.terminate();
      }, timeoutMs);

      ws.on("message", (raw) => {
        let msg: { op: number; d: Record<string, unknown> };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        switch (msg.op) {
          case OP_HELLO: {
            const auth = msg.d.authentication as { challenge: string; salt: string } | undefined;
            const identify: Record<string, unknown> = { rpcVersion: 1, eventSubscriptions };
            if (auth) {
              if (!password) {
                finish(new Error("OBS asks for a password DeskDeck could not find: in OBS, Tools → WebSocket Server Settings → Show Connect Info, and put it in config/secrets.json as obsPassword"));
                ws.close();
                return;
              }
              identify.authentication = authResponse(password, auth.salt, auth.challenge);
            }
            ws.send(JSON.stringify({ op: OP_IDENTIFY, d: identify }));
            break;
          }
          case OP_IDENTIFIED:
            this.#identified = true;
            finish();
            break;
          case OP_EVENT:
            this.emit("event", msg.d.eventType as string, (msg.d.eventData as Record<string, unknown>) ?? {});
            break;
          case OP_REQUEST_RESPONSE: {
            const pending = this.#pending.get(msg.d.requestId as string);
            if (!pending) return;
            this.#pending.delete(msg.d.requestId as string);
            clearTimeout(pending.timer);
            const status = msg.d.requestStatus as { result: boolean; code: number; comment?: string };
            if (status.result) pending.resolve(msg.d.responseData ?? {});
            else pending.reject(new ObsRequestError(pending.type, status.code, status.comment));
            break;
          }
        }
      });

      ws.on("error", (err: NodeJS.ErrnoException) => {
        const friendly =
          err.code === "ECONNREFUSED"
            ? "OBS is not running, or its WebSocket server is off (OBS → Tools → WebSocket Server Settings)"
            : err.message;
        finish(new Error(friendly));
      });

      ws.on("close", (code, reason) => {
        const text = CLOSE_REASONS[code] ?? (reason.toString() || `connection closed (${code})`);
        finish(new Error(text));
        if (this.#ws !== ws) return;
        const wasIdentified = this.#identified;
        this.#identified = false;
        this.#ws = null;
        for (const [id, pending] of this.#pending) {
          clearTimeout(pending.timer);
          pending.reject(new Error("OBS disconnected"));
          this.#pending.delete(id);
        }
        if (wasIdentified) this.emit("close", text);
      });
    });
  }

  call<T = Record<string, unknown>>(requestType: string, requestData?: Record<string, unknown>, timeoutMs = 5000): Promise<T> {
    const ws = this.#ws;
    if (!ws || !this.#identified) return Promise.reject(new Error("OBS is not connected"));
    const requestId = String(this.#nextId++);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error(`OBS did not answer ${requestType} in time`));
      }, timeoutMs);
      this.#pending.set(requestId, { type: requestType, resolve: resolve as (d: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ op: OP_REQUEST, d: { requestType, requestId, requestData } }));
    });
  }

  close(): void {
    const ws = this.#ws;
    this.#ws = null;
    this.#identified = false;
    ws?.terminate();
  }
}
