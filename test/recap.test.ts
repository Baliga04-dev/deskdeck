// The recap of a stream: what is noted while you are live, how it survives drops and restarts, its words, its timeline,
// and the picture a phone sends to be saved.

import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { WebSocketServer } from "ws";
import { Hub } from "../agent/hub.ts";
import { setQuiet } from "../agent/log.ts";
import { MAX_PICTURE_BYTES, isPng, savePicture } from "../agent/pictures.ts";
import { parsePicturesDir } from "../agent/platform/linux.ts";
import { DemoWorld, demoRecap } from "../agent/providers/demo.ts";
import { OFFLINE_OBS, ObsProvider } from "../agent/providers/obs.ts";
import {
  FINE_SLICES,
  LOST_MS,
  MAX_CLIPS,
  MAX_MATCHES,
  RESUME_MS,
  RecapProvider,
  SLICES,
  cleanFolder,
  countChat,
  isMatchOver,
  readSaved,
  sliceChat,
  type ChatCount,
} from "../agent/providers/recap.ts";
import type { ObsListener } from "../agent/providers/show.ts";
import { createServer } from "../agent/server.ts";
import { CS2_OFF } from "../agent/show/cs2.ts";
import { StateStore } from "../agent/state.ts";
import { chart, hours, type ChartOptions, type Shape } from "../panel/src/recap-chart.ts";
import type { ChatMessage, Cs2State, RecapState, ShowState } from "../shared/protocol.ts";
import { duration, headline, recapLine, recapText } from "../shared/recap.ts";

setQuiet(true);

const START = new Date(2026, 11, 23, 20, 5).getTime();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const timecode = (ms: number) => [3600, 60, 1].map((unit, i) => String(Math.floor(ms / SECOND / unit) % (i ? 60 : 1000)).padStart(2, "0")).join(":");

/** A PC with a pretend clock: OBS, CS2 and chat say things through the topics, as they really do. */
function pc(path: string | null = null, now = START) {
  const store = new StateStore();
  const did: string[] = [];
  let listener: ObsListener | null = null;
  let onAirSince: number | null = null;
  const obs = {
    connected: true,
    call: async (type: string) => (type === "GetRecordDirectory" ? { recordDirectory: "D:/Recordings" } : {}) as never,
    listen: (l: ObsListener) => void (listener = l),
  };
  const missing = new Set<string>();
  const recap = new RecapProvider({
    store,
    path,
    obs,
    platform: { openUrl: async (p) => void did.push(`open ${p}`), copyText: async (t) => void did.push(`copy ${t}`), picturesDir: async () => null },
    name: () => "pD0t4",
    now: () => now,
    folderExists: (p) => !missing.has(p),
  });
  const chat: ChatMessage[] = [];
  let game: Cs2State = { ...CS2_OFF, status: "menu" };
  let view: ShowState["view"] = "game";
  const show = () => store.set("show", { view, cs2: game } as ShowState);
  const world = {
    store,
    recap,
    obs,
    did,
    missing,
    now: () => now,
    state: () => store.get("recap") ?? null,
    /** Time goes by. OBS's numbers change every two seconds; here once a step is enough. */
    wait(ms: number) {
      now += ms;
      mock.timers.tick(ms);
      if (onAirSince !== null) world.air();
    },
    air(since = onAirSince ?? now) {
      onAirSince = since;
      store.set("obs", {
        ...OFFLINE_OBS,
        connected: true,
        streaming: true,
        stream: { timecode: timecode(now - since), kbps: 6000 + (now % 97), droppedPct: 0, reconnecting: false, health: "good", issue: null },
      });
    },
    end() {
      onAirSince = null;
      store.set("obs", { ...OFFLINE_OBS, connected: true });
    },
    lose() {
      onAirSince = null;
      store.set("obs", { ...OFFLINE_OBS, error: "gone" });
    },
    play(map: string, us: number, them: number, stats: [number, number, number] | null = [us, them, 0], extra: Partial<Cs2State> = {}) {
      game = { ...CS2_OFF, linked: true, status: "match", map, mode: "Premier", score: { us, them }, stats: stats && { kills: stats[0], deaths: stats[1], assists: stats[2] }, ...extra };
      show();
    },
    leave(status: "menu" | "off" = "menu") {
      game = { ...CS2_OFF, linked: true, status };
      show();
    },
    see(v: ShowState["view"]) {
      view = v;
      show();
    },
    clip: (p = "C:/Users/me/Videos/Clips/Replay 1.mkv") => listener!.event("ReplayBufferSaved", { savedReplayPath: p }),
    say(id: string, extra: Partial<ChatMessage> = {}) {
      chat.push({ id, platform: "twitch", kind: "message", author: "a", color: null, text: "hi", at: now, role: null, paid: null, first: false, mention: false, ...extra });
      store.set("chat", { sources: [{ platform: "twitch", channel: "x", status: "live", detail: null }], messages: chat.slice(-60) });
    },
    /** A whole match, played to its end. */
    match(map: string, us: number, them: number, stats: [number, number, number], minutes = 40) {
      world.play(map, 0, 0, [0, 0, 0]);
      world.wait((minutes / 2) * MINUTE);
      world.play(map, Math.floor(us / 2), Math.floor(them / 2), [1, 1, 0]);
      world.wait((minutes / 2) * MINUTE);
      world.play(map, us, them, stats);
      recap.matchOver();
    },
  };
  return world;
}

