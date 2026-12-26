// The focus timer: how it runs on the PC, what it holds back (agents' questions, chat), how that goes together with a
// CS2 round, and what the phone makes of it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { ActionRegistry } from "../agent/actions.ts";
import { setQuiet } from "../agent/log.ts";
import { AgentsProvider } from "../agent/providers/agents.ts";
import { FocusProvider, MAX_MINUTES, OVER_MS, PAUSE_MS } from "../agent/providers/focus.ts";
import { KEEP_MS, MAX_MISSED, MissedProvider } from "../agent/providers/missed.ts";
import { CS2_OFF } from "../agent/show/cs2.ts";
import { StateStore } from "../agent/state.ts";
import { callers } from "../panel/src/agents.ts";
import { eachSecond, edgeDash, focusLine, focusTime } from "../panel/src/focus.ts";
import { Store } from "../panel/src/store.ts";
import type { ActionArgs, ChatMessage, FocusState, ShowState } from "../shared/protocol.ts";

setQuiet(true);

const START = 1_800_000_000_000;
const MIN = 60_000;
const TOKEN = "token-for-tests";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: START }));
afterEach(() => mock.timers.reset());

/** A PC with everything that has to do with focus. The clock and the timers are pretend and go together. */
const setup = (betweenRounds = true) => {
  const store = new StateStore();
  const focus = new FocusProvider(store);
  const agents = new AgentsProvider({ store, token: TOKEN, betweenRounds: () => betweenRounds });
  const missed = new MissedProvider(store);
  const actions = new ActionRegistry({ deck: () => ({ actions: {} }), focus, missed, agents } as never);
  const chat: ChatMessage[] = [];
  return {
    store,
    focus,
    actions,
    pass: (ms: number) => mock.timers.tick(ms),
    run: (command: string, args?: ActionArgs) => actions.run(`focus.${command}`, args),
    state: () => store.get("focus"),
    round: (playing: boolean) => store.set("show", { cs2: { ...CS2_OFF, status: "match", playing } } as ShowState),
    ask: () => {
      for (const event of ["ask", "waiting"]) agents.receive({ token: TOKEN, session: "s1", name: "deskdeck", who: "main", event, what: "Run npm test", at: Date.now() });
    },
    /** Those that call for you on the phone. */
    calling: () => callers(store.get("agents")).map((s) => s.name),
    say: (id: string, extra: Partial<ChatMessage> = {}) => {
      chat.push({ id, platform: "twitch", kind: "message", author: "a", color: null, text: "hi", at: Date.now(), role: null, paid: null, first: false, mention: true, ...extra });
      store.set("chat", { sources: [], messages: chat.slice(-60) });
    },
    missed: () => store.get("missed")!,
    ids: () => store.get("missed")!.messages.map((m) => m.id),
  };
};

