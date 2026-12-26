// The PC's volume mixer: what the Windows helper finds, reading it only while a phone looks, and the strips on the phone.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { resolveBuiltin } from "../agent/builtins.ts";
import { setQuiet } from "../agent/log.ts";
import { PsHost } from "../agent/platform/pshost.ts";
import { appName, exesOf, groupSessions, type SoundSession } from "../agent/platform/sessions.ts";
import { AppGoneError, type Platform } from "../agent/platform/types.ts";
import { keepPlaces, MixerProvider } from "../agent/providers/mixer.ts";
import { StateStore } from "../agent/state.ts";
import { appKind, dragLevel, gesture, settled, stripSizes } from "../panel/src/mixer.ts";
import type { MixerApp } from "../shared/protocol.ts";

setQuiet(true);

const session = (exe: string, volume: number, muted = false, description = ""): SoundSession => ({ exe, description, volume, muted });
const app = (id: string, volume = 50, muted = false): MixerApp => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1), volume, muted });

describe("sound sessions from Windows", () => {
  it("makes one entry of a program's many sessions, as loud as the loudest", () => {
    assert.deepEqual(groupSessions([session("chrome", 40), session("Spotify", 30), session("chrome", 70, true), session("Chrome", 55)]), [
      { id: "chrome", name: "Chrome", volume: 70, muted: false },
      { id: "spotify", name: "Spotify", volume: 30, muted: false },
    ]);
  });

  it("calls a program muted only when all of its sessions are", () => {
    assert.equal(groupSessions([session("discord", 50, true), session("discord", 50, true)])[0]!.muted, true);
    assert.equal(groupSessions([session("discord", 50, true), session("discord", 50)])[0]!.muted, false);
  });

  it("puts Steam's two programs in one entry, and sets both", () => {
    assert.deepEqual(groupSessions([session("steamwebhelper", 60, false, "Steam Client WebHelper"), session("steam", 80)]), [
      { id: "steam", name: "Steam", volume: 80, muted: false },
    ]);
    assert.deepEqual(exesOf("steam"), ["steam", "steamwebhelper"]);
    assert.deepEqual(exesOf("cs2"), ["cs2"]);
  });

  it("names programs as people do: known names, then the file's own words, then the file name", () => {
    assert.equal(appName("cs2", "Counter-Strike 2"), "CS2");
    assert.equal(appName("obs64", "OBS Studio"), "OBS");
    assert.equal(appName("wallpaper64", "Wallpaper Engine"), "Wallpaper Engine");
    assert.equal(appName("notes", "Electron"), "Notes");
    assert.equal(appName("tool", "Runs in the background and keeps your drivers up to date"), "Tool");
    assert.equal(appName("game"), "Game");
    assert.equal(appName("constructor"), "Constructor");
  });

  it("is an empty list when nothing has sound open", () => assert.deepEqual(groupSessions([]), []));
});

describe("places in the mixer", () => {
  const order = (places: string[], ...ids: string[]) => keepPlaces(places, ids.map((id) => app(id))).apps.map((a) => a.id);

  it("sorts programs that come together by name, and keeps them there", () => {
    const first = keepPlaces([], [app("spotify"), app("chrome"), app("discord")]);
    assert.deepEqual(first.places, ["chrome", "discord", "spotify"]);
    assert.deepEqual(order(first.places, "discord", "spotify", "chrome"), ["chrome", "discord", "spotify"]);
  });

  it("puts new ones at the end, whatever they are called", () => {
    assert.deepEqual(order(["chrome", "spotify"], "aimlab", "spotify", "chrome"), ["chrome", "spotify", "aimlab"]);
  });

  it("gives a program its place back when it returns", () => {
    const { places } = keepPlaces(["chrome", "discord", "spotify"], [app("chrome"), app("spotify")]);
    assert.deepEqual(order(places, "spotify", "discord", "chrome"), ["chrome", "discord", "spotify"]);
  });
});