const file = () => join(mkdtempSync(join(tmpdir(), "deskdeck-recap-")), "recap.json");
const minutesIn = (r: RecapState, t: number) => Math.round((t - r.startedAt) / MINUTE);

describe("noting a stream", () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  after(() => mock.timers.reset());

  it("says nothing while you are live and sums it up at the end", () => {
    const t = pc();
    assert.equal(t.state(), null);
    const sent: unknown[] = [];
    t.store.onChange((topic, data) => topic === "recap" && sent.push(data));
    t.air();
    t.say("one");
    t.wait(9 * MINUTE);
    t.match("Mirage", 13, 9, [21, 14, 5]);
    t.wait(2 * MINUTE);
    t.leave();
    t.see("brb");
    t.wait(8 * MINUTE);
    t.see("game");
    t.clip();
    t.match("Inferno", 11, 13, [15, 17, 3], 50);
    t.leave();
    t.wait(5 * MINUTE);
    assert.deepEqual(sent, [], "the phone hears nothing during the stream");
    t.end();
    const r = t.state()!;
    assert.equal(r.startedAt, START);
    assert.equal(r.endedAt, t.now());
    assert.deepEqual(
      r.matches.map((m) => [m.map, m.score.us, m.score.them, minutesIn(r, m.from), minutesIn(r, m.to), m.finished]),
      [
        ["Mirage", 13, 9, 9, 49, true],
        ["Inferno", 11, 13, 59, 109, true],
      ],
      "a match ends when it is over, not when you leave the scoreboard",
    );
    assert.deepEqual(r.breaks.map((b) => [minutesIn(r, b.from), minutesIn(r, b.to)]), [[51, 59]]);
    assert.deepEqual(r.clips.map((c) => minutesIn(r, c)), [59]);
    assert.deepEqual(r.stats, { kills: 36, deaths: 31, assists: 8 });
    assert.equal(r.chat?.total, 1);
    assert.equal(r.name, "pD0t4");
    assert.equal(r.closed, false);
    assert.equal(sent.length, 1);
  });

  it("closes, comes back, and is gone the moment you go live again", async () => {
    const t = pc();
    await assert.rejects(t.recap.run({ type: "recap", command: "copy" }), /no stream to look back on/);
    t.air();
    t.wait(30 * MINUTE);
    t.end();
    await t.recap.run({ type: "recap", command: "close" });
    assert.equal(t.state()?.closed, true);
    await t.recap.run({ type: "recap", command: "open" });
    assert.equal(t.state()?.closed, false);
    await t.recap.run({ type: "recap", command: "copy" });
    assert.deepEqual(t.did, ["copy 30 min live."]);
    t.wait(60 * MINUTE);
    t.air();
    assert.equal(t.state(), null);
  });

  it("takes a short drop as one stream, and a longer one as two", () => {
    const t = pc();
    t.air();
    t.wait(20 * MINUTE);
    t.clip();
    t.end();
    assert.equal(t.state()?.clips.length, 1);
    t.wait(3 * MINUTE);
    t.air();
    assert.equal(t.state(), null);
    t.wait(20 * MINUTE);
    t.end();
    assert.equal(headline(t.state()!), "43 min live");
    assert.equal(t.state()!.clips.length, 1);
    t.wait(RESUME_MS + SECOND);
    t.air();
    t.wait(10 * MINUTE);
    t.end();
    assert.equal(headline(t.state()!), "10 min live");
  });

  it("makes nothing of a test, and doesn't count it to the stream after it", () => {
    const t = pc();
    t.air();
    t.wait(30 * MINUTE);
    t.end();
    const before = t.state();
    t.wait(20 * MINUTE);
    t.air();
    t.wait(90 * SECOND);
    t.end();
    assert.deepEqual(t.state(), before, "the last real one stays");
    t.wait(MINUTE);
    t.air();
    const real = t.now();
    t.wait(10 * MINUTE);
    t.end();
    assert.equal(t.state()!.startedAt, real);
  });

  it("waits a moment when OBS goes quiet: the stream may well go on", () => {
    const t = pc();
    t.air();
    t.wait(30 * MINUTE);
    t.play("Nuke", 4, 3);
    t.see("brb");
    t.wait(4 * MINUTE);
    t.lose();
    t.wait(LOST_MS / 2);
    assert.equal(t.state(), null, "nothing jumps up for a hiccup");
    t.air(START);
    t.see("brb");
    t.wait(MINUTE);
    t.see("game");
    t.wait(5 * MINUTE);
    t.end();
    assert.equal(t.state()!.matches.length, 1);
    assert.deepEqual(t.state()!.breaks.map((b) => Math.round((b.to - b.from) / MINUTE)), [5], "one break, not two");

    t.wait(20 * MINUTE);
    t.air();
    t.wait(30 * MINUTE);
    const last = t.now();
    t.lose();
    t.wait(LOST_MS);
    assert.equal(t.state()!.endedAt, last, "closing OBS ends it, at the time it was last seen");
  });
});