describe("the focus timer", () => {
  it("runs to its end, says so, and goes away by itself", async () => {
    const t = setup();
    assert.equal(t.state(), null);
    await t.run("start", { minutes: 25 });
    assert.deepEqual(t.state(), { total: 1500, endsAt: START + 25 * MIN, left: 0, over: false });
    t.pass(25 * MIN - 1);
    assert.equal(t.state()?.over, false);
    t.pass(1);
    assert.deepEqual(t.state(), { total: 1500, endsAt: null, left: 0, over: true });
    t.pass(OVER_MS - 1);
    assert.equal(t.state()?.over, true);
    t.pass(1);
    assert.equal(t.state(), null);
  });

  it("keeps what is left over a pause, however often", async () => {
    const t = setup();
    await t.run("start", { minutes: 15 });
    t.pass(5 * MIN);
    await t.run("pause");
    assert.deepEqual(t.state(), { total: 900, endsAt: null, left: 600, over: false });
    t.pass(30 * MIN);
    await t.run("pause");
    assert.equal(t.state()?.left, 600, "a second phone pausing it too changes nothing");
    await t.run("resume");
    assert.equal(t.state()?.endsAt, Date.now() + 10 * MIN);
    t.pass(1500);
    await t.run("pause");
    await t.run("resume");
    await t.run("resume");
    assert.equal(t.state()?.endsAt, Date.now() + 10 * MIN - 1500, "no part of a second gets lost");
    t.pass(10 * MIN);
    assert.equal(t.state()?.over, true);
  });

  it("ends a pause nobody comes back from", async () => {
    const t = setup();
    await t.run("start", { minutes: 15 });
    await t.run("pause");
    t.pass(PAUSE_MS);
    assert.equal(t.state(), null);
  });

  it("takes more time while it runs, while it is paused and just after the end, up to a limit", async () => {
    const t = setup();
    await t.run("start", { minutes: 15 });
    t.pass(MIN);
    await t.run("add", { minutes: 5 });
    assert.deepEqual(t.state(), { total: 1200, endsAt: START + 20 * MIN, left: 0, over: false });
    t.pass(9 * MIN);
    await t.run("pause");
    await t.run("add", { minutes: 5 });
    assert.deepEqual(t.state(), { total: 1500, endsAt: null, left: 900, over: false });
    await t.run("resume");
    t.pass(15 * MIN);
    assert.equal(t.state()?.over, true);
    await t.run("add", { minutes: 5 });
    assert.deepEqual(t.state(), { total: 1800, endsAt: Date.now() + 5 * MIN, left: 0, over: false });
    await t.run("add", { minutes: 240 });
    await t.run("add", { minutes: 240 });
    assert.deepEqual(t.state(), { total: MAX_MINUTES * 60, endsAt: Date.now() + MAX_MINUTES * MIN, left: 0, over: false });
  });

  it("ends at once and leaves nothing to look at", async () => {
    const t = setup();
    await t.run("start", { minutes: 25 });
    await t.run("end");
    assert.equal(t.state(), null);
    t.pass(60 * MIN);
    assert.equal(t.state(), null, "no timer left behind");
    await t.run("end");
  });

  it("starts anew over whatever is there, and closing only closes what is over", async () => {
    const t = setup();
    await t.run("start", { minutes: 25 });
    t.pass(5 * MIN);
    await t.run("start", { minutes: 50 });
    t.pass(49 * MIN);
    assert.equal(t.state()?.over, false, "the first one's end is forgotten");
    t.pass(MIN);
    assert.equal(t.state()?.over, true);
    await t.run("start", { minutes: 50 });
    await t.run("close");
    assert.equal(t.state()?.endsAt, Date.now() + 50 * MIN, "another phone closed the one before");
    t.pass(50 * MIN);
    await t.run("close");
    assert.equal(t.state(), null);
  });

  it("runs on with no phone there, and notices an end it slept through", async () => {
    const t = setup();
    await t.run("start", { minutes: 15 });
    t.focus.stop();
    mock.timers.setTime(START + 20 * MIN); // the clock went on, the PC's timers did not
    t.focus.start();
    assert.equal(t.state()?.over, true);
  });

  it("refuses what makes no sense", async () => {
    const t = setup();
    for (const args of [{}, { minutes: 0 }, { minutes: 9999 }, { minutes: "25" }, { minutes: NaN }]) {
      await assert.rejects(() => t.run("start", args as ActionArgs), /minutes/);
    }
    for (const command of ["pause", "resume"]) await assert.rejects(() => t.run(command), /no focus timer/);
    await assert.rejects(() => t.run("explode"), /unknown built-in/);
    assert.equal(t.state(), null);
  });
});

describe("what waits while you focus", () => {
  it("holds agents' questions while it runs, not while it is paused, whatever the setting for rounds says", async () => {
    for (const betweenRounds of [true, false]) {
      const t = setup(betweenRounds);
      await t.run("start", { minutes: 25 });
      t.ask();
      assert.deepEqual(t.calling(), []);
      await t.run("pause");
      assert.deepEqual(t.calling(), ["deskdeck"]);
      await t.run("resume");
      assert.deepEqual(t.calling(), []);
      t.pass(25 * MIN);
      assert.deepEqual(t.calling(), ["deskdeck"], "it is over, even if you haven't closed it");
    }
  });

  it("stays quiet as long as the timer or the round says so", async () => {
    const t = setup();
    t.round(true);
    await t.run("start", { minutes: 15 });
    t.ask();
    t.round(false);
    assert.deepEqual(t.calling(), [], "out of the round, but still in focus");
    t.round(true);
    await t.run("end");
    assert.deepEqual(t.calling(), [], "the timer ended in the middle of a round");
    t.round(false);
    assert.deepEqual(t.calling(), ["deskdeck"]);
  });

  it("keeps chat for afterwards, over pauses, until you say you've read it", async () => {
    const t = setup();
    t.say("before");
    await t.run("start", { minutes: 25 });
    t.say("one");
    t.say("talk", { mention: false });
    await t.run("pause");
    t.say("two");
    assert.deepEqual(t.missed(), { from: "focus", messages: [], total: 0 });
    await t.run("resume");
    t.pass(25 * MIN);
    assert.equal(t.missed().from, "focus");
    assert.deepEqual(t.ids(), ["one", "two"], "there under \"25 minutes done\"");
    t.pass(OVER_MS + 2 * KEEP_MS);
    assert.deepEqual(t.ids(), ["one", "two"], "it doesn't go by itself");
    await t.actions.run("missed.seen");
    assert.deepEqual(t.ids(), []);
  });

  it("goes when a round starts, but not before you could see it", async () => {
    const t = setup();
    await t.run("start", { minutes: 15 });
    t.say("one");
    t.pass(15 * MIN);
    t.round(true);
    t.say("in the round");
    t.round(false);
    assert.deepEqual(t.ids(), ["one", "in the round"], "\"15 minutes done\" still covers the list");
    await t.run("close");
    t.round(true);
    t.round(false);
    assert.deepEqual(t.missed(), { from: "round", messages: [], total: 0 });
  });

  it("loses nothing and counts nothing twice when rounds and focus overlap", async () => {
    const t = setup();
    t.round(true);
    t.say("round 1");
    await t.run("start", { minutes: 15 });
    t.say("both");
    t.round(false);
    t.say("between");
    t.round(true);
    t.say("round 2");
    assert.equal(t.missed().total, 0);
    await t.run("end");
    assert.equal(t.missed().total, 0, "still alive in the round");
    t.say("round 2, after focus");
    t.round(false);
    assert.deepEqual(t.missed().messages.map((m) => m.id), ["round 1", "both", "between", "round 2", "round 2, after focus"]);
    assert.deepEqual([t.missed().from, t.missed().total], ["focus", 5]);
  });

  it("takes a list you haven't read into the next timer", async () => {
    const t = setup();
    t.round(true);
    t.say("from the round");
    t.round(false);
    assert.equal(t.missed().from, "round");
    await t.run("start", { minutes: 15 });
    t.pass(15 * MIN);
    await t.run("start", { minutes: 15 });
    t.say("from the second timer");
    t.pass(15 * MIN);
    assert.deepEqual(t.ids(), ["from the round", "from the second timer"]);
  });

  it("counts a line once when a chat connects again and brings its last ones along", async () => {
    const t = setup();
    await t.run("start", { minutes: 50 });
    t.say("raid", { kind: "event" });
    for (let i = 0; i < 100; i++) t.say(`${i}`);
    t.say("raid", { kind: "event", at: START });
    await t.run("end");
    assert.equal(t.missed().total, 101);
    assert.equal(t.missed().messages.length, MAX_MISSED);
  });
});

