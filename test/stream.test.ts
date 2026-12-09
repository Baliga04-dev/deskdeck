// Stream page: health assessment, fader mapping, the new OBS built-ins and widgets in deck.jsonc,
// and the OBS provider's moments / volume against a fake OBS.

import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { WebSocketServer } from "ws";
import { resolveBuiltin } from "../agent/builtins.ts";
import { validateDeck } from "../agent/config.ts";
import { setQuiet } from "../agent/log.ts";
import { ISSUES, assessHealth, dbToFader, faderToDb, trimSamples, type HealthSample } from "../agent/obs/health.ts";
import { ObsProvider, STREAM_CONNECT_FAILED, streamDestinationProblem } from "../agent/providers/obs.ts";
import { StateStore } from "../agent/state.ts";
import { DEFAULT_MIXER, DEFAULT_MOMENTS } from "../shared/deck.ts";

setQuiet(true);

const sample = (at: number, over: Partial<HealthSample> = {}): HealthSample => ({
  at,
  netSkipped: 0,
  netTotal: 0,
  encSkipped: 0,
  encTotal: 0,
  renderSkipped: 0,
  renderTotal: 0,
  ...over,
});
const live = { reconnecting: false, kbps: 6000, liveForMs: 60_000 };

describe("stream health", () => {
  it("is good with no drops", () => {
    const s = [sample(0), sample(2000, { netTotal: 120, encTotal: 120, renderTotal: 120 })];
    assert.deepEqual(assessHealth(s, live), { health: "good", issue: null });
  });

  it("names the worst problem, network first", () => {
    const s = [sample(0), sample(2000, { netSkipped: 10, netTotal: 100, encSkipped: 20, encTotal: 100 })];
    assert.deepEqual(assessHealth(s, live), { health: "bad", issue: ISSUES.network });
    const enc = [sample(0), sample(2000, { netTotal: 100, encSkipped: 2, encTotal: 100 })];
    assert.deepEqual(assessHealth(enc, live), { health: "warn", issue: ISSUES.encoder });
    const render = [sample(0), sample(2000, { netTotal: 100, renderSkipped: 9, renderTotal: 100 })];
    assert.deepEqual(assessHealth(render, live), { health: "bad", issue: ISSUES.render });
  });

  it("only counts the recent window, not drops from long ago", () => {
    const old = sample(0, { netSkipped: 0, netTotal: 0 });
    const spike = sample(2000, { netSkipped: 50, netTotal: 100 });
    const calm = sample(20_000, { netSkipped: 50, netTotal: 1100 });
    const now = sample(22_000, { netSkipped: 50, netTotal: 1220 });
    const window = trimSamples([old, spike, calm, now], 22_000);
    assert.deepEqual(window, [spike, calm, now]);
    assert.equal(assessHealth(window, live).health, "good", "the spike is older than the window");
  });

  it("flags reconnecting and an empty upload", () => {
    assert.equal(assessHealth([], { ...live, reconnecting: true }).issue, ISSUES.reconnecting);
    assert.equal(assessHealth([], { ...live, kbps: 20 }).issue, ISSUES.noData);
    assert.equal(assessHealth([], { ...live, kbps: 20, liveForMs: 3000 }).health, "good", "not in the first seconds");
  });
});

describe("mixer faders", () => {
  it("maps 0–100 onto -60…0 dB, with 0 meaning silent", () => {
    assert.equal(faderToDb(100), 0);
    assert.equal(faderToDb(50), -30);
    assert.equal(faderToDb(0), -100);
    assert.equal(dbToFader(0), 100);
    assert.equal(dbToFader(-30), 50);
    assert.equal(dbToFader(-100), 0);
    assert.equal(dbToFader(6), 100);
    assert.equal(dbToFader("x"), null);
    for (const p of [1, 25, 73, 99]) assert.equal(dbToFader(faderToDb(p)), p);
  });
});

describe("OBS stream built-ins", () => {
  it("validates volume and moments", () => {
    assert.deepEqual(resolveBuiltin("obs.setVolume", { input: "Mic/Aux", value: 40.4 }), {
      type: "obs",
      command: "setVolume",
      input: "Mic/Aux",
      value: 40,
    });
    assert.throws(() => resolveBuiltin("obs.setVolume", { input: "Mic/Aux", value: 101 }), /between 0 and 100/);
    assert.deepEqual(resolveBuiltin("obs.moment", { scene: "BRB", input: "Mic/Aux", mute: true }), {
      type: "obs",
      command: "moment",
      scene: "BRB",
      input: "Mic/Aux",
      mute: true,
    });
    assert.deepEqual(resolveBuiltin("obs.moment", { scene: "BRB" }), { type: "obs", command: "moment", scene: "BRB" });
    assert.throws(() => resolveBuiltin("obs.moment", { scene: "BRB", input: "Mic/Aux" }), /"mute" true\/false/);
    assert.throws(() => resolveBuiltin("obs.moment", {}), /"scene"/);
  });
});

