// The stream show: Auto, the CS2 link, the scene builder, BRB with mic and camera off, the camera layout,
// the stream details (kit), the overlay pictures, and the phone's home-and-doors navigation.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { describe, it } from "node:test";
import { setQuiet } from "../agent/log.ts";
import { MemoryObs } from "../agent/obs/memory.ts";
import { ShowProvider, type ObsLink, type ObsListener } from "../agent/providers/show.ts";
import { CFG_NAME, CS2_TIMEOUT_MS, Cs2Link, cfgText, findCs2Cfg, isLinked, linkCs2, mapName, parseGsi, updateCfg, type Files } from "../agent/show/cs2.ts";
import { Director, TO_CAMERA_MS, TO_GAME_MS, autoReason, wantedView } from "../agent/show/director.ts";
import { cameraRect, describeRect, rectOf } from "../agent/show/geometry.ts";
import { LIMITS, StreamKit, fillRank, parseKit } from "../agent/show/kit.ts";
import { LocalStore } from "../agent/show/local.ts";
import { OverlayFeed, listPictures } from "../agent/show/overlay.ts";
import { CAMERA_SOURCE, GAME_SOURCE, SCENES, buildScenes, missingViews, pickCamera, refreshOverlays } from "../agent/show/scenes.ts";
import { StateStore } from "../agent/state.ts";
import { homeOf, sectionOf } from "../panel/src/nav.ts";
import { CAMERA_SIZES, CAMERA_SPOTS, SHOW_VIEWS, type PageDef } from "../shared/deck.ts";
import { CS2_OFF } from "../agent/show/cs2.ts";

setQuiet(true);

const ROOT = join(import.meta.dirname, "..");
const tmp = () => mkdtempSync(join(tmpdir(), "deskdeck-show-"));
const overlayUrl = (page: string) => `http://127.0.0.1:8765/overlay.html?screen=${page}`;

// ---------- Auto ----------

describe("Director (Auto)", () => {
  const base = { auto: true, view: "camera" as const, cameraOn: true };

  it("wants the game in a match, or whenever the camera is off", () => {
    assert.equal(wantedView("match", true), "game");
    assert.equal(wantedView("menu", true), "camera");
    assert.equal(wantedView("off", true), "camera");
    assert.equal(wantedView("menu", false), "game");
  });

  it("waits before switching, longer on the way back to the camera", () => {
    const d = new Director();
    assert.equal(d.decide({ ...base, now: 0, cs2: "match" }), null);
    assert.equal(d.decide({ ...base, now: TO_GAME_MS - 1, cs2: "match" }), null);
    assert.equal(d.decide({ ...base, now: TO_GAME_MS, cs2: "match" }), "game");

    const back = new Director();
    const inGame = { ...base, view: "game" as const };
    assert.equal(back.decide({ ...inGame, now: 0, cs2: "menu" }), null);
    assert.equal(back.decide({ ...inGame, now: TO_CAMERA_MS - 1, cs2: "menu" }), null);
    assert.equal(back.decide({ ...inGame, now: TO_CAMERA_MS, cs2: "menu" }), "camera");
  });

  it("starts the wait again when CS2 changes its mind (a loading screen doesn't flicker)", () => {
    const d = new Director();
    const inGame = { ...base, view: "game" as const };
    d.decide({ ...inGame, now: 0, cs2: "menu" });
    d.decide({ ...inGame, now: 3000, cs2: "match" }); // back in the match: nothing to do
    assert.equal(d.decide({ ...inGame, now: 3500, cs2: "menu" }), null);
    assert.equal(d.decide({ ...inGame, now: 3500 + TO_CAMERA_MS - 1, cs2: "menu" }), null);
    assert.equal(d.decide({ ...inGame, now: 3500 + TO_CAMERA_MS, cs2: "menu" }), "camera");
  });

  it("does nothing when Auto is off, on an away screen, or when the game-only shot already shows the game", () => {
    const d = new Director();
    for (const now of [0, 60_000]) {
      assert.equal(d.decide({ ...base, now, auto: false, cs2: "match" }), null);
      for (const view of ["starting", "brb", "ending"] as const) assert.equal(d.decide({ ...base, now, view, cs2: "match" }), null);
      assert.equal(d.decide({ ...base, now, view: "clean", cs2: "match" }), null);
      assert.equal(d.decide({ ...base, now, view: null, cs2: "match" }), null);
    }
  });

  it("says why in plain words", () => {
    assert.equal(autoReason({ ...CS2_OFF, status: "match", map: "Mirage" }, true), "In a match on Mirage");
    assert.equal(autoReason({ ...CS2_OFF, status: "menu" }, false), "Camera is off, so the game stays up");
    assert.equal(autoReason({ ...CS2_OFF, status: "menu" }, true), "In the CS2 menu");
    assert.equal(autoReason({ ...CS2_OFF, linked: true }, true), "CS2 isn't running");
    assert.equal(autoReason(CS2_OFF, true), "Waiting for CS2");
  });
});