describe("noting matches", () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  after(() => mock.timers.reset());
  const short = (r: RecapState) => r.matches.map((m) => `${m.map} ${m.score.us}-${m.score.them}${m.finished ? "" : " open"}`);

  it("tells a new match on the same map from coming back into the old one", () => {
    const t = pc();
    t.air();
    t.play("Mirage", 0, 0, [0, 0, 0]);
    t.wait(10 * MINUTE);
    t.play("Mirage", 5, 3, [8, 6, 1]);
    t.leave();
    t.wait(3 * MINUTE);
    // Loading back in shows zeros for a moment, and a round was lost meanwhile.
    t.play("Mirage", 5, 4, [0, 0, 0]);
    t.wait(10 * MINUTE);
    t.play("Mirage", 13, 6, [20, 11, 2]);
    t.recap.matchOver();
    t.wait(MINUTE);
    // Straight into the next one, with the old numbers still there at first.
    t.play("Mirage", 0, 0, [20, 11, 2]);
    t.play("Mirage", 0, 0, [0, 0, 0]);
    t.wait(20 * MINUTE);
    t.play("Mirage", 2, 13, [6, 14, 4]);
    t.recap.matchOver();
    t.end();
    assert.deepEqual(short(t.state()!), ["Mirage 13-6", "Mirage 2-13"]);
    assert.equal(minutesIn(t.state()!, t.state()!.matches[0]!.from), 0);
    assert.deepEqual(t.state()!.stats, { kills: 26, deaths: 25, assists: 6 });
  });

  it("marks what you left early and what ran on, and drops what never got going", () => {
    const t = pc();
    t.air();
    t.play("Dust2", 0, 0, [30, 20, 0], { mode: "Deathmatch" });
    t.wait(10 * MINUTE);
    t.play("Anubis", 0, 0, [2, 1, 0]);
    t.wait(MINUTE);
    t.leave();
    t.play("Nuke", 3, 9, [5, 9, 0]);
    t.wait(12 * MINUTE);
    t.leave("off");
    t.wait(5 * MINUTE);
    t.play("Ancient", 0, 0, [0, 0, 0]);
    t.wait(15 * MINUTE);
    t.play("Ancient", 7, 4, [12, 8, 3]);
    t.wait(MINUTE);
    t.end();
    const r = t.state()!;
    assert.deepEqual(short(r), ["Nuke 3-9 open", "Ancient 7-4 open"]);
    assert.equal(r.matches[0]!.to, r.matches[0]!.from + 11.5 * MINUTE, "CS2 went quiet half a minute before anyone noticed");
    assert.equal(r.matches[1]!.to, r.endedAt);
    assert.deepEqual(r.stats, { kills: 17, deaths: 17, assists: 3 });
  });

  it("leaves out a match that was over before the stream", () => {
    const t = pc();
    t.play("Vertigo", 13, 2, [20, 5, 1]);
    t.air();
    t.recap.matchOver();
    t.play("Vertigo", 13, 2, [20, 5, 2]);
    t.recap.matchOver();
    t.wait(5 * MINUTE);
    t.play("Vertigo", 0, 0, [0, 0, 0]);
    t.wait(30 * MINUTE);
    t.play("Vertigo", 13, 11, [22, 20, 4]);
    t.recap.matchOver();
    t.end();
    assert.deepEqual(short(t.state()!), ["Vertigo 13-11"]);
  });

  it("stays small however long it goes on", () => {
    const t = pc(file());
    t.air();
    for (let i = 0; i < MAX_MATCHES + 5; i++) {
      t.play(i % 2 ? "Mirage" : "Nuke", 1, 0);
      t.wait(2 * MINUTE);
      t.see("brb");
      t.wait(MINUTE);
      t.see("game");
      for (let j = 0; j < 4; j++) t.clip();
    }
    t.end();
    const r = t.state()!;
    assert.equal(r.matches.length, MAX_MATCHES);
    assert.ok(r.breaks.length <= 64);
    assert.equal(r.clips.length, MAX_CLIPS);
    assert.ok(JSON.stringify(r).length < 16_000);
  });

  it("hears the end of a match from CS2's own message", () => {
    assert.equal(isMatchOver({ map: { name: "de_mirage", phase: "gameover" } }), true);
    for (const body of [null, 3, "x", {}, { map: null }, { map: { phase: "live" } }]) assert.equal(isMatchOver(body), false);
  });
});

describe("counting chat", () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  after(() => mock.timers.reset());

  it("keeps a fixed number of slices, which grow with the stream", () => {
    const chat: ChatCount = { total: 0, width: 2000, counts: [] };
    for (let i = 0; i < 6 * 60; i++) countChat(chat, i * MINUTE);
    assert.equal(chat.total, 360);
    assert.ok(chat.counts.length <= FINE_SLICES);
    assert.equal(chat.counts.reduce((a, b) => a + b, 0), 360);
    const slices = sliceChat(chat, 6 * 60 * MINUTE);
    assert.equal(slices.length, SLICES);
    assert.ok(Math.abs(slices.reduce((a, b) => a + b, 0) - 360) < 3);
    assert.ok(slices.every((v) => v > 5.5 && v < 8), `an even chat gives an even graph: ${slices.join(" ")}`);
  });

  it("puts a busy moment where it was", () => {
    const chat: ChatCount = { total: 0, width: 2000, counts: [] };
    countChat(chat, 0);
    for (let i = 0; i < 40; i++) countChat(chat, 60 * MINUTE + i * SECOND);
    countChat(chat, 119 * MINUTE);
    const slices = sliceChat(chat, 120 * MINUTE);
    assert.equal(slices.indexOf(Math.max(...slices)), SLICES / 2);
  });

  it("counts each message once, and only those of the stream", () => {
    const t = pc();
    t.say("yesterday", { at: START - 9 * MINUTE });
    t.air();
    for (let i = 0; i < 200; i++) {
      t.wait(10 * SECOND);
      t.say(`m${i}`);
    }
    t.say("sub", { kind: "event" });
    t.say("late", { at: t.now() - 20 * SECOND });
    t.say("ahead", { at: t.now() + 5 * SECOND });
    t.end();
    assert.equal(t.state()!.chat!.total, 202);
    assert.equal(t.state()!.chat!.counts.length, SLICES);
  });

  it("says null when no chat was read, which is not the same as a quiet one", () => {
    const t = pc();
    t.air();
    t.store.set("chat", { sources: [{ platform: "youtube", channel: "x", status: "waiting", detail: null }], messages: [] });
    t.wait(5 * MINUTE);
    t.end();
    assert.equal(t.state()!.chat, null);
    t.wait(10 * MINUTE);
    t.air();
    t.store.set("chat", { sources: [{ platform: "youtube", channel: "x", status: "live", detail: null }], messages: [] });
    t.wait(5 * MINUTE);
    t.end();
    assert.equal(t.state()!.chat!.total, 0);
  });
});

