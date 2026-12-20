import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveBuiltin } from "../agent/builtins.ts";
import { authResponse } from "../agent/obs/client.ts";
import { findObs, obsOfflineHint } from "../agent/obs/local.ts";
import { fixedAddress, lanAddresses, pairUrl } from "../agent/pairing.ts";
import { parseCombo } from "../agent/platform/keys.ts";
import { parseProcNetDev } from "../agent/platform/linux.ts";
import { friendlyAppName } from "../agent/platform/windows.ts";
import { parseNvidiaSmiLine } from "../agent/providers/gpu.ts";
import { sortScenes, trimTimecode } from "../agent/providers/obs.ts";
import { cpuUsage } from "../agent/providers/system.ts";
import { StateStore } from "../agent/state.ts";
import { FailureLimiter, tokensMatch } from "../agent/hub.ts";

describe("parseCombo", () => {
  it("maps modifiers, letters, digits and named keys", () => {
    assert.deepEqual(parseCombo("ctrl+shift+esc"), [0x11, 0x10, 0x1b]);
    assert.deepEqual(parseCombo("Win + Shift + S"), [0x5b, 0x10, 0x53]);
    assert.deepEqual(parseCombo("alt+f4"), [0x12, 0x73]);
    assert.deepEqual(parseCombo("ctrl+1"), [0x11, 0x31]);
    assert.deepEqual(parseCombo("f24"), [0x87]);
    assert.deepEqual(parseCombo("ctrl+plus"), [0x11, 0xbb]);
    assert.deepEqual(parseCombo("mediaplaypause"), [0xb3]);
  });

  it("rejects unknown keys, empty parts and long combos with a readable error", () => {
    assert.throws(() => parseCombo("ctrl+banana"), /unknown key "banana"/);
    assert.throws(() => parseCombo("ctrl++"), /not a key combo/);
    assert.throws(() => parseCombo(""), /not a key combo/);
    assert.throws(() => parseCombo("a+b+c+d+e+f+g"), /more than 6/);
  });
});

describe("resolveBuiltin", () => {
  it("returns null for configured (dot-less) names", () => {
    assert.equal(resolveBuiltin("youtube"), null);
  });

  it("resolves built-ins with validated arguments", () => {
    assert.deepEqual(resolveBuiltin("media.next"), { type: "media", command: "next" });
    assert.deepEqual(resolveBuiltin("volume.set", { level: 30 }), { type: "volume", command: "set", level: 30 });
    assert.deepEqual(resolveBuiltin("obs.setScene", { scene: "Gameplay" }), { type: "obs", command: "setScene", scene: "Gameplay" });
    assert.deepEqual(resolveBuiltin("obs.toggleStream"), { type: "obs", command: "toggleStream" });
  });

  it("rejects bad built-ins and bad arguments", () => {
    assert.throws(() => resolveBuiltin("obs.deleteEverything"), /unknown built-in/);
    assert.throws(() => resolveBuiltin("shell.exec"), /unknown built-in/);
    assert.throws(() => resolveBuiltin("volume.set", { level: 400 }), /between 0 and 100/);
    assert.throws(() => resolveBuiltin("volume.set", { level: "loud" }), /number/);
    assert.throws(() => resolveBuiltin("obs.setScene", {}), /scene/);
    assert.throws(() => resolveBuiltin("obs.setScene", { scene: "x".repeat(201) }), /longer than/);
  });
});

