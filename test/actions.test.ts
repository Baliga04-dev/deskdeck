import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Deck } from "../shared/deck.ts";
import { ActionRegistry } from "../agent/actions.ts";
import { validateDeck } from "../agent/config.ts";
import { setQuiet } from "../agent/log.ts";
import type { Platform } from "../agent/platform/types.ts";
import type { ObsControl } from "../agent/providers/obs.ts";
import type { TigaControl } from "../agent/providers/tiga.ts";

setQuiet(true);

function fakes() {
  const calls: string[] = [];
  const platform: Platform = {
    name: "fake",
    start() {},
    stop() {},
    launch: async (path, args) => void calls.push(`launch ${path} ${args.join(" ")}`.trim()),
    openUrl: async (url) => void calls.push(`url ${url}`),
    sendKeys: async (vks) => void calls.push(`keys ${vks.join(",")}`),
    media: async (c) => void calls.push(`media ${c}`),
    volume: async (c, v) => void calls.push(`volume ${c}${v === undefined ? "" : " " + v}`),
    mic: async (c) => void calls.push(`mic ${c}`),
    power: async (c) => void calls.push(`platform-power ${c}`),
    copyText: async (text) => void calls.push(`copy ${text}`),
    artwork: async () => null,
    snapshot: async () => null,
  };
  const obs: ObsControl = { run: async (c, o) => void calls.push(`obs ${c}${o.scene ? " " + o.scene : ""}${o.input ? " " + o.input : ""}`) };
  const power = { run: async (c: string) => void calls.push(`power ${c}`) };
  const tiga: TigaControl = { run: async (d) => void calls.push(`tiga ${d.command}${d.text ? " " + d.text : ""}${d.id ? " #" + d.id : ""}`) };
  return { calls, platform, obs, power, tiga };
}

function deckWith(actions: Record<string, unknown>): Deck {
  const { deck, errors } = validateDeck({ actions, pages: [{ id: "p", columns: 1, rows: 1, widgets: [] }] });
  assert.deepEqual(errors, []);
  return deck!;
}

describe("ActionRegistry", () => {
  it("runs configured actions by name", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const deck = deckWith({
      yt: { type: "url", url: "https://youtube.com" },
      tm: { type: "keys", combo: "ctrl+shift+esc" },
      np: { type: "launch", path: "notepad.exe", args: ["a.txt"] },
    });
    const registry = new ActionRegistry({ platform, obs, power, tiga, deck: () => deck });
    await registry.run("yt");
    await registry.run("tm");
    await registry.run("np");
    assert.deepEqual(calls, ["url https://youtube.com", "keys 17,16,27", "launch notepad.exe a.txt"]);
  });

  it("runs built-ins with arguments", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const registry = new ActionRegistry({ platform, obs, power, tiga, deck: () => deckWith({}) });
    await registry.run("obs.setScene", { scene: "BRB" });
    await registry.run("obs.toggleMute", { input: "Mic/Aux" });
    await registry.run("volume.set", { level: 25 });
    await registry.run("volume.up");
    await registry.run("media.playpause");
    assert.deepEqual(calls, ["obs setScene BRB", "obs toggleMute Mic/Aux", "volume set 25", "volume up", "media playpause"]);
  });

  it("runs sequences in order", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const deck = deckWith({
      "mic-off": { type: "mic", command: "mute" },
      brb: { type: "sequence", steps: ["mic-off", "obs.saveReplay"], delayMs: 1 },
    });
    await new ActionRegistry({ platform, obs, power, tiga, deck: () => deck }).run("brb");
    assert.deepEqual(calls, ["mic mute", "obs saveReplay"]);
  });

  it("refuses unknown names and never treats input as a command", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const registry = new ActionRegistry({ platform, obs, power, tiga, deck: () => deckWith({}) });
    await assert.rejects(registry.run("calc.exe"), /unknown built-in/);
    await assert.rejects(registry.run("__proto__"), /no action named/);
    await assert.rejects(registry.run("constructor"), /no action named/);
    await assert.rejects(registry.run("shell.run", { cmd: "whoami" }), /unknown built-in/);
    assert.deepEqual(calls, []);
  });

  it("explains when OBS control or Tiga is off", async () => {
    const { platform, power } = fakes();
    const registry = new ActionRegistry({ platform, obs: null, power, tiga: null, deck: () => deckWith({}) });
    await assert.rejects(registry.run("obs.toggleStream"), /OBS control is turned off/);
    await assert.rejects(registry.run("tiga.ask", { text: "hi" }), /Tiga is turned off/);
  });

  it("routes power built-ins and configured power actions to the power control", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const deck = deckWith({ off: { type: "power", command: "shutdown" } });
    const registry = new ActionRegistry({ platform, obs, power, tiga, deck: () => deck });
    await registry.run("power.lock");
    await registry.run("power.cancel");
    await registry.run("off");
    assert.deepEqual(calls, ["power lock", "power cancel", "power shutdown"]);
    await assert.rejects(registry.run("power.format"), /unknown built-in/);
  });

  it("sends Tiga commands with checked text and ids", async () => {
    const { calls, platform, obs, power, tiga } = fakes();
    const deck = deckWith({ brief: { type: "tiga", text: "good morning" }, hush: { type: "tiga", command: "pause" } });
    const registry = new ActionRegistry({ platform, obs, power, tiga, deck: () => deck });
    await registry.run("brief");
    await registry.run("hush");
    await registry.run("tiga.ask", { text: "  who is waiting on me  " });
    await registry.run("tiga.confirm", { id: "a1b2" });
    await registry.run("tiga.reminderDone", { id: 7 });
    assert.deepEqual(calls, ["tiga ask good morning", "tiga pause", "tiga ask who is waiting on me", "tiga confirm #a1b2", "tiga reminderDone #7"]);
    await assert.rejects(registry.run("tiga.ask", { text: "x".repeat(501) }), /longer than 500/);
    await assert.rejects(registry.run("tiga.confirm", { id: "../../api/chat" }), /not a valid id/);
    await assert.rejects(registry.run("tiga.ask", {}), /needs a "text"/);
  });
});