describe("a restart in the middle", () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  after(() => mock.timers.reset());

  it("goes on with the same stream, whatever was noted before", () => {
    const path = file();
    const a = pc(path);
    a.air();
    a.match("Mirage", 13, 9, [21, 14, 5]);
    a.leave();
    a.clip();
    a.play("Nuke", 3, 2, [4, 3, 0]);
    a.say("one");
    a.wait(MINUTE);
    a.recap.stop();

    // Ten minutes later, and OBS has been live all along.
    const b = pc(path, a.now() + 10 * MINUTE);
    b.recap.start();
    assert.equal(b.state(), null, "not over until OBS says so");
    b.air(START);
    b.say("one", { at: a.now() - MINUTE });
    b.say("two");
    b.play("Nuke", 7, 5, [9, 8, 1]);
    b.wait(5 * MINUTE);
    b.end();
    const r = b.state()!;
    assert.equal(r.startedAt, START);
    assert.deepEqual(r.matches.map((m) => m.map), ["Mirage", "Nuke"]);
    assert.deepEqual(r.stats, { kills: 30, deaths: 22, assists: 6 });
    assert.equal(r.clips.length, 1);
    assert.equal(r.chat!.total, 2, "the message from before isn't counted twice");

    const c = pc(path, b.now() + 600 * MINUTE);
    assert.deepEqual(c.state(), r, "and it is still there the next day");
  });

  it("ends a stream that stopped while DeskDeck was away", () => {
    const path = file();
    const a = pc(path);
    a.air();
    a.wait(30 * MINUTE);
    const seen = a.now();
    a.recap.stop();
    const b = pc(path, seen + 60 * MINUTE);
    b.recap.start();
    b.end();
    assert.equal(b.state()!.endedAt, seen);

    a.wait(MINUTE);
    a.recap.stop();
    const c = pc(path, a.now() + 60 * MINUTE);
    c.recap.start();
    c.wait(LOST_MS);
    assert.equal(c.state()!.endedAt, a.now(), "also when OBS isn't open at all");
  });

  it("starts at the right time when OBS was live before DeskDeck", () => {
    const t = pc(null, START + 25 * MINUTE);
    t.air(START);
    t.wait(5 * MINUTE);
    t.end();
    assert.equal(t.state()!.startedAt, START);
  });

  it("writes on events and otherwise once a minute, and never leaves half a file", () => {
    const path = file();
    const t = pc(path);
    t.air();
    const written = () => readFileSync(path, "utf8");
    const first = written();
    t.wait(10 * SECOND);
    t.say("x");
    assert.equal(written(), first);
    t.clip();
    assert.notEqual(written(), first);
    const second = written();
    t.wait(30 * SECOND);
    t.say("y");
    assert.equal(written(), second);
    t.wait(31 * SECOND);
    assert.notEqual(written(), second);
    assert.ok(!existsSync(`${path}.tmp`));
  });

  it("tries again when the file couldn't be written", () => {
    const folder = join(mkdtempSync(join(tmpdir(), "deskdeck-recap-")), "config");
    const t = pc(join(folder, "recap.json"));
    t.air();
    t.wait(5 * MINUTE);
    t.end();
    mkdirSync(folder);
    t.recap.stop();
    assert.equal(readSaved(readFileSync(join(folder, "recap.json"), "utf8")).last?.endedAt, t.now());
  });

  it("drops a damaged file quietly, and keeps the half that makes sense", () => {
    const good = demoRecap(START);
    for (const text of ["", "{", "null", "[]", "7", '{"notes":{"startedAt":"x"},"last":{}}', JSON.stringify({ last: { ...good, matches: "many" } }), JSON.stringify({ last: { ...good, clips: Array(5000).fill(START) } })]) {
      assert.deepEqual(readSaved(text), { notes: null, last: null, clipFolder: null }, text.slice(0, 40));
      const path = file();
      writeFileSync(path, text);
      const t = pc(path);
      t.recap.start();
      t.air();
      t.wait(5 * MINUTE);
      t.end();
      assert.equal(headline(t.state()!), "5 min live");
    }
    assert.deepEqual(readSaved(JSON.stringify({ notes: { startedAt: 5, seenAt: 1 }, last: good })).last, good);
  });
});