describe("MixerProvider", () => {
  let reads = 0;
  let apps: MixerApp[] | null = [];
  let fail: Error | null = null;
  const calls: string[] = [];
  const platform = {
    name: "fake",
    mixer: async () => {
      reads++;
      if (fail) throw fail;
      return apps && apps.map((a) => ({ ...a }));
    },
    setMixer: async (id: string, change: { volume?: number; muted?: boolean }) => {
      calls.push(`${id} ${JSON.stringify(change)}`);
      const target = apps?.find((a) => a.id === id);
      if (!target) throw new AppGoneError(id);
      Object.assign(target, change);
    },
  } as unknown as Platform;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1000);
      await settle();
    }
  };
  let store: StateStore;
  let provider: MixerProvider;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval", "Date"] });
    reads = 0;
    apps = [app("cs2", 78), app("spotify", 30), app("chrome", 60, true)];
    fail = null;
    calls.length = 0;
    store = new StateStore();
    provider = new MixerProvider(store, platform);
    provider.start();
  });
  afterEach(() => {
    provider.stop();
    mock.timers.reset();
  });

  it("reads nothing until a phone looks, and stops soon after it went away", async () => {
    await pass(10);
    assert.equal(reads, 0);
    assert.equal(store.get("mixer"), null);

    await provider.run({ type: "mixer", command: "watch" });
    await settle();
    assert.equal(reads, 1, "at once, not a second later");
    assert.deepEqual(store.get("mixer")!.apps.map((a) => a.id), ["chrome", "cs2", "spotify"]);
    await pass(30);
    assert.ok(reads >= 7 && reads <= 9, `${reads} reads after one look`);
    const done = reads;
    await pass(30);
    assert.equal(reads, done);
    assert.equal(provider.status(), "nobody is looking");
    assert.equal(store.get("mixer")!.apps.length, 3, "the last list waits for the next visit");
  });

  it("goes on for as long as the phone keeps asking, once a second", async () => {
    for (let i = 0; i < 10; i++) {
      await provider.run({ type: "mixer", command: "watch" });
      await pass(3);
    }
    assert.ok(reads >= 30 && reads <= 32, `${reads} reads in 30 seconds`);
  });

  it("stops with the last phone", async () => {
    await provider.run({ type: "mixer", command: "watch" });
    await settle();
    provider.stop();
    await pass(5);
    assert.equal(reads, 1);
  });

  it("sets a volume, unmutes with it, and says so at once", async () => {
    await provider.run({ type: "mixer", command: "set", app: "chrome", level: 45 });
    assert.deepEqual(calls, ['chrome {"volume":45,"muted":false}']);
    assert.deepEqual(store.get("mixer")!.apps[0], app("chrome", 45));
    await provider.run({ type: "mixer", command: "set", app: "chrome", level: 0 });
    assert.equal(calls[1], 'chrome {"volume":0}');
  });

  it("mutes and unmutes from what Windows says now", async () => {
    await provider.run({ type: "mixer", command: "toggleMute", app: "cs2" });
    apps!.find((a) => a.id === "cs2")!.muted = false; // someone unmuted it on the PC
    await provider.run({ type: "mixer", command: "toggleMute", app: "cs2" });
    assert.deepEqual(calls, ['cs2 {"muted":true}', 'cs2 {"muted":true}']);
    assert.equal(store.get("mixer")!.apps.find((a) => a.id === "cs2")!.muted, true);
  });

  it("names a program that is gone, and takes it off the list", async () => {
    await provider.run({ type: "mixer", command: "watch" });
    await settle();
    apps = [app("cs2")];
    await assert.rejects(provider.run({ type: "mixer", command: "set", app: "spotify", level: 20 }), /^Error: Spotify isn't using sound any more$/);
    assert.deepEqual(store.get("mixer")!.apps.map((a) => a.id), ["cs2"]);
    await assert.rejects(provider.run({ type: "mixer", command: "toggleMute", app: "spotify" }), /isn't using sound/);
  });

  it("keeps the last list through a hiccup, and lets go of it when reading keeps failing", async () => {
    await provider.run({ type: "mixer", command: "watch" });
    await settle();
    fail = new Error("Windows helper exited");
    await pass(2);
    assert.equal(store.get("mixer")!.apps.length, 3);
    assert.match(provider.status(), /failing: Windows helper exited/);
    await provider.run({ type: "mixer", command: "watch" });
    await pass(4);
    assert.equal(store.get("mixer"), null);
    fail = null;
    await pass(1);
    assert.equal(store.get("mixer")!.apps.length, 3);
  });

  it("says nothing where there is no mixer to read", async () => {
    apps = null;
    await provider.run({ type: "mixer", command: "watch" });
    await settle();
    assert.equal(store.get("mixer"), null);
  });
});