// ---------- CS2 ----------

const TOKEN = "cs2-token-for-tests";
const gsi = (extra: Record<string, unknown> = {}) => ({ auth: { token: TOKEN }, provider: { steamid: "765" }, ...extra });
const match = (over: { team?: string; steamid?: string; mode?: string; kills?: number } = {}) =>
  gsi({
    map: { name: "de_mirage", mode: over.mode ?? "premier", team_ct: { score: 3 }, team_t: { score: 9 } },
    player: { steamid: over.steamid ?? "765", team: over.team ?? "CT", match_stats: { kills: over.kills ?? 12, deaths: 4, assists: 2 } },
  });

describe("CS2 game state", () => {
  it("ignores messages without our token", () => {
    assert.equal(parseGsi({ map: { name: "de_dust2" } }, TOKEN), null);
    assert.equal(parseGsi({ auth: { token: "guess" }, map: { name: "de_dust2" } }, TOKEN), null);
    assert.equal(parseGsi("not even an object", TOKEN), null);
  });

  it("treats no map as the menu, even mid-match activity", () => {
    assert.deepEqual(parseGsi(gsi({ player: { activity: "menu" } }), TOKEN), { status: "menu", map: null, mode: null, score: null, stats: null, rounds: null, round: null, playing: false });
  });

  it("reads a match from your side of the scoreboard", () => {
    assert.deepEqual(parseGsi(match(), TOKEN), {
      status: "match",
      map: "Mirage",
      mode: "Premier",
      score: { us: 3, them: 9 },
      stats: { kills: 12, deaths: 4, assists: 2 },
      rounds: null,
      round: null,
      playing: false,
    });
    assert.deepEqual(parseGsi(match({ team: "T" }), TOKEN)?.score, { us: 9, them: 3 });
    assert.equal(parseGsi(match({ mode: "scrimcomp2v2" }), TOKEN)?.mode, "Wingman");
  });

  it("only counts your own numbers, not the player you are watching", () => {
    assert.equal(parseGsi(match({ steamid: "999" }), TOKEN)?.stats, null);
  });

  it("knows when you are alive in a live round, and says no whenever it can't tell", () => {
    const playing = (over: { map?: object; round?: object | null; player?: object }) =>
      parseGsi(
        gsi({
          map: { name: "de_mirage", mode: "premier", phase: "live", ...over.map },
          ...(over.round === null ? {} : { round: { phase: "live", ...over.round } }),
          player: { steamid: "765", team: "CT", state: { health: 100 }, ...over.player },
        }),
        TOKEN,
      )?.playing;
    assert.equal(playing({}), true);
    assert.equal(playing({ player: { state: { health: 1 } } }), true);
    assert.equal(playing({ player: { state: { health: 0 } } }), false, "dead");
    assert.equal(playing({ player: { steamid: "999" } }), false, "watching a teammate");
    assert.equal(playing({ round: { phase: "freezetime" } }), false);
    assert.equal(playing({ round: { phase: "over" } }), false);
    assert.equal(playing({ map: { phase: "warmup" } }), false);
    assert.equal(playing({ map: { phase: "intermission" } }), false);
    assert.equal(playing({ map: { phase: "gameover" } }), false);
    assert.equal(playing({ round: null }), false, "no word about the round");
    assert.equal(playing({ player: { state: {} } }), false, "no word about your health");
    // Deathmatch has no rounds, and you are back within seconds.
    assert.equal(playing({ map: { mode: "deathmatch" }, round: null, player: { state: { health: 0 } } }), true);
    assert.equal(playing({ map: { mode: "deathmatch", phase: "gameover" }, round: null }), false);
  });

  it("names maps the way people say them", () => {
    assert.equal(mapName("de_mirage"), "Mirage");
    assert.equal(mapName("cs_office"), "Office");
    assert.equal(mapName("workshop/123/de_thing_two"), "Thing two");
  });

  it("keeps your last numbers while you spectate, and goes off when CS2 is quiet", () => {
    let now = 0;
    const link = new Cs2Link(() => now);
    assert.equal(link.receive(match(), TOKEN), true);
    assert.equal(link.receive(match({ steamid: "999" }), TOKEN), true);
    assert.deepEqual(link.current.stats, { kills: 12, deaths: 4, assists: 2 });
    assert.equal(link.receive(match(), "wrong"), false);
    now += CS2_TIMEOUT_MS;
    assert.equal(link.current.status, "match");
    now += 1;
    assert.deepEqual(link.current, CS2_OFF);
  });
});