describe("clips", () => {
  it("opens the newest clip's folder, else the one OBS records to, and never a path from the phone", async () => {
    mock.timers.reset();
    const t = pc();
    await t.recap.run({ type: "recap", command: "clips" });
    t.air();
    t.clip("C:/Users/me/Videos/Clips/Replay 1.mkv");
    t.clip("notes.txt");
    await t.recap.run({ type: "recap", command: "clips" });
    assert.deepEqual(t.did, ["open D:\\Recordings", "open C:\\Users\\me\\Videos\\Clips"]);
    t.missing.add("C:\\Users\\me\\Videos\\Clips");
    await t.recap.run({ type: "recap", command: "clips" });
    assert.equal(t.did.at(-1), "open D:\\Recordings");
    t.missing.add("D:\\Recordings");
    await assert.rejects(t.recap.run({ type: "recap", command: "clips" }), /isn't there/);
    t.obs.connected = false;
    await assert.rejects(t.recap.run({ type: "recap", command: "clips" }), /Open OBS first/);
  });

  it("takes only full paths for a folder", () => {
    assert.equal(cleanFolder("C:/a/b.mkv", true), "C:\\a");
    assert.equal(cleanFolder("//nas/clips/x.mkv", true), "\\\\nas\\clips\\");
    assert.equal(cleanFolder("/home/me/Videos/x.mkv", true), "/home/me/Videos");
    for (const bad of [null, 4, "", "x.mkv", "https://evil.example/x", "shell:startup", "C:evil", "C:/a\u0000b", `C:/${"a".repeat(2000)}`]) assert.equal(cleanFolder(bad), null, String(bad).slice(0, 30));
  });
});

describe("a stream in words", () => {
  const base: RecapState = { ...demoRecap(START), name: "" };
  const m = (map: string, us: number, them: number, finished = true): RecapState["matches"][number] => ({ map, score: { us, them }, from: START - 1000, to: START, finished });
  const bare: RecapState = { ...base, matches: [], breaks: [], clips: [], stats: null, chat: null };

  it("writes the line for the phone and the text for a post", () => {
    assert.equal(headline(base), "2 h 41 min live");
    assert.equal(recapLine(base), "Won 2 of 3, 52 / 44 / 13, 5 clips, 318 chat messages");
    assert.equal(recapText(base), "2 h 41 min live. Won 2 of 3 on Mirage, Inferno and Ancient. 52 kills, 5 clips.");
  });

  it("gets one and none right, and leaves out what is missing", () => {
    const one = { ...bare, matches: [m("Nuke", 9, 13)], clips: [START], stats: { kills: 1, deaths: 9, assists: 0 }, chat: { total: 1, counts: [1] } };
    assert.equal(recapLine(one), "Lost the match, 1 / 9 / 0, 1 clip, 1 chat message");
    assert.equal(recapText(one), "2 h 41 min live. Lost 9 to 13 on Nuke. 1 kill, 1 clip.");
    assert.equal(recapLine(bare), "");
    assert.equal(recapText(bare), "2 h 41 min live.");
    assert.equal(recapText({ ...bare, chat: { total: 12_480, counts: [] } }), "2 h 41 min live. 12,480 chat messages.");
  });

  it("finds words for every way a night can go", () => {
    const says = (...matches: RecapState["matches"]) => recapText({ ...bare, matches }).replace("2 h 41 min live. ", "");
    assert.equal(says(m("Nuke", 13, 1), m("Mirage", 13, 11)), "Won both matches on Nuke and Mirage.");
    assert.equal(says(m("Nuke", 13, 1), m("Nuke", 13, 1), m("Nuke", 13, 1)), "Won all 3 matches on Nuke.");
    assert.equal(says(m("Nuke", 1, 13), m("Mirage", 2, 13)), "Lost both matches on Nuke and Mirage.");
    assert.equal(says(m("Nuke", 12, 12), m("Mirage", 2, 13)), "Played 2 matches on Nuke and Mirage.");
    assert.equal(says(m("Nuke", 15, 15)), "Drew 15 to 15 on Nuke.");
    assert.equal(says(m("Nuke", 3, 2, false)), "Played Nuke.");
    assert.equal(says(m("Nuke", 13, 2), m("Dust2", 3, 2, false)), "Won 13 to 2 on Nuke.");
    assert.equal(says(...["A", "B", "C", "D", "E"].map((map, i) => m(map, i ? 13 : 3, 6))), "Won 4 of 5 on 5 maps.");
    assert.equal(duration(60 * MINUTE), "1 h");
    assert.equal(duration(59.6 * MINUTE), "1 h");
    assert.equal(duration(2 * MINUTE), "2 min");
  });

  it("has a demo stream that adds up", async () => {
    assert.equal(base.chat!.counts.reduce((a, b) => a + b, 0), base.chat!.total);
    assert.equal(base.chat!.counts.length, SLICES);
    const store = new StateStore();
    const world = new DemoWorld(store);
    const recap = new RecapProvider({ store, platform: world, path: null, obs: world, pretend: demoRecap, name: () => "me" });
    assert.equal(store.get("recap"), null, "the demo doesn't start under a recap");
    await world.run("toggleStream", {});
    assert.equal(store.get("recap"), null);
    await world.run("saveReplay", {});
    await world.run("toggleStream", {});
    assert.equal(store.get("recap")?.matches.length, 3);
    assert.equal(store.get("recap")?.name, "me");
    recap.stop();
  });
});

describe("the timeline", () => {
  type Text = Extract<Shape, { kind: "text" }>;
  type Box = Extract<Shape, { kind: "box" }>;
  /** Every letter as wide as a wide one. */
  const measure: ChartOptions["measure"] = (text, _style, size) => text.length * size * 0.6;
  const clock: ChartOptions["clock"] = (at, whole) => {
    const d = new Date(at);
    const h = `${d.getHours() % 12 || 12}`;
    return `${whole ? h : `${h}:${String(d.getMinutes()).padStart(2, "0")}`} ${d.getHours() < 12 ? "AM" : "PM"}`;
  };
  const ACROSS = { width: 760, height: 210, measure, clock };
  const DOWN = { width: 356, height: 500, down: true, measure, clock };

  /** A stream with matches one after the other, each as long as the next, with a short wait between them. */
  function stream(minutes: number, matches: number, more: Partial<RecapState> = {}): RecapState {
    const each = (minutes * MINUTE) / Math.max(1, matches);
    return {
      startedAt: START,
      endedAt: START + minutes * MINUTE,
      matches: Array.from({ length: matches }, (_, i) => ({
        map: ["Mirage", "Inferno", "Ancient", "Overpass"][i % 4]!,
        score: { us: 13, them: i % 2 ? 15 : 9 },
        from: START + i * each + each * 0.05,
        to: START + (i + 1) * each - each * 0.05,
        finished: true,
      })),
      breaks: [],
      clips: [],
      stats: null,
      chat: { total: 300, counts: Array.from({ length: SLICES }, (_, i) => i % 9) },
      name: "",
      closed: false,
      ...more,
    };
  }

  const texts = (shapes: Shape[]) => shapes.filter((s): s is Text => s.kind === "text");
  const boxes = (shapes: Shape[], ...tones: string[]) => shapes.filter((s): s is Box => s.kind === "box" && tones.includes(s.tone));
  const words = (shapes: Shape[]) => texts(shapes).map((t) => t.text);

  /** Where the words are. */
  function room(t: Text) {
    const w = measure(t.text, t.style, t.size);
    const x = t.anchor === "start" ? t.x : t.anchor === "end" ? t.x - w : t.x - w / 2;
    return { text: t.text, x, right: x + w, top: t.y - t.size * 0.75, bottom: t.y };
  }

  function readable(shapes: Shape[], o: { width: number; height: number }, what: string) {
    const all = texts(shapes).map(room);
    for (const [i, a] of all.entries()) {
      assert.ok(a.x >= -0.01 && a.right <= o.width + 0.01 && a.top >= -0.01 && a.bottom <= o.height + 0.01, `${what}: "${a.text}" leaves the drawing`);
      for (const b of all.slice(i + 1)) {
        const apart = a.right <= b.x || b.right <= a.x || a.bottom <= b.top || b.bottom <= a.top;
        assert.ok(apart, `${what}: "${a.text}" is on "${b.text}"`);
      }
    }
    for (const s of shapes) {
      if (s.kind === "box") assert.ok(s.x >= -0.01 && s.y >= -0.01 && s.x + s.w <= o.width + 0.01 && s.y + s.h <= o.height + 0.01, `${what}: a ${s.tone} bar leaves the drawing`);
    }
  }

  it("keeps words apart and inside, however many matches there were", () => {
    for (const minutes of [3, 40, 161, 362, 900]) {
      for (const matches of [0, 1, 2, 3, 5, 9, 20, MAX_MATCHES]) {
        const r = stream(minutes, matches, { clips: [START, START + (minutes * MINUTE) / 2, START + minutes * MINUTE] });
        const what = `${matches} matches in ${minutes} minutes`;
        for (const width of [620, 760, 1390]) readable(chart(r, { ...ACROSS, width }), { ...ACROSS, width }, `${what}, ${width} wide`);
        readable(chart(r, DOWN), DOWN, `${what}, upright`);
        assert.equal(boxes(chart(r, ACROSS), "won", "lost").length, matches, "every match has its bar, also without words");
      }
    }
  });

  it("puts map and score on one line, on two when it is tight, and then leaves some out", () => {
    const three = texts(chart(stream(161, 3), ACROSS)).filter((t) => t.style !== "time");
    assert.deepEqual(three.map((t) => t.text), ["Mirage", "13 – 9", "Inferno", "13 – 15", "Ancient", "13 – 9"]);
    assert.equal(new Set(three.map((t) => t.y)).size, 1);
    const nine = texts(chart(stream(362, 9), { ...ACROSS, width: 900 })).filter((t) => t.style !== "time");
    assert.equal(new Set(nine.map((t) => t.y)).size, 2);
    assert.equal(nine.filter((t) => t.style === "score").length, 9);
    const many = texts(chart(stream(900, 40), ACROSS)).filter((t) => t.style === "score");
    assert.ok(many.length > 3 && many.length < 40);
  });

  it("tells won, lost and unfinished apart, and lets a match run on past the end", () => {
    const r = stream(161, 3);
    r.matches[2] = { ...r.matches[2]!, to: r.endedAt, finished: false };
    const shapes = chart(r, ACROSS);
    assert.equal(boxes(shapes, "won").length, 1);
    assert.equal(boxes(shapes, "lost").length, 1);
    const open = boxes(shapes, "open");
    assert.ok(open.some((b) => b.r === 0 && Math.abs(b.x + b.w - ACROSS.width) < 0.01), "a straight edge at the very end");
    const upright = boxes(chart(r, DOWN), "open");
    assert.ok(upright.some((b) => b.r === 0 && Math.abs(b.y + b.h - DOWN.height) < 0.01));
  });

  it("does without what there wasn't", () => {
    const talk = chart(stream(74, 0), ACROSS);
    assert.deepEqual(words(talk), ["8:05 PM", "9:19 PM", "9 PM"]);
    assert.equal(boxes(talk, "chat").length, SLICES);
    for (const chat of [null, { total: 0, counts: [0, 0, 0] }]) {
      assert.equal(boxes(chart(stream(161, 3, { chat }), ACROSS), "chat").length, 0);
    }
    const bare = chart(stream(12, 0, { chat: null }), ACROSS);
    assert.equal(boxes(bare, "track").length, 1);
    assert.deepEqual(words(bare), ["8:05 PM", "8:17 PM"]);
  });

  it("doesn't make a crowd of one message", () => {
    const counts = Array.from({ length: SLICES }, (_, i) => (i === 7 ? 1 : 0));
    const one = boxes(chart(stream(60, 0, { chat: { total: 1, counts } }), ACROSS), "chat").map((b) => b.h);
    const crowd = boxes(chart(stream(60, 0, { chat: { total: 40, counts: counts.map((c) => c * 40) } }), ACROSS), "chat").map((b) => b.h);
    assert.ok(Math.max(...one) < Math.max(...crowd) / 3);
  });

  it("draws clips saved at the same moment once, and all of them inside", () => {
    const r = stream(161, 3);
    r.clips = [r.startedAt, r.startedAt + SECOND, r.startedAt + 60 * MINUTE, r.endedAt];
    const clips = chart(r, ACROSS).filter((s) => s.kind === "clip");
    assert.equal(clips.length, 3);
    for (const c of clips) assert.ok(c.x >= c.size / 2 && c.x <= ACROSS.width - c.size / 2);
  });

  it("names every hour, or every second, third and so on", () => {
    const from = new Date(2026, 11, 23, 9, 30).getTime();
    const at = (max: number) => hours(from, from + 12 * 60 * MINUTE, (list) => list.length <= max).map((t) => new Date(t).getHours());
    assert.deepEqual(at(12), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
    assert.deepEqual(at(6), [10, 12, 14, 16, 18, 20]);
    assert.deepEqual(at(4), [12, 15, 18, 21]);
    assert.deepEqual(at(1), [12]);
    assert.deepEqual(at(0), []);
  });

  it("is the same drawing at any scale", () => {
    const r = stream(161, 3, { breaks: [{ from: START + 50 * MINUTE, to: START + 56 * MINUTE }], clips: [START + 30 * MINUTE] });
    const small = chart(r, ACROSS);
    const large = chart(r, { ...ACROSS, width: ACROSS.width * 2, height: ACROSS.height * 2, scale: 2 });
    assert.deepEqual(words(large), words(small));
    for (const [i, s] of small.entries()) assert.ok(Math.abs(large[i]!.x - s.x * 2) < 0.01 && Math.abs(large[i]!.y - s.y * 2) < 0.01);
  });
});

describe("OBS picking up a dropped stream", () => {
  it("is still live, and over only when OBS gives up", async () => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(wss, "listening");
    let say: (outputActive: boolean, state: string) => void = () => {};
    wss.on("connection", (ws) => {
      say = (outputActive, state) =>
        ws.send(JSON.stringify({ op: 5, d: { eventType: "StreamStateChanged", eventIntent: 64, eventData: { outputActive, outputState: `OBS_WEBSOCKET_OUTPUT_${state}` } } }));
      ws.send(JSON.stringify({ op: 0, d: { rpcVersion: 1 } }));
      ws.on("message", (raw) => {
        const { op, d } = JSON.parse(raw.toString());
        if (op === 1) ws.send(JSON.stringify({ op: 2, d: {} }));
        const responseData = { scenes: [], inputs: [], outputActive: true, outputTimecode: "00:10:00.000", outputTotalFrames: 1, outputSkippedFrames: 0 };
        if (op === 6) ws.send(JSON.stringify({ op: 7, d: { ...d, requestStatus: { result: true, code: 100 }, responseData } }));
      });
    });
    const store = new StateStore();
    const obs = new ObsProvider(store, () => ({ url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, password: "" }));
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(ok(), JSON.stringify(store.get("obs")));
    };
    obs.start();
    await until(() => store.get("obs")?.stream?.timecode === "00:10:00");
    const live: boolean[] = [];
    store.onChange((topic, data) => topic === "obs" && live.push((data as { streaming: boolean }).streaming));
    say(false, "RECONNECTING");
    await until(() => store.get("obs")?.stream?.reconnecting === true);
    say(true, "RECONNECTED");
    await until(() => store.get("obs")?.stream?.reconnecting === false);
    assert.ok(live.every(Boolean), "never off in between");
    say(false, "RECONNECTING");
    say(false, "STOPPED");
    await until(() => store.get("obs")?.streaming === false);
    obs.stop();
    wss.close();
  });
});

