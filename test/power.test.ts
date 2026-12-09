import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setQuiet } from "../agent/log.ts";
import { PowerControl, type PowerTimers } from "../agent/power.ts";
import type { Platform } from "../agent/platform/types.ts";
import { StateStore } from "../agent/state.ts";

setQuiet(true);

/** Timers the test moves by hand: `tick()` is one second passing. */
function manualTimers() {
  let fn: (() => void) | null = null;
  const timers: PowerTimers = {
    setInterval: (f) => ((fn = f), 1),
    clearInterval: () => void (fn = null),
  };
  return { timers, tick: () => fn?.(), running: () => fn !== null };
}

function setup(grace = 3, fail = false) {
  const store = new StateStore();
  const done: string[] = [];
  const platform = {
    power: async (c: string) => {
      if (fail) throw new Error("The request is not supported.(50)");
      done.push(c);
    },
  } as unknown as Platform;
  const clock = manualTimers();
  const power = new PowerControl(store, () => platform, () => grace, clock.timers);
  return { store, done, power, ...clock };
}

describe("PowerControl", () => {
  it("locks, sleeps and turns the screen off at once", async () => {
    const { done, power, store } = setup();
    await power.run("lock");
    await power.run("sleep");
    await power.run("screenOff");
    assert.deepEqual(done, ["lock", "sleep", "screenOff"]);
    assert.deepEqual(store.get("power"), { pending: null, error: null });
  });

  it("counts down before shutting down, then shuts down", async () => {
    const { done, power, store, tick, running } = setup(3);
    await power.run("shutdown");
    assert.deepEqual(store.get("power")?.pending, { command: "shutdown", secondsLeft: 3 });
    tick();
    tick();
    assert.equal(store.get("power")?.pending?.secondsLeft, 1);
    assert.deepEqual(done, []);
    tick();
    await Promise.resolve();
    assert.deepEqual(done, ["shutdown"]);
    assert.equal(store.get("power")?.pending, null);
    assert.equal(running(), false);
  });

  it("cancel stops the countdown and nothing happens", async () => {
    const { done, power, store, tick, running } = setup(3);
    await power.run("restart");
    tick();
    await power.run("cancel");
    assert.equal(running(), false);
    assert.equal(store.get("power")?.pending, null);
    for (let i = 0; i < 5; i++) tick();
    assert.deepEqual(done, []);
  });

  it("a second press replaces the countdown", async () => {
    const { power, store } = setup(5);
    await power.run("shutdown");
    await power.run("restart");
    assert.deepEqual(store.get("power")?.pending, { command: "restart", secondsLeft: 5 });
  });

  it("with no grace period it goes straight away", async () => {
    const { done, power } = setup(0);
    await power.run("signout");
    assert.deepEqual(done, ["signout"]);
  });

  it("reports failures to the phone", async () => {
    const { power, store, tick } = setup(1, true);
    await assert.rejects(power.run("lock"), /not supported/);
    assert.match(store.get("power")?.error ?? "", /not supported/);
    await power.run("hibernate"); // the countdown starts fine; the failure comes when it runs
    tick();
    await new Promise((r) => setImmediate(r));
    assert.match(store.get("power")?.error ?? "", /not supported/);
  });
});