describe("mixer built-ins", () => {
  it("checks what the phone sends", () => {
    assert.deepEqual(resolveBuiltin("mixer.set", { app: "cs2", level: 45.4 }), { type: "mixer", command: "set", app: "cs2", level: 45 });
    assert.deepEqual(resolveBuiltin("mixer.toggleMute", { app: "cs2" }), { type: "mixer", command: "toggleMute", app: "cs2" });
    assert.deepEqual(resolveBuiltin("mic.set", { level: 88 }), { type: "mic", command: "set", level: 88 });
    assert.throws(() => resolveBuiltin("mixer.set", { app: "cs2", level: 101 }), /between 0 and 100/);
    assert.throws(() => resolveBuiltin("mixer.set", { level: 10 }), /"app"/);
    assert.throws(() => resolveBuiltin("mixer.toggleMute", { app: "x".repeat(201) }), /longer than/);
  });
});

describe("a finger on a strip", () => {
  it("moves the level by how far the finger went, not to where it is", () => {
    assert.equal(dragLevel(50, 38, 380), 60);
    assert.equal(dragLevel(50, -95, 380), 25);
    let level = 30;
    for (let i = 0; i < 40; i++) level = dragLevel(level, 0.5, 380); // a slow finger still gets there
    assert.ok(Math.abs(level - (30 + (20 / 380) * 100)) < 1e-9);
  });

  it("stops at the ends and turns around at once", () => {
    assert.equal(dragLevel(90, 380, 380), 100);
    assert.equal(dragLevel(dragLevel(90, 380, 380), -38, 380), 90);
    assert.equal(dragLevel(5, -380, 380), 0);
  });

  it("tells a drag from a swipe to the next page", () => {
    assert.equal(gesture(3, -5), "none");
    assert.equal(gesture(12, 4), "drag");
    assert.equal(gesture(-12, 4), "drag");
    assert.equal(gesture(4, 12), "swipe");
    assert.equal(gesture(9, 9), "swipe");
  });

  it("holds on to what you asked for until the PC agrees or has had its time", () => {
    const asked = { level: 70, muted: false, until: 1000 };
    assert.equal(settled({ level: 55, muted: false }, asked, 500), false, "an old answer");
    assert.equal(settled({ level: 70, muted: true }, asked, 500), false);
    assert.equal(settled({ level: 70, muted: false }, asked, 500), true);
    assert.equal(settled({ level: 55, muted: true }, asked, 1000), true, "the PC has the last word");
    assert.equal(settled({ level: 12, muted: true }, { muted: true, until: 1000 }, 500), true, "only what was asked counts");
  });
});

describe("the size of the strips", () => {
  const total = 791; // the page's room on a phone lying on its side
  const full = (total - 50) / 6;

  it("is the same for up to four programs, so nothing shifts as they come and go", () => {
    for (const n of [0, 1, 2, 3, 4]) {
      const s = stripSizes(total, n, 2, 10, 84);
      assert.equal(s.fixed, full);
      assert.ok(Math.abs(s.app - full) < 1e-9);
      assert.equal(s.scrolls, false);
    }
  });

  it("gets smaller for a fifth, then scrolls with half a strip in view", () => {
    const five = stripSizes(total, 5, 2, 10, 84);
    assert.equal(five.scrolls, false);
    assert.ok(five.app >= 84 && five.app < full);
    const room = total - 2 * (full + 10);
    for (const n of [7, 12]) {
      const s = stripSizes(total, n, 2, 10, 84);
      assert.equal(s.scrolls, true);
      assert.ok(s.app >= 84);
      const inView = room / (s.app + 10);
      assert.ok(inView % 1 > 0.35 && inView % 1 < 0.65, `${inView} strips in view`);
    }
  });

  it("uses the mic's room when there is no mic", () => assert.equal(stripSizes(total, 5, 1, 10, 84).app, full));

  it("knows what sort of program it is", () => {
    assert.deepEqual(["cs2", "discord", "spotify", "chrome", "steam", "obs64", "wallpaper64"].map(appKind), ["shooter", "talk", "music", "web", "game", "stream", "app"]);
  });
});