describe("saving the picture", () => {
  const TOKEN = "t".repeat(43);
  const pictures = mkdtempSync(join(tmpdir(), "deskdeck-pictures-"));
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  let hub: Hub;
  let server: ReturnType<typeof createServer>;
  let port = 0;

  before(async () => {
    mock.timers.reset();
    const store = new StateStore();
    const world = { openUrl: async () => {}, copyText: async () => {}, picturesDir: async () => pictures };
    const recap = new RecapProvider({ store, platform: world, path: null, pretend: demoRecap, now: () => START });
    hub = new Hub({
      store,
      token: () => TOKEN,
      layout: () => ({ pages: [], panel: { pixelShift: false, dimAfterMinutes: 0, restAfterMinutes: 0, clock24h: false } }),
      agent: { version: "test", hostname: "test", platform: "test", demo: false },
      runAction: async () => {},
    });
    server = createServer({ staticDir: pictures, hub, port: () => port, pairPage: async () => "", health: () => ({}), resetPairing: () => {}, savePicture: (png) => recap.savePicture(png) });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
    assert.match((await post()).text, /no stream to look back on/, "nothing to save before there was a stream");
    store.set("obs", { ...OFFLINE_OBS, connected: true, streaming: true });
    store.set("obs", { ...OFFLINE_OBS, connected: true });
  });
  after(() => {
    hub.close();
    server.close();
  });

  const post = (body: Buffer = PNG, headers: Record<string, string> = {}, path = "/pictures", method = "POST") =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const all: Record<string, string> = { "Content-Type": "image/png", Authorization: `Bearer ${TOKEN}`, ...headers };
      for (const [k, v] of Object.entries(all)) if (!v) delete all[k];
      const req = request({ host: "127.0.0.1", port, path, method, headers: all }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  const saved = () => readdirSync(join(pictures, "DeskDeck")).sort();

  it("saves a PNG from a paired phone under a name of its own", async () => {
    assert.deepEqual(await post(PNG, { Origin: `http://127.0.0.1:${port}` }), { status: 200, text: "Stream 2026-12-23.png" });
    assert.deepEqual(readFileSync(join(pictures, "DeskDeck", "Stream 2026-12-23.png")), PNG);
    assert.equal((await post()).text, "Stream 2026-12-23.png", "the same picture isn't saved twice");
    const other = Buffer.concat([PNG.subarray(0, 40), Buffer.from("x"), PNG.subarray(41)]);
    assert.equal((await post(other)).text, "Stream 2026-12-23 2.png");
    assert.deepEqual(saved(), ["Stream 2026-12-23 2.png", "Stream 2026-12-23.png"]);
  });

  it("refuses everybody else, and everything else", async () => {
    const before = saved();
    assert.equal((await post(PNG, { Authorization: "" })).status, 401);
    assert.equal((await post(PNG, { Authorization: "Bearer nope" })).status, 401);
    assert.equal((await post(PNG, { Authorization: "" }, `/pictures?k=${TOKEN}`)).status, 401, "not in the address, where it would be logged");
    assert.equal((await post(PNG, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await post(PNG, { Origin: "null" })).status, 403);
    assert.equal((await post(PNG, { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await post(Buffer.from("<script>alert(1)</script>"))).status, 400);
    assert.equal((await post(Buffer.concat([PNG, Buffer.from("MZ more behind it")]))).status, 400);
    assert.equal((await post(Buffer.alloc(0))).status, 400);
    assert.equal((await post(PNG, {}, "/pictures", "PUT")).status, 405);
    for (const path of ["/pictures/..%2f..%2fevil.png", "/pictures/evil.png", "/pictures%00"]) assert.equal((await post(PNG, {}, path)).status, 405, path);
    assert.deepEqual(saved(), before);
  });

  it("stops reading what is too big, whether it says so or not", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_PICTURE_BYTES)]);
    const outcome = (headers: Record<string, string>) =>
      post(big, headers).then(
        (r) => r.status,
        (err: NodeJS.ErrnoException) => err.code,
      );
    // The connection is cut, so the answer doesn't always make it out.
    const ways: Record<string, string>[] = [{ "Content-Length": String(big.length) }, { "Transfer-Encoding": "chunked" }];
    for (const headers of ways) {
      const got = await outcome(headers);
      assert.ok(got === 413 || got === "ECONNRESET" || got === "EPIPE", String(got));
    }
    assert.equal(saved().length, 2);
  });

  it("blocks somebody who keeps guessing", async () => {
    for (let i = 0; i < 12; i++) await post(PNG, { Authorization: `Bearer guess${i}` });
    assert.equal((await post()).status, 429);
  });

  it("knows a whole PNG when it sees one", () => {
    assert.equal(isPng(PNG), true);
    assert.equal(isPng(PNG.subarray(0, 50)), false);
    assert.equal(isPng(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
  });

  it("says so when the folder can't be written", async () => {
    const blocked = join(mkdtempSync(join(tmpdir(), "deskdeck-blocked-")), "file");
    writeFileSync(blocked, "not a folder");
    await assert.rejects(savePicture(blocked, new Date(START), PNG), /couldn't save in the Pictures folder/);
  });

  it("finds the Pictures folder of a Linux desktop", () => {
    assert.equal(parsePicturesDir('# x\nXDG_MUSIC_DIR="$HOME/Musik"\nXDG_PICTURES_DIR="$HOME/Bilder"\n', "/home/me"), "/home/me/Bilder");
    assert.equal(parsePicturesDir('XDG_PICTURES_DIR="/data/pics"', "/home/me"), "/data/pics");
    assert.equal(parsePicturesDir("", "/home/me"), null);
  });
});