describe("linking CS2", () => {
  const memFiles = (initial: Record<string, string> = {}, dirs: string[] = []) => {
    const files = new Map(Object.entries(initial));
    const api: Files & { files: Map<string, string> } = {
      files,
      exists: (p) => files.has(p) || dirs.includes(p),
      read: (p) => files.get(p) ?? "",
      write: (p, t) => void files.set(p, t),
    };
    return api;
  };

  it("finds CS2 in another Steam library", () => {
    const steam = "C:\\Program Files (x86)\\Steam";
    const vdf = `"libraryfolders"\n{\n "0" { "path" "C:\\\\Program Files (x86)\\\\Steam" }\n "1" { "path" "D:\\\\SteamLibrary" }\n}`;
    const cfg = win32.join("D:\\SteamLibrary", "steamapps", "common", "Counter-Strike Global Offensive", "game", "csgo", "cfg");
    const files = memFiles({ [win32.join(steam, "steamapps", "libraryfolders.vdf")]: vdf }, [cfg]);
    assert.equal(findCs2Cfg({ "ProgramFiles(x86)": "C:\\Program Files (x86)" }, files), cfg);
    assert.equal(findCs2Cfg({}, memFiles()), null);
    // CS2 was moved, and DeskDeck's own file kept the old folder there.
    const old = cfg.replace("D:\\SteamLibrary", steam);
    const moved = memFiles({ [win32.join(steam, "steamapps", "libraryfolders.vdf")]: vdf, [win32.join("D:\\SteamLibrary", "steamapps", "appmanifest_730.acf")]: "" }, [old, cfg]);
    assert.equal(findCs2Cfg({}, moved), cfg);
  });

  it("writes the settings file once, and only for this port and token", () => {
    const dir = "C:\\cs2\\cfg";
    const files = memFiles();
    assert.deepEqual(linkCs2(dir, 8765, TOKEN, files), { linked: true, changed: true });
    assert.deepEqual(linkCs2(dir, 8765, TOKEN, files), { linked: true, changed: false });
    const text = files.files.get(win32.join(dir, CFG_NAME))!;
    assert.equal(text, cfgText(8765, TOKEN));
    assert.match(text, /"uri"\s+"http:\/\/127\.0\.0\.1:8765\/cs2"/);
    assert.match(text, /"player_match_stats"\s+"1"/);
    assert.match(text, /"map_round_wins"\s+"1"/);
    assert.equal(isLinked(dir, 8765, TOKEN, files), true);
    assert.equal(isLinked(dir, 8765, "another", files), false);
    assert.equal(isLinked(dir, 9000, TOKEN, files), false);
    assert.deepEqual(linkCs2(null, 8765, TOKEN, files), { linked: false, changed: false });
  });

  /** Word for word what DeskDeck wrote up to 0.5.0. */
  const OLD_CFG = (port: number, token: string) => `"DeskDeck"
{
  "uri"       "http://127.0.0.1:${port}/cs2"
  "timeout"   "2.0"
  "buffer"    "0.1"
  "throttle"  "0.5"
  "heartbeat" "10.0"
  "auth"
  {
    "token" "${token}"
  }
  "data"
  {
    "provider"           "1"
    "map"                "1"
    "round"              "1"
    "player_id"          "1"
    "player_state"       "1"
    "player_match_stats" "1"
  }
}
`;

  it("brings an older settings file up to date by itself, and counts it as linked until then", () => {
    const dir = "C:\\cs2\\cfg";
    const path = win32.join(dir, CFG_NAME);
    const files = memFiles({ [path]: OLD_CFG(8765, TOKEN) });
    assert.equal(isLinked(dir, 8765, TOKEN, files), true);
    assert.equal(updateCfg(dir, 8765, TOKEN, files), true);
    assert.equal(files.files.get(path), cfgText(8765, TOKEN));
    assert.equal(isLinked(dir, 8765, TOKEN, files), true);
    assert.equal(updateCfg(dir, 8765, TOKEN, files), false, "once is enough");
  });

  it("never touches a settings file it didn't write, and never makes one by itself", () => {
    const dir = "C:\\cs2\\cfg";
    const path = win32.join(dir, CFG_NAME);
    for (const text of [OLD_CFG(9000, TOKEN), OLD_CFG(8765, "another"), OLD_CFG(8765, TOKEN).replace("0.5", "0.1"), "", "// mine"]) {
      const files = memFiles({ [path]: text });
      assert.equal(updateCfg(dir, 8765, TOKEN, files), false);
      assert.equal(files.files.get(path), text);
      assert.equal(isLinked(dir, 8765, TOKEN, files), false);
    }
    const none = memFiles();
    assert.equal(updateCfg(dir, 8765, TOKEN, none), false);
    assert.equal(updateCfg(null, 8765, TOKEN, none), false);
    assert.equal(none.files.size, 0);
  });
});

