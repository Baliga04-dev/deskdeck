// End-to-end over real sockets: HTTP + WebSocket hub, and the OBS client against a fake OBS.

import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { connect as connectTo, type AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { ROOT } from "../agent/config.ts";
import { Hub } from "../agent/hub.ts";
import { setQuiet } from "../agent/log.ts";
import { authResponse, ObsClient } from "../agent/obs/client.ts";
import { createServer } from "../agent/server.ts";
import { OverlayFeed } from "../agent/show/overlay.ts";
import { StateStore } from "../agent/state.ts";
import { CLOSE_PROTOCOL, PROTOCOL_VERSION, type ServerMessage } from "../shared/protocol.ts";

setQuiet(true);

const TOKEN = "t".repeat(43);

/** Collects every message from a socket so tests can wait for the next one of a given type. */
function inbox(ws: WebSocket) {
  const queue: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (data) => {
    queue.push(JSON.parse(data.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  return async function next<T extends ServerMessage["type"]>(type: T, timeoutMs = 2000): Promise<Extract<ServerMessage, { type: T }>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = queue.findIndex((m) => m.type === type);
      if (i >= 0) return queue.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      if (Date.now() > deadline) throw new Error(`no "${type}" message`);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  };
}

describe("agent server + hub", () => {
  const store = new StateStore();
  const ran: string[] = [];
  let clients = 0;
  let port = 0;
  let hub: Hub;
  let server: ReturnType<typeof createServer>;
  const cs2Bodies: unknown[] = [];
  const agentBodies: unknown[] = [];
  const pictures = join(mkdtempSync(join(tmpdir(), "deskdeck-brb-")), "brb");
  mkdirSync(pictures);
  writeFileSync(join(pictures, "cat.jpg"), "not really a jpeg");
  const overlay = new OverlayFeed(() => ({ view: "brb", name: "pD0t4" }) as never, pictures);

  before(async () => {
    hub = new Hub({
      store,
      token: () => TOKEN,
      layout: () => ({ pages: [], panel: { pixelShift: false, dimAfterMinutes: 0, restAfterMinutes: 0, clock24h: false } }),
      agent: { version: "test", hostname: "test", platform: "test", demo: false },
      build: () => "build-1",
      runAction: async (name, args) => {
        if (name === "boom") throw new Error("it broke");
        ran.push(`${name} ${JSON.stringify(args)}`);
      },
      onClientsChanged: (n) => (clients = n),
    });
    server = createServer({
      staticDir: join(ROOT, "panel", "static"),
      hub,
      port: () => port,
      pairPage: async () => "<html>pair</html>",
      health: () => ({ ok: true }),
      resetPairing: () => {},
      overlay,
      cs2: (body) => {
        cs2Bodies.push(body);
        return (body as { auth?: { token?: string } } | null)?.auth?.token === "good";
      },
      agents: (body) => {
        agentBodies.push(body);
        return (body as { token?: string } | null)?.token === "good";
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });

  after(() => {
    overlay.close();
    hub.close();
    server.close();
  });

  /** A raw request, so the Host header can be anything (fetch() won't set it). */
  const raw = (path: string, init: { host?: string; method?: string; body?: string } = {}) =>
    new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { Host: init.host ?? `127.0.0.1:${port}`, "Content-Type": "application/json" } },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            body += chunk;
            // An event stream never ends: the first message is enough.
            if (res.headers["content-type"] === "text/event-stream" && body.includes("\n\n")) {
              resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body });
              req.destroy();
            }
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body }));
        },
      );
      req.on("error", (err) => (err.message.includes("socket hang up") ? undefined : reject(err)));
      req.end(init.body);
    });

  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const next = inbox(ws);
    await once(ws, "open");
    return { ws, next };
  };

  it("serves the panel with a CSP and refuses path tricks", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    for (const bad of ["/..%2fpackage.json", "/../config/secrets.json", "/.hidden", "/nope.js"]) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${bad}`)).status, 404, bad);
    }
  });

  it("only shows /pair to localhost names (DNS-rebinding guard)", async () => {
    assert.equal((await fetch(`http://127.0.0.1:${port}/pair`)).status, 200);
    // fetch() refuses to set Host, so use a raw request like a rebinding attacker's browser would send.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/pair", headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 403);
  });

  it("takes CS2's messages only from this PC, and only with the token", async () => {
    assert.equal((await raw("/cs2", { method: "POST", body: JSON.stringify({ auth: { token: "good" } }) })).status, 200);
    assert.equal((await raw("/cs2", { method: "POST", body: JSON.stringify({ auth: { token: "bad" } }) })).status, 403);
    assert.equal((await raw("/cs2", { method: "POST", body: "not json" })).status, 403);
    const before = cs2Bodies.length;
    assert.equal((await raw("/cs2", { method: "POST", host: `evil.example:${port}`, body: JSON.stringify({ auth: { token: "good" } }) })).status, 403);
    assert.equal(cs2Bodies.length, before, "a rebinding page never reaches the handler");
    assert.equal((await raw("/cs2", { method: "POST", body: JSON.stringify({ pad: "x".repeat(300 * 1024) }) })).status, 403);
    assert.equal(cs2Bodies.at(-1), null, "an oversized body is dropped unread");
  });

  it("takes a coding agent's reports from this PC only", async () => {
    const good = JSON.stringify({ token: "good", event: "done" });
    assert.equal((await raw("/agents", { method: "POST", body: good })).status, 200);
    assert.equal((await raw("/agents", { method: "POST", body: JSON.stringify({ token: "bad" }) })).status, 403);
    const before = agentBodies.length;
    assert.equal((await raw("/agents", { method: "POST", host: `evil.example:${port}`, body: good })).status, 403);
    assert.equal(agentBodies.length, before, "a rebinding page never reaches the handler");
  });

  it("feeds the stream screens to this PC only", async () => {
    const events = await raw("/overlay/events");
    assert.equal(events.status, 200);
    assert.equal(events.type, "text/event-stream");
    assert.match(events.body, /^retry: 2000\ndata: \{"view":"brb","name":"pD0t4"\}\n\n/);
    assert.equal((await raw("/overlay/events", { host: `evil.example:${port}` })).status, 403);

    const picture = await raw("/overlay/pictures/cat.jpg");
    assert.equal(picture.status, 200);
    assert.equal(picture.type, "image/jpeg");
    assert.equal((await raw("/overlay/pictures/..%2Fcat.jpg")).status, 404);
    assert.equal((await raw("/overlay/pictures/cat.jpg", { host: `evil.example:${port}` })).status, 403);

    const page = await fetch(`http://127.0.0.1:${port}/overlay.html`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
  });

  it("rejects a wrong token and closes", async () => {
    const { ws, next } = await connect();
    ws.send(JSON.stringify({ type: "hello", token: "wrong", protocol: PROTOCOL_VERSION }));
    const err = await next("error");
    assert.equal(err.code, "auth_failed");
    const [code] = (await once(ws, "close")) as [number];
    assert.equal(code, 4401);
    assert.equal(clients, 0);
  });

  it("tells an out-of-date panel to reload instead of forgetting its pairing", async () => {
    const { ws, next } = await connect();
    ws.send(JSON.stringify({ type: "hello", token: TOKEN, protocol: PROTOCOL_VERSION - 1 }));
    const err = await next("error");
    assert.equal(err.code, "protocol");
    const [code, reason] = (await once(ws, "close")) as [number, Buffer];
    assert.equal(code, CLOSE_PROTOCOL);
    assert.notEqual(reason.toString(), "auth failed");
    assert.equal(clients, 0);
  });

  it("sends the panel build in the welcome and pushes new builds", async () => {
    const { ws, next } = await connect();
    ws.send(JSON.stringify({ type: "hello", token: TOKEN, protocol: PROTOCOL_VERSION }));
    const welcome = await next("welcome");
    assert.equal(welcome.agent.build, "build-1");
    hub.pushBuild("build-2");
    const pushed = await next("build");
    assert.equal(pushed.build, "build-2");
    ws.close();
    await once(ws, "close");
  });

  it("rejects actions before hello", async () => {
    const { ws } = await connect();
    ws.send(JSON.stringify({ type: "action", id: 1, action: "x" }));
    const [code] = (await once(ws, "close")) as [number];
    assert.equal(code, 4401);
    assert.deepEqual(ran, []);
  });

  it("welcomes a paired phone, streams state and runs actions", async () => {
    store.set("net", { rx: 1, tx: 2 });
    const { ws, next } = await connect();
    ws.send(JSON.stringify({ type: "hello", token: TOKEN, protocol: PROTOCOL_VERSION, client: "test phone" }));
    const welcome = await next("welcome");
    assert.deepEqual(welcome.state.net, { rx: 1, tx: 2 });
    assert.equal(clients, 1);

    store.set("battery", { percent: 50, charging: true });
    const state = await next("state");
    assert.equal(state.topic, "battery");

    ws.send(JSON.stringify({ type: "action", id: 7, action: "obs.setScene", args: { scene: "BRB" } }));
    assert.deepEqual(await next("result"), { type: "result", id: 7, ok: true });
    assert.deepEqual(ran, ['obs.setScene {"scene":"BRB"}']);

    ws.send(JSON.stringify({ type: "action", id: 8, action: "boom" }));
    assert.deepEqual(await next("result"), { type: "result", id: 8, ok: false, error: "it broke" });

    ws.send(JSON.stringify({ type: "action", id: 9, action: "x", args: { nested: { a: 1 } } }));
    assert.equal((await next("error")).code, "bad_message");

    ws.send(JSON.stringify({ type: "ping" }));
    await next("pong");

    ws.close();
    await once(ws, "close");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(clients, 0);
  });
});

