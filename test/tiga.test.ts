// Tiga integration: the HTTP client against a fake Tiga server, and the provider against a fake backend.

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { setQuiet } from "../agent/log.ts";
import { MAX_MESSAGES, TigaProvider } from "../agent/providers/tiga.ts";
import { StateStore } from "../agent/state.ts";
import { NOT_PAIRED, PairedTiga, PHONE_OFF, START_TIGA, TigaClient, type TigaBackend, type TigaReply } from "../agent/tiga/client.ts";

setQuiet(true);

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Just enough of Tiga's phone API, with the same status codes and shapes. */
function fakeTiga() {
  const seen: { method: string; path: string; token: string; origin: string | undefined; body: unknown }[] = [];
  const t = { code: "pair-1", phoneOn: true, local: true, paused: false };
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server: Server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = req.url ?? "";
    const token = String(req.headers["x-tiga-phone"] ?? "");
    seen.push({ method: req.method ?? "", path, token, origin: req.headers.origin, body: raw ? JSON.parse(raw) : null });
    if (path === "/api/settings/phone") {
      if (!t.local) return reply(res, 403, { detail: "Only the phone remote is reachable from other devices" });
      return reply(res, 200, t.phoneOn ? { ok: true, enabled: true, token: t.code } : { ok: true, enabled: false, how: "..." });
    }
    if (!t.phoneOn) return reply(res, 404, { detail: "The phone remote is off" });
    if (token !== t.code) return reply(res, 401, { detail: "This phone isn't paired" });
    if (path === "/api/phone/state") return reply(res, 200, { ok: true, paused: t.paused, reminders: [{ id: 3, text: "Call Ravi" }] });
    if (path === "/api/phone/command") {
      return reply(res, 200, {
        ok: true,
        reply: "Drafted it.",
        mode: "builtin",
        actions: [{ tool: "send_email", ok: true, status: "needs_confirmation", pending_id: "p9", summary: "Send to Priya", error: "" }],
      });
    }
    if (path === "/api/phone/actions/p9/confirm") return reply(res, 200, { ok: true });
    if (path === "/api/phone/actions/gone/confirm") return reply(res, 200, { ok: false, error: "No such pending action" });
    if (path === "/api/phone/reminders/3/done") return reply(res, 200, { ok: true });
    reply(res, 404, { detail: "Not Found" });
  });
  return { server, seen, t };
}