// ---------- the camera over the game ----------

describe("camera layout", () => {
  const canvas = { width: 1920, height: 1080 };

  it("keeps every spot inside the picture and clear of CS2's radar, kill feed, health and weapons", () => {
    for (const spot of CAMERA_SPOTS) {
      for (const size of CAMERA_SIZES) {
        const r = cameraRect(spot, size, canvas);
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= canvas.width && r.y + r.h <= canvas.height, `${spot} ${size} inside`);
        assert.ok(r.y >= canvas.height * 0.3, `${spot} ${size} below the radar and kill feed`);
        assert.ok(r.y + r.h <= canvas.height * 0.87, `${spot} ${size} above health and ammo`);
        assert.equal(Math.round((r.w * 9) / 16), r.h);
      }
    }
  });

  it("reads every spot and size back, and nothing for a camera dragged by hand", () => {
    for (const spot of CAMERA_SPOTS) {
      for (const size of CAMERA_SIZES) assert.deepEqual(describeRect(cameraRect(spot, size, canvas), canvas), { spot, size });
    }
    assert.deepEqual(describeRect({ x: 700, y: 300, w: 500, h: 281 }, canvas), { spot: null, size: null });
  });

  it("reads OBS transforms whether or not they have bounds", () => {
    assert.deepEqual(rectOf({ positionX: 10.4, positionY: 20, boundsType: "OBS_BOUNDS_SCALE_OUTER", boundsWidth: 422, boundsHeight: 237 }), {
      x: 10,
      y: 20,
      w: 422,
      h: 237,
    });
    assert.deepEqual(rectOf({ positionX: 0, positionY: 0, boundsType: "OBS_BOUNDS_NONE", width: 640, height: 360 }), { x: 0, y: 0, w: 640, h: 360 });
  });
});

// ---------- scene builder ----------

describe("building the OBS scenes", () => {
  const opts = { overlayUrl, camera: "" };

  it("fills the empty scenes you already made and builds the rest", async () => {
    const obs = new MemoryObs();
    for (const name of ["Starting Soon", "Live", "BRB", "Ending"]) obs.scenes.set(name, []);
    assert.deepEqual(await missingViews(obs.call), [...SHOW_VIEWS]);
    const result = await buildScenes(obs.call, opts);
    assert.deepEqual(result, { built: [...SHOW_VIEWS], kept: [], camera: "Integrated Camera" });
    assert.deepEqual(await missingViews(obs.call), []);
    const names = (scene: string) => obs.scenes.get(scene)!.map((i) => i.sourceName);
    assert.deepEqual(names(SCENES.game), ["DeskDeck background", GAME_SOURCE, CAMERA_SOURCE, "DeskDeck camera frame"]);
    assert.deepEqual(names(SCENES.brb), ["DeskDeck background", "DeskDeck BRB"]);
    assert.ok(!names(SCENES.brb).includes(CAMERA_SOURCE), "no camera on BRB");
  });

  it("captures CS2 by its window and lets the camera go when nothing shows it", async () => {
    const obs = new MemoryObs();
    await buildScenes(obs.call, opts);
    const game = obs.inputs.get(GAME_SOURCE)!;
    assert.equal(game.kind, "window_capture");
    assert.match(String(game.settings.window), /cs2\.exe$/);
    const cam = obs.inputs.get(CAMERA_SOURCE)!;
    assert.equal(cam.kind, "dshow_input");
    assert.equal(cam.settings.deactivate_when_not_showing, true);
    assert.equal(cam.settings.video_device_id, "cam-1");
    assert.equal(obs.inputs.get("DeskDeck BRB")!.settings.url, overlayUrl("brb"));
  });

  it("is safe to run again", async () => {
    const obs = new MemoryObs();
    await buildScenes(obs.call, opts);
    const before = JSON.stringify([...obs.scenes]);
    obs.log.length = 0;
    await buildScenes(obs.call, opts);
    assert.equal(JSON.stringify([...obs.scenes]), before);
    assert.ok(!obs.log.some((e) => e.type === "CreateInput" || e.type === "CreateSceneItem" || e.type === "CreateScene"));
  });

  it("leaves a scene with your own sources alone", async () => {
    const obs = new MemoryObs();
    obs.scenes.set("BRB", []);
    await obs.call("CreateInput", { sceneName: "BRB", inputName: "My break art", inputKind: "image_source", inputSettings: {} });
    const result = await buildScenes(obs.call, opts);
    assert.deepEqual(result.kept, ["brb"]);
    assert.deepEqual(obs.scenes.get("BRB")!.map((i) => i.sourceName), ["My break art"]);
  });

  it("refuses to reuse a source of another kind with one of our names", async () => {
    const obs = new MemoryObs();
    obs.inputs.set(CAMERA_SOURCE, { kind: "image_source", settings: {}, muted: false });
    await assert.rejects(buildScenes(obs.call, opts), /already has a source named "Webcam" of another kind/);
  });

  it("never picks OBS's own virtual camera, and honours a camera you name", () => {
    const devices = [
      { itemName: "OBS Virtual Camera", itemValue: "v", itemEnabled: true },
      { itemName: "Integrated Camera", itemValue: "i", itemEnabled: true },
      { itemName: "Logitech C920", itemValue: "l", itemEnabled: true },
    ];
    assert.equal(pickCamera(devices, "")?.itemName, "Integrated Camera");
    assert.equal(pickCamera(devices, "logitech")?.itemName, "Logitech C920");
    assert.equal(pickCamera(devices.slice(0, 1), ""), null);
  });

  it("points the overlays back at this DeskDeck and reloads them", async () => {
    const obs = new MemoryObs();
    await buildScenes(obs.call, { overlayUrl: () => "http://127.0.0.1:1/old", camera: "" });
    obs.log.length = 0;
    await refreshOverlays(obs.call, overlayUrl);
    assert.equal(obs.inputs.get("DeskDeck ending")!.settings.url, overlayUrl("ending"));
    assert.equal(obs.log.filter((e) => e.type === "PressInputPropertiesButton").length, 5);
  });
});