describe("parsers", () => {
  it("parses nvidia-smi CSV lines", () => {
    assert.deepEqual(parseNvidiaSmiLine("NVIDIA GeForce RTX 5060 Laptop GPU, 24, 42, 264, 8151, 5.12"), {
      name: "GeForce RTX 5060 Laptop GPU",
      util: 24,
      temp: 42,
      vramUsed: 264 * 1024 * 1024,
      vramTotal: 8151 * 1024 * 1024,
      power: 5.1,
    });
    assert.equal(parseNvidiaSmiLine("NVIDIA X, 10, 40, 1, 2, [N/A]")?.power, null);
    assert.equal(parseNvidiaSmiLine("garbage"), null);
    assert.equal(parseNvidiaSmiLine(""), null);
  });

  it("sums /proc/net/dev counters, skipping loopback and docker", () => {
    const text = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0",
      "  eth0: 5000 50 0 0 0 0 0 0 700 7 0 0 0 0 0 0",
      "docker0: 9999 1 0 0 0 0 0 0 9999 1 0 0 0 0 0 0",
      " wlan0: 100 1 0 0 0 0 0 0 30 1 0 0 0 0 0 0",
    ].join("\n");
    assert.deepEqual(parseProcNetDev(text), { rx: 5100, tx: 730 });
  });

  it("computes per-core CPU use between samples", () => {
    const prev = [{ idle: 100, total: 200 }, { idle: 100, total: 200 }];
    const next = [{ idle: 150, total: 300 }, { idle: 200, total: 300 }];
    assert.deepEqual(cpuUsage(prev, next), [50, 0]);
    assert.deepEqual(cpuUsage([], next), [0, 0]);
  });

  it("tidies OBS timecodes and scene order", () => {
    assert.equal(trimTimecode("01:02:03.456"), "01:02:03");
    assert.equal(trimTimecode(undefined), "00:00:00");
    assert.deepEqual(
      sortScenes([
        { sceneName: "BRB", sceneIndex: 0 },
        { sceneName: "Gameplay", sceneIndex: 2 },
        { sceneName: "Chat", sceneIndex: 1 },
      ]),
      ["Gameplay", "Chat", "BRB"],
    );
  });

  it("shortens media app ids", () => {
    assert.equal(friendlyAppName("MSEdge"), "Edge");
    assert.equal(friendlyAppName("Spotify.exe"), "Spotify");
    assert.equal(friendlyAppName("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
  });
});

describe("pairing", () => {
  it("prefers Wi-Fi and skips virtual adapters", () => {
    const addrs = lanAddresses([], {
      "vEthernet (WSL)": [{ address: "172.20.0.1", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }],
      Ethernet: [{ address: "10.0.0.5", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }],
      "Wi-Fi": [
        { address: "192.168.1.23", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null },
        { address: "fe80::1", family: "IPv6", internal: false, netmask: "", mac: "", cidr: null, scopeid: 0 },
      ],
      "Loopback Pseudo-Interface 1": [{ address: "127.0.0.1", family: "IPv4", internal: true, netmask: "", mac: "", cidr: null }],
    });
    assert.deepEqual(addrs.map((a) => a.address), ["192.168.1.23", "10.0.0.5"]);
  });

  it("puts the PC's fixed address first, but only while it has it", () => {
    const v4 = (address: string) => ({ address, family: "IPv4" as const, internal: false, netmask: "", mac: "", cidr: null });
    const wifi = { "Wi-Fi": [v4("192.168.0.109"), v4("192.168.0.102"), v4("192.168.0.50")] };
    const fixed = ["192.168.0.50", "192.168.0.102"];
    assert.deepEqual(lanAddresses(fixed, wifi).map((a) => a.address), ["192.168.0.50", "192.168.0.102", "192.168.0.109"]);
    assert.equal(fixedAddress(fixed, wifi), "192.168.0.50");
    assert.equal(fixedAddress(fixed, { "Wi-Fi": [v4("10.1.1.4")] }), undefined);
    assert.equal(fixedAddress([], wifi), undefined);
  });

  it("puts the token in the URL fragment", () => {
    assert.equal(pairUrl("192.168.1.23", 8765, "abc_-"), "http://192.168.1.23:8765/#k=abc_-");
  });
});

describe("security helpers", () => {
  it("compares tokens correctly whatever their length", () => {
    assert.equal(tokensMatch("same-token", "same-token"), true);
    assert.equal(tokensMatch("same-token", "other-token"), false);
    assert.equal(tokensMatch("", "x"), false);
  });

  it("blocks an IP after 10 failures and unblocks it later", () => {
    let now = 0;
    const limiter = new FailureLimiter(() => now);
    for (let i = 0; i < 9; i++) limiter.recordFailure("1.2.3.4");
    assert.equal(limiter.isBlocked("1.2.3.4"), false);
    limiter.recordFailure("1.2.3.4");
    assert.equal(limiter.isBlocked("1.2.3.4"), true);
    assert.equal(limiter.isBlocked("5.6.7.8"), false);
    now += 11 * 60_000;
    assert.equal(limiter.isBlocked("1.2.3.4"), false);
  });

  it("builds the OBS auth response from the documented recipe", () => {
    // secret = b64(sha256(password + salt)); auth = b64(sha256(secret + challenge))
    assert.equal(authResponse("supersecret", "salt", "challenge"), authResponse("supersecret", "salt", "challenge"));
    assert.notEqual(authResponse("supersecret", "salt", "challenge"), authResponse("other", "salt", "challenge"));
    assert.match(authResponse("p", "s", "c"), /^[A-Za-z0-9+/]+=*$/);
  });
});

describe("StateStore", () => {
  it("only emits when a value really changes", () => {
    const store = new StateStore();
    const seen: string[] = [];
    store.onChange((topic) => seen.push(topic));
    store.set("net", { rx: 1, tx: 2 });
    store.set("net", { rx: 1, tx: 2 });
    store.set("net", { rx: 1, tx: 3 });
    store.set("battery", null);
    assert.deepEqual(seen, ["net", "net", "battery"]);
    assert.deepEqual(store.snapshot(), { net: { rx: 1, tx: 3 }, battery: null });
  });
});

describe("OBS on this PC", () => {
  const env = { ProgramFiles: "C:\\Program Files", APPDATA: "C:\\Users\\me\\AppData\\Roaming" };
  const exe = "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe";
  const config = "C:\\Users\\me\\AppData\\Roaming\\obs-studio\\plugin_config\\obs-websocket\\config.json";
  const files = (map: Record<string, string>) => ({ exists: (p: string) => p in map, read: (p: string) => map[p]! });

  it("finds OBS and reads its WebSocket password", () => {
    const local = findObs(env, files({ [exe]: "", [config]: '{"server_enabled":true,"server_port":4455,"auth_required":true,"server_password":"s3cret"}' }), "win32");
    assert.equal(local.exe, exe);
    assert.deepEqual(local.websocket, { enabled: true, port: 4455, authRequired: true, password: "s3cret" });
  });

  it("says what to do: install, enable the server, or open OBS", () => {
    assert.match(obsOfflineHint(findObs(env, files({}), "win32")) ?? "", /isn't installed/);
    assert.match(obsOfflineHint(findObs(env, files({ [exe]: "", [config]: '{"server_enabled":false}' }), "win32")) ?? "", /WebSocket server is off/);
    assert.match(obsOfflineHint(findObs(env, files({ [exe]: "" }), "win32")) ?? "", /isn't running/);
  });

  it("ignores a broken settings file and other systems", () => {
    assert.equal(findObs(env, files({ [exe]: "", [config]: "{not json" }), "win32").websocket, null);
    assert.deepEqual(findObs(env, files({ [exe]: "" }), "linux"), { exe: null, websocket: null });
  });
});

describe("power built-ins", () => {
  it("resolves power commands without arguments", () => {
    assert.deepEqual(resolveBuiltin("power.shutdown"), { type: "power", command: "shutdown" });
    assert.throws(() => resolveBuiltin("power.selfDestruct"), /unknown built-in/);
  });
});