describe("TigaClient + PairedTiga against a fake Tiga", () => {
  const fake = fakeTiga();
  let url = "";
  let tiga: PairedTiga;
  let configured = "";

  before(async () => {
    fake.server.listen(0, "127.0.0.1");
    await once(fake.server, "listening");
    url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  });
  after(() => fake.server.close());
  beforeEach(() => {
    fake.seen.length = 0;
    Object.assign(fake.t, { code: "pair-1", phoneOn: true, local: true, paused: false });
    configured = "";
    tiga = new PairedTiga(new TigaClient({ url: () => url }), () => configured);
  });

  it("asks Tiga for the pairing code once, then sends it on every call", async () => {
    const state = await tiga.state();
    assert.deepEqual(state, { paused: false, reminders: [{ id: 3, text: "Call Ravi" }] });
    await tiga.state();
    assert.deepEqual(
      fake.seen.map((s) => `${s.path} ${s.token}`),
      ["/api/settings/phone ", "/api/phone/state pair-1", "/api/phone/state pair-1"],
    );
  });

  it("sends commands with history and returns Tiga's reply and actions", async () => {
    const reply = await tiga.command("check replies", [{ role: "user", content: "hi" }]);
    assert.equal(reply.reply, "Drafted it.");
    assert.equal(reply.actions[0]?.pending_id, "p9");
    const sent = fake.seen.find((s) => s.path === "/api/phone/command");
    assert.deepEqual(sent?.body, { text: "check replies", history: [{ role: "user", content: "hi" }] });
    // Tiga refuses writes with a foreign Origin header; a program on the same PC sends none.
    assert.equal(sent?.origin, undefined);
  });

  it("confirms, reports a confirm that failed, and closes reminders", async () => {
    assert.equal(await tiga.decide("p9", "confirm"), null);
    assert.equal(await tiga.decide("gone", "confirm"), "No such pending action");
    await tiga.reminderDone(3);
    assert.ok(fake.seen.some((s) => s.method === "POST" && s.path === "/api/phone/reminders/3/done"));
  });

  it("picks up a new pairing code after Tiga's 'New pairing code'", async () => {
    await tiga.state();
    fake.t.code = "pair-2";
    await tiga.state();
    assert.deepEqual(
      fake.seen.map((s) => `${s.path} ${s.token}`).slice(-3),
      ["/api/phone/state pair-1", "/api/settings/phone ", "/api/phone/state pair-2"],
    );
  });

  it("uses the code from secrets.json when there is one, and never asks Tiga for it", async () => {
    configured = "wrong";
    await assert.rejects(tiga.state(), (err: Error) => err.message === NOT_PAIRED);
    assert.ok(!fake.seen.some((s) => s.path === "/api/settings/phone"));
  });

  it("explains a Tiga with the phone remote off, or one that won't give its code", async () => {
    fake.t.phoneOn = false;
    await assert.rejects(tiga.state(), (err: Error) => err.message === PHONE_OFF);
    fake.t.phoneOn = true;
    fake.t.local = false;
    await assert.rejects(tiga.state(), (err: Error) => err.message === NOT_PAIRED);
  });

  it("explains a Tiga that isn't running", async () => {
    const closed = createServer();
    closed.listen(0, "127.0.0.1");
    await once(closed, "listening");
    const port = (closed.address() as AddressInfo).port;
    closed.close();
    await once(closed, "close");
    const nobody = new PairedTiga(new TigaClient({ url: () => `http://127.0.0.1:${port}` }), () => "");
    await assert.rejects(nobody.state(), (err: Error) => err.message === START_TIGA);
  });
});

/** A backend whose command answers when the test says so. */
function fakeBackend() {
  const calls: string[] = [];
  let answer: ((r: TigaReply) => void) | null = null;
  let fail: Error | null = null;
  const backend: TigaBackend = {
    state: async () => {
      if (fail) throw fail;
      return { paused: false, reminders: [{ id: 1, text: "Call Ravi" }] };
    },
    command: (text, history) => {
      calls.push(`command ${text} ${JSON.stringify(history)}`);
      return new Promise((resolve) => (answer = resolve));
    },
    decide: async (id, how) => (calls.push(`${how} ${id}`), id === "bad" ? "expired" : null),
    reminderDone: async (id) => void calls.push(`done ${id}`),
  };
  return {
    backend,
    calls,
    answer: (r: TigaReply) => answer?.(r),
    breakIt: (err: Error | null) => (fail = err),
  };
}

const PENDING: TigaReply = {
  reply: "Drafted a reply.",
  mode: "builtin",
  actions: [
    { tool: "send_email", ok: true, status: "needs_confirmation", pending_id: "p1", summary: "Send to Priya", error: "" },
    { tool: "send_email", ok: true, status: "needs_confirmation", pending_id: "bad", summary: "Send to Arjun", error: "" },
  ],
};