function deckWith(extra: Record<string, unknown>, widgets: unknown[] = []) {
  return validateDeck({ ...extra, pages: [{ id: "p", title: "P", columns: 6, rows: 3, widgets }] }, "win32");
}

describe("deck.jsonc: chat and stream widgets", () => {
  it("reads chat channels and fills in the stream widget defaults", () => {
    const { deck, errors } = deckWith({ chat: { twitch: "#MyName", youtube: "@my.name", highlight: ["nick"] } }, [
      { type: "stream-chat", x: 1, y: 1, w: 3, h: 3 },
      { type: "obs-live", x: 4, y: 1, w: 3 },
      { type: "obs-moments", x: 4, y: 2, w: 3 },
      { type: "obs-mixer", x: 4, y: 3, w: 3 },
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(deck?.chat, { twitch: "myname", youtube: "@my.name", highlight: ["nick"] });
    const widgets = deck!.pages[0]!.widgets as { moments?: unknown; inputs?: unknown }[];
    assert.deepEqual(widgets[2]!.moments, DEFAULT_MOMENTS);
    assert.deepEqual(widgets[3]!.inputs, DEFAULT_MIXER);
  });

  it("defaults chat to off", () => {
    assert.deepEqual(deckWith({}).deck?.chat, { twitch: "", youtube: "", highlight: [] });
  });

  it("explains bad chat settings and bad stream widgets", () => {
    const { errors } = deckWith({ chat: { twitch: "no spaces allowed", youtube: "myname", highlight: "me" } }, [
      { type: "obs-moments", x: 1, y: 1, moments: [{ label: "BRB", scene: "BRB", mic: "loud" }] },
      { type: "obs-mixer", x: 2, y: 1, inputs: [] },
      { type: "button", x: 3, y: 1, action: "obs.setVolume", args: { input: "Mic/Aux", value: 500 } },
    ]);
    const text = errors.join("\n");
    assert.match(text, /chat\.twitch: must be your Twitch channel name/);
    assert.match(text, /chat\.youtube: must be your YouTube handle/);
    assert.match(text, /chat\.highlight: must be a list/);
    assert.match(text, /moments\[0\]\.mic: must be one of: mute, unmute, keep/);
    assert.match(text, /inputs: must be a list of 1 to 4/);
    assert.match(text, /"value" must be between 0 and 100/);
  });

  it("accepts configured moment and volume actions", () => {
    const { errors, deck } = deckWith({
      actions: {
        brb: { type: "obs", command: "moment", scene: "BRB", input: "Mic/Aux", mute: true },
        quiet: { type: "obs", command: "setVolume", input: "Music", value: 20 },
      },
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(deck?.actions.brb, { type: "obs", command: "moment", scene: "BRB", input: "Mic/Aux", mute: true });
  });
});

describe("stream destination", () => {
  it("says when OBS has nowhere to stream to", () => {
    assert.match(streamDestinationProblem("rtmp_common", {}) ?? "", /nowhere to stream.*Restream\.io/);
    assert.match(streamDestinationProblem("rtmp_custom", { server: " " }) ?? "", /nowhere to stream/);
    assert.match(streamDestinationProblem("rtmp_common", { service: "Restream.io", key: "" }) ?? "", /no stream key for Restream\.io/);
  });

  it("accepts a service with a key, a custom server, and a connected YouTube account", () => {
    assert.equal(streamDestinationProblem("rtmp_common", { service: "Restream.io", server: "auto", key: "re_123" }), null);
    assert.equal(streamDestinationProblem("rtmp_custom", { server: "rtmp://live.restream.io/live", key: "" }), null);
    assert.equal(streamDestinationProblem("rtmp_common", { service: "YouTube - RTMPS", key: "" }), null);
  });
});

describe("ObsProvider moments and volume against a fake OBS", () => {
  let wss: WebSocketServer;
  let url = "";
  const requests: { type: string; data?: Record<string, unknown> }[] = [];
  let service: { streamServiceType: string; streamServiceSettings: Record<string, unknown> } = {
    streamServiceType: "rtmp_common",
    streamServiceSettings: {},
  };
  let obsSocket: import("ws").WebSocket | null = null;
  const streamEvent = (outputActive: boolean, outputState: string) =>
    obsSocket?.send(JSON.stringify({ op: 5, d: { eventType: "StreamStateChanged", eventIntent: 64, eventData: { outputActive, outputState } } }));

  before(async () => {
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(wss, "listening");
    url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
    const responses: Record<string, (data: Record<string, unknown>) => unknown> = {
      GetSceneList: () => ({
        currentProgramSceneName: "Live",
        scenes: [
          { sceneName: "Live", sceneIndex: 1 },
          { sceneName: "BRB", sceneIndex: 0 },
        ],
      }),
      GetInputList: () => ({ inputs: [{ inputName: "Mic/Aux" }, { inputName: "Webcam" }] }),
      GetInputMute: (d) => (d.inputName === "Mic/Aux" ? { inputMuted: false } : null),
      GetInputVolume: () => ({ inputVolumeDb: -12, inputVolumeMul: 0.25 }),
      GetStreamStatus: () => ({ outputActive: false }),
      GetRecordStatus: () => ({ outputActive: false, outputPaused: false }),
      GetStreamServiceSettings: () => service,
    };
    wss.on("connection", (ws) => {
      obsSocket = ws;
      ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1 } }));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.op === 1) ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        if (msg.op !== 6) return;
        const { requestType, requestId, requestData } = msg.d;
        requests.push({ type: requestType, data: requestData });
        const answer = responses[requestType]?.(requestData ?? {});
        const ok = answer !== null;
        ws.send(
          JSON.stringify({
            op: 7,
            d: { requestType, requestId, requestStatus: ok ? { result: true, code: 100 } : { result: false, code: 606 }, responseData: answer ?? undefined },
          }),
        );
      });
    });
  });

  after(() => wss.close());

  it("loads volumes, mutes before a BRB switch, unmutes after going back live, and sets faders", async () => {
    const store = new StateStore();
    const obs = new ObsProvider(store, () => ({ url, password: "" }));
    obs.start();
    for (let i = 0; i < 50 && !store.get("obs")?.inputs.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(store.get("obs")?.inputs, [{ name: "Mic/Aux", muted: false, volume: 80 }], "inputs without audio are left out");

    requests.length = 0;
    await obs.run("moment", { scene: "BRB", input: "Mic/Aux", mute: true });
    await obs.run("moment", { scene: "Live", input: "Mic/Aux", mute: false });
    await obs.run("moment", { scene: "Live" });
    await obs.run("setVolume", { input: "Mic/Aux", value: 50 });
    assert.deepEqual(
      requests.filter((r) => r.type !== "GetSceneList").map((r) => `${r.type} ${JSON.stringify(r.data)}`),
      [
        'SetInputMute {"inputName":"Mic/Aux","inputMuted":true}',
        'SetCurrentProgramScene {"sceneName":"BRB"}',
        'SetCurrentProgramScene {"sceneName":"Live"}',
        'SetInputMute {"inputName":"Mic/Aux","inputMuted":false}',
        'SetCurrentProgramScene {"sceneName":"Live"}',
        'SetInputVolume {"inputName":"Mic/Aux","inputVolumeDb":-30}',
      ],
    );
    await assert.rejects(obs.run("moment", { scene: "Ending" }), /No scene named "Ending" in OBS/);
    await assert.rejects(obs.run("moment", { scene: "BRB", input: "Headset", mute: true }), /No audio source named "Headset"/);
    obs.stop();
  });

  it("won't go live with nowhere to stream to, and says when OBS gives up connecting", async () => {
    const store = new StateStore();
    const obs = new ObsProvider(store, () => ({ url, password: "" }));
    obs.start();
    for (let i = 0; i < 50 && !store.get("obs")?.connected; i++) await new Promise((r) => setTimeout(r, 20));

    requests.length = 0;
    await assert.rejects(obs.run("toggleStream", {}), /nowhere to stream to/);
    assert.ok(!requests.some((r) => r.type === "ToggleStream"), "OBS is not asked to start");
    assert.match(store.get("obs")?.streamError ?? "", /nowhere to stream to/);

    service = { streamServiceType: "rtmp_common", streamServiceSettings: { service: "Restream.io", server: "auto", key: "re_1" } };
    await obs.run("toggleStream", {});
    assert.ok(requests.some((r) => r.type === "ToggleStream"));
    assert.equal(store.get("obs")?.streamError, null, "a new try clears the old reason");

    const settle = () => new Promise((r) => setTimeout(r, 50));
    streamEvent(false, "OBS_WEBSOCKET_OUTPUT_STARTING");
    await settle();
    streamEvent(false, "OBS_WEBSOCKET_OUTPUT_STOPPED");
    await settle();
    assert.equal(store.get("obs")?.streamError, STREAM_CONNECT_FAILED);

    await obs.run("toggleStream", {});
    streamEvent(false, "OBS_WEBSOCKET_OUTPUT_STARTING");
    streamEvent(true, "OBS_WEBSOCKET_OUTPUT_STARTED");
    await settle();
    assert.equal(store.get("obs")?.streaming, true);
    assert.equal(store.get("obs")?.streamError, null);
    obs.stop();
  });
});