// ---------- the show provider ----------

function harness(opts: { micMuted?: boolean } = {}) {
  const obs = new MemoryObs();
  obs.inputs.set("Mic/Aux", { kind: "wasapi_input_capture", settings: {}, muted: opts.micMuted ?? false });
  let clock = 1_000_000;
  const listeners: ObsListener[] = [];
  obs.onEvent((type, data) => listeners.forEach((l) => l.event(type, data)));
  const link: ObsLink = { connected: true, call: obs.call, listen: (l) => void listeners.push(l) };
  const store = new StateStore();
  const local = new LocalStore(null);
  const show = new ShowProvider({
    store,
    obs: link,
    local,
    deck: () => ({
      show: { enabled: true, name: "pD0t4", mic: "Mic/Aux", startMinutes: 5, camera: "" },
      chat: { twitch: "pd0t4", youtube: "@pD0t4", highlight: [] },
    }),
    overlayUrl,
    picturesDir: join(tmp(), "brb"),
    openFolder: async () => {},
    cs2: { linked: () => true, link: () => ({ linked: true, changed: false }), token: TOKEN },
    title: () => "CS2 LIVE | Premier",
    now: () => clock,
  });
  const run = (def: Record<string, unknown>) => show.run({ type: "show", ...def } as Parameters<typeof show.run>[0]);
  const mic = () => obs.inputs.get("Mic/Aux")!.muted;
  const steps = () => obs.log.filter((e) => e.type === "SetInputMute" || e.type === "SetCurrentProgramScene").map((e) => `${e.type} ${String(e.data.inputMuted ?? e.data.sceneName)}`);
  /** OBS connects: the provider reads the scenes, as it does for real. */
  const ready = async () => {
    listeners.forEach((l) => l.ready());
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { obs, store, local, show, run, mic, steps, ready, advance: (ms: number) => (clock += ms) };
}

describe("ShowProvider", () => {
  it("mutes the mic before BRB goes up, and brings it back after", async () => {
    const h = harness();
    await h.show.build();
    await h.run({ command: "view", view: "game" });
    h.obs.log.length = 0;
    await h.run({ command: "view", view: "brb" });
    assert.deepEqual(h.steps(), ["SetInputMute true", "SetCurrentProgramScene BRB"]);
    assert.equal(h.mic(), true);
    assert.equal(h.store.get("show")?.view, "brb");

    h.obs.log.length = 0;
    await h.run({ command: "back" });
    assert.deepEqual(h.steps(), ["SetCurrentProgramScene Live", "SetInputMute false"]);
    assert.equal(h.mic(), false);
  });

  it("leaves a mic you muted yourself muted when you come back", async () => {
    const h = harness({ micMuted: true });
    await h.show.build();
    await h.run({ command: "view", view: "game" });
    await h.run({ command: "view", view: "brb" });
    await h.run({ command: "back" });
    assert.equal(h.mic(), true);
    assert.equal(h.obs.program, SCENES.game);
  });

  it("starts the stream with the mic on after the Starting screen", async () => {
    const h = harness({ micMuted: true });
    await h.show.build();
    await h.run({ command: "view", view: "starting" });
    assert.equal(h.mic(), true);
    await h.run({ command: "view", view: "game" });
    assert.equal(h.mic(), false);
  });

  it("lets a shot key take over from Auto, but not an away key", async () => {
    const h = harness();
    await h.show.build();
    assert.equal(h.local.data.auto, true);
    await h.run({ command: "view", view: "brb" });
    assert.equal(h.local.data.auto, true);
    await h.run({ command: "view", view: "clean" });
    assert.equal(h.local.data.auto, false);
    assert.equal(h.store.get("show")?.auto, false);
    await h.run({ command: "auto" });
    assert.equal(h.local.data.auto, true);
    // CS2 isn't running and the camera is on: Auto puts the camera up.
    assert.equal(h.obs.program, SCENES.camera);
  });

  it("follows CS2 into a match and back to the camera in the menu", async () => {
    const h = harness();
    await h.show.build();
    await h.run({ command: "auto" });
    assert.equal(h.obs.program, SCENES.camera);

    assert.equal(h.show.receiveCs2(match()), true);
    await h.show.tick();
    assert.equal(h.obs.program, SCENES.camera, "waits a moment first");
    h.advance(TO_GAME_MS);
    await h.show.tick();
    assert.equal(h.obs.program, SCENES.game);
    assert.equal(h.store.get("show")?.reason, "In a match on Mirage");

    h.show.receiveCs2(gsi());
    await h.show.tick();
    h.advance(TO_CAMERA_MS - 1);
    await h.show.tick();
    assert.equal(h.obs.program, SCENES.game);
    h.advance(1);
    await h.show.tick();
    assert.equal(h.obs.program, SCENES.camera);
  });

  it("never pulls you off BRB, whatever CS2 does", async () => {
    const h = harness();
    await h.show.build();
    await h.run({ command: "view", view: "brb" });
    h.show.receiveCs2(match());
    for (let i = 0; i < 5; i++) {
      h.advance(TO_CAMERA_MS);
      await h.show.tick();
    }
    assert.equal(h.obs.program, SCENES.brb);
  });

  it("refuses CS2 messages with the wrong token", () => {
    const h = harness();
    assert.equal(h.show.receiveCs2({ auth: { token: "nope" }, map: { name: "de_dust2" } }), false);
  });

  it("turns the camera off everywhere, and leaves the camera shot when it does", async () => {
    const h = harness();
    await h.show.build();
    await h.run({ command: "view", view: "camera" });
    await h.run({ command: "camera", on: false });
    assert.equal(h.obs.program, SCENES.game);
    for (const scene of [SCENES.game, SCENES.camera]) {
      assert.equal(h.obs.scenes.get(scene)!.find((i) => i.sourceName === CAMERA_SOURCE)!.sceneItemEnabled, false, scene);
    }
    assert.equal(h.store.get("show")?.camera?.on, false);
  });

  it("moves and resizes the camera over the game", async () => {
    const h = harness();
    await h.show.build();
    assert.deepEqual(h.store.get("show")?.camera, { on: true, spot: "left", size: "m" });
    await h.run({ command: "camera", spot: "rightLow", size: "l" });
    assert.deepEqual(h.store.get("show")?.camera, { on: true, spot: "rightLow", size: "l" });
    const item = h.obs.scenes.get(SCENES.game)!.find((i) => i.sourceName === CAMERA_SOURCE)!;
    assert.deepEqual(rectOf(item.transform), cameraRect("rightLow", "l", { width: 1920, height: 1080 }));
  });

  it("stretches a 4:3 game or keeps its shape, in both game scenes", async () => {
    const h = harness();
    await h.show.build();
    assert.equal(h.store.get("show")?.fit, "fit");
    await h.run({ command: "fit", fit: "stretch" });
    assert.equal(h.store.get("show")?.fit, "stretch");
    for (const scene of [SCENES.game, SCENES.clean]) {
      assert.equal(h.obs.scenes.get(scene)!.find((i) => i.sourceName === GAME_SOURCE)!.transform.boundsType, "OBS_BOUNDS_STRETCH");
    }
  });

  it("sets OBS up for a shooter and for clips, without touching a live stream", async () => {
    const h = harness();
    await h.show.build();
    assert.equal(h.obs.video.fpsNumerator / h.obs.video.fpsDenominator, 60);
    assert.equal(h.obs.profile.RecRB, "true");

    const live = harness();
    live.store.set("obs", { streaming: true } as never);
    await live.show.build();
    assert.equal(live.obs.video.fpsNumerator, 30);
  });

  it("explains what to do when the scenes aren't there yet", async () => {
    const h = harness();
    await h.show.build();
    h.obs.scenes.get(SCENES.ending)!.length = 0;
    await h.show.build(); // fills it again
    await h.run({ command: "view", view: "ending" });
    assert.equal(h.obs.program, SCENES.ending);

    const fresh = harness();
    fresh.obs.scenes.set(SCENES.brb, []); // made by hand, still empty: it would stream black
    await fresh.ready();
    assert.deepEqual(fresh.store.get("show")?.missing, [...SHOW_VIEWS]);
    await assert.rejects(fresh.run({ command: "view", view: "brb" }), /scenes aren't set up yet/);
    assert.equal(fresh.obs.program, "");
  });

  it("gives the overlays the name, links, camera spot and match", async () => {
    const h = harness();
    await h.show.build();
    h.show.receiveCs2(match({ kills: 20 }));
    const data = h.show.overlay();
    assert.equal(data.name, "pD0t4");
    assert.equal(data.twitch, "pd0t4");
    assert.equal(data.youtube, "@pD0t4");
    assert.equal(data.title, "CS2 LIVE | Premier");
    assert.equal(data.cs2.stats?.kills, 20);
    const r = cameraRect("left", "m", { width: 1920, height: 1080 });
    assert.deepEqual(data.camera, { x: r.x / 1920, y: r.y / 1080, w: r.w / 1920, h: r.h / 1080 });
  });
});

// ---------- stream details ----------

describe("stream details (kit)", () => {
  it("fills in the rank, or takes the placeholder out cleanly", () => {
    assert.equal(fillRank("CS2 LIVE | Premier {rank} | grind", "15k"), "CS2 LIVE | Premier 15k | grind");
    assert.equal(fillRank("CS2 LIVE | Premier {rank} | grind", ""), "CS2 LIVE | Premier | grind");
    assert.equal(fillRank("CS2 FACEIT LIVE {rank} | grind", ""), "CS2 FACEIT LIVE | grind");
  });

  it("ships details that every platform accepts", () => {
    const { sets, errors } = parseKit(readFileSync(join(ROOT, "config", "stream.jsonc"), "utf8"));
    assert.deepEqual(errors, []);
    assert.deepEqual(sets.map((s) => s.id), ["premier", "faceit", "friends"]);
    for (const set of sets) {
      assert.ok(set.titles.length >= 3, `${set.id} has titles to pick from`);
      for (const title of set.titles) {
        assert.ok(title.length <= LIMITS.title, title);
        assert.ok(!title.includes("{rank}") && !/\|\s*\|/.test(title) && !/ {2}/.test(title), `clean without a rank: ${title}`);
        assert.ok(title.slice(0, 50).includes("CS2") || title.slice(0, 50).includes("Counter-Strike 2"), `game named early: ${title}`);
      }
      assert.ok(set.twitchTags.length <= LIMITS.twitchTags);
      assert.match(set.description, /#cs2\b/);
      assert.ok(set.description.split("\n").length > 5, "description keeps its lines");
    }
  });

  it("explains mistakes with where they are", () => {
    const text = JSON.stringify({
      sets: [
        { id: "a", label: "A", titles: ["x".repeat(101)], description: "d", twitchTags: ["two words"], youtubeTags: ["cs2"] },
        { id: "a", label: "B", titles: ["ok"], description: "d", twitchTags: Array(11).fill("tag"), youtubeTags: ["y".repeat(501)] },
      ],
    });
    const { sets, errors } = parseKit(text);
    assert.deepEqual(sets, []);
    const all = errors.join("\n");
    assert.match(all, /sets\[0\]\.titles\[0\]: 101 characters/);
    assert.match(all, /"two words" must be letters and digits only/);
    assert.match(all, /sets\[1\]\.id: "a" is used twice/);
    assert.match(all, /Twitch takes 10 at most/);
    assert.match(all, /YouTube takes 500 characters in total/);
    assert.match(parseKit("{ nope").errors[0]!, /not valid JSON/);
    assert.match(parseKit("{}").errors[0]!, /"sets" must be a list/);
  });

  it("picks a set and a title, copies each part, and keeps the last good details through a typo", async () => {
    const dir = tmp();
    const path = join(dir, "stream.jsonc");
    const set = (id: string) => ({
      id,
      label: id,
      rank: "Gold",
      titles: [`CS2 LIVE ${id} {rank}`, `second ${id}`],
      description: ["line one", "", "line three"],
      twitchTags: ["CS2", "English"],
      youtubeTags: ["cs2", "cs2 live"],
    });
    writeFileSync(path, JSON.stringify({ sets: [set("one"), set("two")] }));
    const copied: string[] = [];
    const store = new StateStore();
    const kit = new StreamKit({ store, local: new LocalStore(null), platform: { copyText: async (t) => void copied.push(t) }, path });
    assert.equal(kit.title, "CS2 LIVE one Gold");

    await kit.run({ type: "kit", command: "pick", set: "two" });
    await kit.run({ type: "kit", command: "title", index: 1 });
    assert.equal(kit.title, "second two");
    for (const part of ["title", "description", "twitchTags", "youtubeTags"] as const) await kit.run({ type: "kit", command: "copy", part });
    assert.deepEqual(copied, ["second two", "line one\n\nline three", "CS2, English", "cs2, cs2 live"]);
    assert.deepEqual({ set: store.get("kit")?.set, title: store.get("kit")?.title }, { set: "two", title: 1 });

    await assert.rejects(kit.run({ type: "kit", command: "pick", set: "nope" }), /No stream details called "nope"/);
    await assert.rejects(kit.run({ type: "kit", command: "title", index: 9 }), /isn't there any more/);

    writeFileSync(path, "{ sets: [ oops");
    kit.load();
    assert.equal(store.get("kit")?.sets.length, 2);
    assert.match(store.get("kit")?.error ?? "", /not valid JSON/);
  });

  it("remembers the chosen details across restarts", () => {
    const path = join(tmp(), "local.json");
    new LocalStore(path).set({ kitSet: "faceit", kitTitle: 2, auto: false });
    const again = new LocalStore(path);
    assert.deepEqual({ ...again.data }, { auto: false, micWasMuted: false, previous: null, kitSet: "faceit", kitTitle: 2 });
    writeFileSync(path, "garbage");
    assert.equal(new LocalStore(path).data.auto, true);
  });
});

// ---------- BRB pictures ----------

describe("BRB pictures", () => {
  it("lists only pictures, and serves only what it lists", async () => {
    const dir = join(tmp(), "brb");
    mkdirSync(dir);
    for (const name of ["b.PNG", "a.jpg", ".hidden.jpg", "notes.txt"]) writeFileSync(join(dir, name), name);
    assert.deepEqual(listPictures(dir), ["a.jpg", "b.PNG"]);
    assert.deepEqual(listPictures(join(dir, "missing")), []);

    const feed = new OverlayFeed(() => ({}) as never, dir);
    try {
      assert.equal((await feed.picture("a.jpg"))?.type, "image/jpeg");
      assert.equal(await feed.picture("../a.jpg"), null);
      assert.equal(await feed.picture("notes.txt"), null);
    } finally {
      feed.close();
    }
  });
});

// ---------- navigation ----------

describe("home and doors", () => {
  const p = (id: string, extra: Partial<PageDef> = {}, door = false): PageDef => ({
    id,
    title: id,
    columns: 2,
    rows: 2,
    widgets: door ? [{ type: "door", x: 1, y: 1, page: "stream" } as PageDef["widgets"][number]] : [],
    ...extra,
  });

  it("makes the first page home when it has doors", () => {
    assert.equal(homeOf({ pages: [p("home", {}, true), p("stream")] })?.id, "home");
    assert.equal(homeOf({ pages: [p("home", { rail: [{ page: "stream" }] }), p("stream")] })?.id, "home");
    assert.equal(homeOf({ pages: [p("desk"), p("stream")] }), null);
  });

  it("swipes only between pages of the same group", () => {
    const pages = [
      p("home", {}, true),
      p("stream", { group: "stream" }),
      p("chat", { group: "stream" }),
      p("pc", { group: "pc" }),
      p("apps"),
    ];
    const ids = (id: string) => sectionOf({ pages }, id).map((x) => x.id);
    assert.deepEqual(ids("home"), ["home"]);
    assert.deepEqual(ids("chat"), ["stream", "chat"]);
    assert.deepEqual(ids("pc"), ["pc"]);
    assert.deepEqual(ids("apps"), ["apps"]);
    assert.deepEqual(ids("gone"), ["home"]);
  });

  it("keeps the old one-row deck when there is no home page", () => {
    const pages = [p("desk"), p("stream"), p("pc")];
    assert.deepEqual(sectionOf({ pages }, "stream").map((x) => x.id), ["desk", "stream", "pc"]);
  });
});

describe("demo OBS", () => {
  it("survives being started twice in a row, as the platform and as a provider", async () => {
    const { DemoWorld } = await import("../agent/providers/demo.ts");
    const world = new DemoWorld(new StateStore());
    let ready = 0;
    world.listen({ ready: () => void ready++, event: () => {}, gone: () => {} });
    world.start();
    world.start();
    await new Promise((resolve) => setImmediate(resolve));
    world.stop();
    assert.equal(ready, 1);
    const { scenes } = await world.call<{ scenes: { sceneName: string }[] }>("GetSceneList");
    assert.equal(scenes.length, SHOW_VIEWS.length);
  });
});