describe("TigaProvider", () => {
  it("returns at once, then shows Tiga's answer when it comes", async () => {
    const store = new StateStore();
    const f = fakeBackend();
    const tiga = new TigaProvider(store, f.backend, { now: () => 1000 });
    await tiga.refresh();
    assert.equal(store.get("tiga")?.connected, true);
    assert.deepEqual(store.get("tiga")?.reminders, [{ id: 1, text: "Call Ravi" }]);

    await tiga.run({ type: "tiga", command: "ask", text: "check replies" });
    let s = store.get("tiga")!;
    assert.equal(s.busy, true);
    assert.deepEqual(s.messages.map((m) => [m.from, m.text]), [["you", "check replies"]]);
    await assert.rejects(tiga.run({ type: "tiga", command: "ask", text: "again" }), /still answering/);

    f.answer(PENDING);
    await flush();
    s = store.get("tiga")!;
    assert.equal(s.busy, false);
    assert.equal(s.messages[1]?.text, "Drafted a reply.");
    assert.equal(s.messages[1]?.actions[0]?.pendingId, "p1");

    await tiga.run({ type: "tiga", command: "ask", text: "thanks" });
    assert.match(f.calls.at(-1)!, /"role":"user","content":"check replies".*"role":"assistant","content":"Drafted a reply."/);
  });

  it("confirms and cancels the actions Tiga is waiting on", async () => {
    const store = new StateStore();
    const f = fakeBackend();
    const tiga = new TigaProvider(store, f.backend);
    await tiga.refresh();
    await tiga.run({ type: "tiga", command: "ask", text: "check replies" });
    f.answer(PENDING);
    await flush();

    await tiga.run({ type: "tiga", command: "confirm", id: "p1" });
    await tiga.run({ type: "tiga", command: "confirm", id: "p1" }); // a double tap does nothing
    await assert.rejects(tiga.run({ type: "tiga", command: "confirm", id: "bad" }), /expired/);
    await assert.rejects(tiga.run({ type: "tiga", command: "cancel", id: "nope" }), /isn't on this panel/);
    const actions = store.get("tiga")!.messages[1]!.actions;
    assert.deepEqual(actions.map((a) => [a.pendingId, a.outcome]), [["p1", "confirmed"], ["bad", "failed"]]);
    assert.deepEqual(f.calls.filter((c) => !c.startsWith("command")), ["confirm p1", "confirm bad"]);
  });

  it("marks reminders done, pauses through Tiga's own words, and clears the panel", async () => {
    const store = new StateStore();
    const f = fakeBackend();
    const tiga = new TigaProvider(store, f.backend);
    await tiga.refresh();
    await tiga.run({ type: "tiga", command: "reminderDone", id: "1" });
    assert.deepEqual(store.get("tiga")?.reminders, []);
    await tiga.run({ type: "tiga", command: "pause" });
    assert.match(f.calls.at(-1)!, /^command Tiga stop /);
    f.answer({ reply: "Stopped.", mode: "builtin", actions: [] });
    await flush();
    await tiga.run({ type: "tiga", command: "clear" });
    assert.deepEqual(store.get("tiga")?.messages, []);
  });

  it("refuses to send when Tiga is down, and says why", async () => {
    const store = new StateStore();
    const f = fakeBackend();
    f.breakIt(new Error(START_TIGA));
    const tiga = new TigaProvider(store, f.backend);
    await assert.rejects(tiga.run({ type: "tiga", command: "ask", text: "hello" }), (err: Error) => err.message === START_TIGA);
    assert.equal(store.get("tiga")?.connected, false);
    assert.equal(store.get("tiga")?.error, START_TIGA);
    assert.deepEqual(store.get("tiga")?.messages, []);
  });

  it("shows a failed command as a failed answer and keeps only recent messages", async () => {
    const store = new StateStore();
    const backend: TigaBackend = {
      state: async () => ({ paused: false, reminders: [] }),
      command: async (text) => {
        if (text === "boom") throw new Error("Tiga took too long to answer");
        return { reply: "ok", mode: "builtin", actions: [] };
      },
      decide: async () => null,
      reminderDone: async () => {},
    };
    const tiga = new TigaProvider(store, backend);
    await tiga.refresh();
    await tiga.run({ type: "tiga", command: "ask", text: "boom" });
    await flush();
    const failed = store.get("tiga")!.messages[1]!;
    assert.equal(failed.failed, true);
    assert.equal(failed.text, "Tiga took too long to answer");
    for (let i = 0; i < MAX_MESSAGES; i++) {
      await tiga.run({ type: "tiga", command: "ask", text: `n${i}` });
      await flush();
    }
    assert.equal(store.get("tiga")!.messages.length, MAX_MESSAGES);
  });
});