describe("the focus timer on the phone", () => {
  const running = (left: number, total = 1500): FocusState => ({ total, endsAt: Date.now() + left * 1000, left: 0, over: false });

  it("writes the time so that nothing moves when ten minutes become nine", () => {
    assert.deepEqual([1500, 600, 599, 42, 0, 6240].map(focusTime), ["25:00", "10:00", "09:59", "00:42", "00:00", "104:00"]);
  });

  it("counts every second once, by the PC's clock, and stops with its view", () => {
    const store = new Store();
    store.ahead = 7000; // the phone's clock
    const node = { isConnected: true };
    const seen: number[] = [];
    store.set("focus", { total: 60, endsAt: Date.now() - store.ahead + 10_300, left: 0, over: false });
    store.subscribe("focus", eachSecond(store, node, (_f, left) => seen.push(left)));
    for (let i = 0; i < 25; i++) mock.timers.tick(100);
    assert.deepEqual(seen, [11, 10, 9, 8]);
    store.set("focus", { total: 60, endsAt: null, left: 8, over: false });
    mock.timers.tick(5000);
    assert.deepEqual(seen, [11, 10, 9, 8, 8], "nothing to count while it is paused");
    store.set("focus", { total: 60, endsAt: Date.now() - store.ahead + 8000, left: 0, over: false });
    node.isConnected = false;
    mock.timers.tick(5000);
    assert.equal(seen.length, 6);
  });

  it("only promises what is true", () => {
    const store = new Store();
    const source = { platform: "twitch", channel: "x", detail: null } as const;
    const session = { id: "1", name: "deskdeck", state: "working", what: null, since: 0, seen: false } as const;
    store.set("focus", running(1100));
    assert.equal(focusLine(store), "", "nothing is linked");
    store.set("chat", { sources: [{ ...source, status: "error" }], messages: [] });
    assert.equal(focusLine(store), "");
    store.set("chat", { sources: [{ ...source, status: "live" }], messages: [] });
    assert.equal(focusLine(store), "Chat waits until it ends");
    store.set("agents", { sessions: [session], quiet: true });
    assert.equal(focusLine(store), "Agents and chat wait until it ends");
    store.set("focus", { total: 1500, endsAt: null, left: 600, over: false });
    assert.equal(focusLine(store), "Agents wait until you're out of the round");
    store.set("agents", { sessions: [session], quiet: false });
    assert.equal(focusLine(store), "Agents can reach you while it is paused");
    store.set("focus", { total: 1500, endsAt: null, left: 0, over: true });
    assert.equal(focusLine(store), "");
    store.set("missed", { from: "focus", messages: [], total: 1 });
    assert.equal(focusLine(store), "1 chat message waited for you");
  });

  it("draws the line all round at the start, and to the top in the middle at the end", () => {
    const [w, h, r] = [911, 408, 20];
    const full = edgeDash(w, h, r, 1);
    assert.equal(full.line, full.around);
    const half = edgeDash(w, h, r, 0.5);
    assert.ok(Math.abs(half.line - half.around / 2) <= 2);
    // Where the line ends, counted from the start of the top side.
    for (const left of [1, 0.73, 0.5, 0.01]) {
      const { line, offset } = edgeDash(w, h, r, left);
      assert.equal(line - offset, w / 2 - r);
    }
    assert.equal(edgeDash(w, h, r, 0).line, 0);
  });
});