describe("what anybody on the network can send", () => {
  const upgrade = (path: string) =>
    `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;

  it("doesn't take the agent down: no odd address, and no hanging up while it is refused", async (t) => {
    const hub = new Hub({ store: new StateStore(), token: () => TOKEN, layout: () => ({}) as never, agent: {} as never, runAction: async () => {} });
    const server = createServer({ staticDir: ROOT, hub, port: () => 0, pairPage: async () => "", health: () => ({}), resetPairing: () => {} });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    // Anything nobody catches would end the agent.
    const crashes: unknown[] = [];
    const crashed = (err: unknown) => void crashes.push(err);
    process.on("uncaughtException", crashed);
    t.after(() => {
      process.off("uncaughtException", crashed);
      hub.close();
      server.close();
    });
    /** Sends this, hears the first line of the answer (or that there is none), and pulls the plug. */
    const knock = (text: string) =>
      new Promise<string>((resolve) => {
        const socket = connectTo(port, "127.0.0.1", () => socket.write(text));
        socket.on("error", () => {});
        socket.once("data", (d) => {
          socket.resetAndDestroy();
          resolve(d.toString().split("\r\n")[0]!);
        });
        socket.once("close", () => resolve("closed"));
        setTimeout(() => (socket.destroy(), resolve("no answer")), 1000).unref();
      });

    assert.equal(await knock(upgrade("//")), "closed");
    assert.equal(await knock("GET // HTTP/1.1\r\nHost: x\r\n\r\n"), "HTTP/1.1 404 Not Found");
    for (let i = 0; i < 10; i++) hub.authorize({ socket: { remoteAddress: "127.0.0.1" }, headers: { authorization: "Bearer guess" } } as never);
    for (let i = 0; i < 5; i++) assert.equal(await knock(upgrade("/ws")), "HTTP/1.1 429 Too Many Requests");
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(crashes, []);
  });
});

describe("ObsClient against a fake OBS", () => {
  const PASSWORD = "hunter2";
  let wss: WebSocketServer;
  let url = "";
  const received: { requestType: string; requestData?: unknown }[] = [];

  before(async () => {
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(wss, "listening");
    url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
    wss.on("connection", (ws, req) => {
      assert.equal(req.headers["sec-websocket-protocol"], "obswebsocket.json");
      ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1, authentication: { challenge: "ch", salt: "sa" } } }));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.op === 1) {
          if (msg.d.authentication !== authResponse(PASSWORD, "sa", "ch")) return ws.close(4009, "auth failed");
          ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
          ws.send(JSON.stringify({ op: 5, d: { eventType: "CurrentProgramSceneChanged", eventIntent: 4, eventData: { sceneName: "BRB" } } }));
        }
        if (msg.op === 6) {
          received.push({ requestType: msg.d.requestType, requestData: msg.d.requestData });
          const ok = msg.d.requestType !== "StopStream";
          ws.send(
            JSON.stringify({
              op: 7,
              d: {
                requestType: msg.d.requestType,
                requestId: msg.d.requestId,
                requestStatus: ok ? { result: true, code: 100 } : { result: false, code: 501, comment: "not live" },
                responseData: ok ? { currentProgramSceneName: "Gameplay" } : undefined,
              },
            }),
          );
        }
      });
    });
  });

  after(() => wss.close());

  it("authenticates, receives events and makes requests", async () => {
    const client = new ObsClient();
    const events: string[] = [];
    client.on("event", (type, data) => events.push(`${type}:${String(data.sceneName)}`));
    await client.connect(url, PASSWORD, 1);
    assert.equal(client.connected, true);
    const scenes = await client.call<{ currentProgramSceneName: string }>("GetSceneList");
    assert.equal(scenes.currentProgramSceneName, "Gameplay");
    await assert.rejects(client.call("StopStream"), /StopStream failed \(501: not live\)/);
    assert.deepEqual(events, ["CurrentProgramSceneChanged:BRB"]);
    assert.deepEqual(received.map((r) => r.requestType), ["GetSceneList", "StopStream"]);
    client.close();
  });

  it("gives a helpful message for a wrong password or a missing one", async () => {
    await assert.rejects(new ObsClient().connect(url, "wrong", 1), /rejected the password/);
    await assert.rejects(new ObsClient().connect(url, "", 1), /asks for a password/);
  });

  it("says OBS is not running when nothing listens", async () => {
    await assert.rejects(new ObsClient().connect("ws://127.0.0.1:1", "", 1, 2000), /OBS is not running/);
  });
});