describe("the Windows helper", () => {
  // COM calls go by position. A method out of place crashes the helper on a real PC, and nothing here would show it.
  const source = readFileSync(join(import.meta.dirname, "../agent/platform/pshost.ps1"), "utf8");
  const HEADERS: Record<string, { iid: string; methods: string }> = {
    IAudioSessionManager2: {
      iid: "77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F",
      methods: "GetAudioSessionControl GetSimpleAudioVolume GetSessionEnumerator RegisterSessionNotification UnregisterSessionNotification RegisterDuckNotification UnregisterDuckNotification",
    },
    IAudioSessionEnumerator: { iid: "E2F5BB11-0570-40CA-ACDD-3AA01277DEE8", methods: "GetCount GetSession" },
    IAudioSessionControl2: {
      iid: "BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D",
      methods:
        "GetState GetDisplayName SetDisplayName GetIconPath SetIconPath GetGroupingParam SetGroupingParam RegisterAudioSessionNotification UnregisterAudioSessionNotification " +
        "GetSessionIdentifier GetSessionInstanceIdentifier GetProcessId IsSystemSoundsSession SetDuckingPreference",
    },
    ISimpleAudioVolume: { iid: "87CE5498-68D6-44E5-9215-6DA47EF883D8", methods: "SetMasterVolume GetMasterVolume SetMute GetMute" },
  };

  for (const [name, { iid, methods }] of Object.entries(HEADERS)) {
    it(`lists ${name} as Windows' headers do`, () => {
      const body = new RegExp(`Guid\\("${iid}"\\)[^\\n]*\\n  interface ${name} \\{\\n([^}]*)\\}`).exec(source)?.[1];
      assert.ok(body, "its id and name");
      assert.deepEqual([...body.matchAll(/^    \[PreserveSig\] int (\w+)\(/gm)].map((m) => m[1]), methods.split(" "));
      assert.equal(body.trim().split("\n").length, methods.split(" ").length, "every method keeps its HRESULT");
    });
  }

  it("is plain ASCII, which is all that Windows PowerShell reads right without a mark at the start", () => assert.match(source, /^[\x00-\x7f]*$/));

  it("doesn't take the agent along when it dies while being asked", { skip: process.platform === "win32" }, async (t) => {
    // Stops listening after the first question, and is gone a moment later.
    const bin = mkdtempSync(join(tmpdir(), "deskdeck-pshost-"));
    writeFileSync(join(bin, "powershell.exe"), "#!/bin/sh\necho '{\"ready\":true}'\nread line\nexec 0<&-\nsleep 0.2\nexit 1\n", { mode: 0o755 });
    const { PATH, SystemRoot } = process.env;
    Object.assign(process.env, { PATH: `${bin}:${PATH}`, SystemRoot: bin });
    const crashes: unknown[] = [];
    const crashed = (err: unknown) => void crashes.push(err);
    process.on("uncaughtException", crashed);
    const host = new PsHost();
    t.after(() => {
      host.stop();
      process.off("uncaughtException", crashed);
      process.env.PATH = PATH;
      if (SystemRoot === undefined) delete process.env.SystemRoot;
    });
    host.start();
    const answers: string[] = [];
    for (let i = 0; i < 12; i++) {
      host.request("mixer").catch((err: Error) => answers.push(err.message));
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.deepEqual(crashes, []);
    assert.equal(answers[0], "Windows helper exited");
  });

  it("never opens a program to find out whose sound it is", () => assert.doesNotMatch(source, /OpenProcess|GetProcessById|GetProcessesByName|Get-Process/));
});
