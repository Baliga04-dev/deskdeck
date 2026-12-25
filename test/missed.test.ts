// What you missed: the chat worth coming back to from while you were alive in a round, and the song's progress line.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { ActionRegistry } from "../agent/actions.ts";
import { readTimeline } from "../agent/platform/windows.ts";
import { KEEP_MS, MAX_MISSED, MissedProvider } from "../agent/providers/missed.ts";
import { CS2_OFF } from "../agent/show/cs2.ts";
import { StateStore } from "../agent/state.ts";
import { songPosition, songTime } from "../panel/src/song.ts";
import { pick, worth } from "../shared/missed.ts";
import type { ChatMessage, ShowState } from "../shared/protocol.ts";

const START = 1_000_000;
const message = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  platform: "twitch",
  kind: "message",
  author: "someone",
  color: null,
  text: "hello",
  at: START,
  role: null,
  paid: null,
  first: false,
  mention: false,
  ...extra,
});

describe("what you missed", () => {
  const setup = () => {
    const store = new StateStore();
    let now = START;
    const provider = new MissedProvider(store, () => now);
    const chat: ChatMessage[] = [];
    return {
      store,
      provider,
      tick: (ms: number) => (now += ms),
      round: (playing: boolean) => store.set("show", { cs2: { ...CS2_OFF, status: "match", playing } } as ShowState),
      say: (id: string, extra: Partial<ChatMessage> = {}) => {
        chat.push(message(id, { at: now, ...extra }));
        store.set("chat", { sources: [], messages: chat.slice(-60) });
      },
      ids: () => store.get("missed")!.messages.map((m) => m.id),
    };
  };

  it("keeps quiet while you are alive, and shows what was for you once you are out", () => {
    const t = setup();
    t.say("before", { mention: true });
    t.round(true);
    t.say("talk");
    t.say("mention", { mention: true });
    t.say("paid", { paid: "₹100" });
    t.say("mine", { role: "owner", paid: "100 bits" });
    t.say("first", { first: true });
    t.say("raid", { kind: "event" });
    assert.deepEqual(t.store.get("missed"), { from: "round", messages: [], total: 0 });
    t.round(false);
    assert.deepEqual(t.ids(), ["mention", "paid", "first", "raid"]);
    t.tick(1000);
    t.say("after", { mention: true });
    assert.deepEqual(t.ids(), ["mention", "paid", "first", "raid"], "you were there for that one");
    t.round(true);
    assert.deepEqual(t.ids(), [], "the next round");
    t.round(false);
    assert.deepEqual(t.ids(), []);
  });

  it("still takes what was said before you died and arrives a little later", () => {
    const t = setup();
    t.round(true);
    t.tick(5000);
    t.round(false);
    t.tick(4000);
    t.say("late", { mention: true, at: START + 4000 });
    assert.deepEqual(t.ids(), ["late"]);
    t.provider.seen();
    t.say("later", { mention: true, at: START + 4500 });
    assert.deepEqual(t.ids(), [], "you said you had read it");
  });

  it("leaves out the old lines a chat brings along when it connects", () => {
    const t = setup();
    t.round(true);
    t.say("old", { mention: true, at: START - 600_000 });
    t.round(false);
    assert.deepEqual(t.ids(), []);
  });

  it("goes away when you say so, and by itself after the last round", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const t = setup();
      const actions = new ActionRegistry({ deck: () => ({ actions: {} }), missed: t.provider } as never);
      t.round(true);
      t.say("a", { mention: true });
      await actions.run("missed.seen");
      t.round(false);
      assert.deepEqual(t.ids(), ["a"], "nothing to have read yet");
      await actions.run("missed.seen");
      assert.deepEqual(t.ids(), []);
      t.round(true);
      t.say("b", { mention: true });
      t.round(false);
      mock.timers.tick(KEEP_MS - 1);
      assert.deepEqual(t.ids(), ["b"]);
      mock.timers.tick(1);
      assert.deepEqual(t.ids(), []);
      await assert.rejects(() => actions.run("missed.everything"), /unknown built-in/);
    } finally {
      mock.timers.reset();
    }
  });

  it("counts them all but sends only what a phone has room for", () => {
    const t = setup();
    t.round(true);
    for (let i = 0; i < 80; i++) t.say(`first-${i}`, { first: true });
    t.say("paid", { paid: "$5" });
    t.round(false);
    assert.equal(t.store.get("missed")!.total, 81);
    assert.equal(t.ids().length, MAX_MISSED);
    assert.equal(t.ids().at(-1), "paid");
  });

  it("puts money before your name, your name before events, and those before first-timers", () => {
    const list = [message("first", { first: true }), message("event", { kind: "event" }), message("name", { mention: true }), message("paid", { paid: "$5" })];
    assert.deepEqual(list.map(worth), [1, 2, 3, 4]);
    assert.equal(worth(message("talk")), 0);
    assert.deepEqual(pick(list, 2).map((m) => m.id), ["name", "paid"]);
    assert.deepEqual(pick([...list, message("name 2", { mention: true })], 2).map((m) => m.id), ["paid", "name 2"], "the newer one, in the order they were said");
    assert.equal(pick(list, 9), list);
  });
});

describe("how far the song is", () => {
  const timeline = { position: 60, duration: 200, at: START };

  it("counts on from what the app said, only while it plays, and not past the end", () => {
    assert.equal(songPosition({ status: "playing", timeline }, START + 5000), 65);
    assert.equal(songPosition({ status: "paused", timeline }, START + 5000), 60);
    assert.equal(songPosition({ status: "playing", timeline }, START + 999_000), 200);
    assert.equal(songPosition({ status: "playing", timeline }, START - 3000), 60, "a clock that is behind");
    assert.equal(songPosition({ status: "playing", timeline: null }, START), 0);
  });

  it("writes the time the way players do", () => {
    assert.deepEqual([0, 9.9, 134, 3723].map(songTime), ["0:00", "0:09", "2:14", "1:02:03"]);
  });

  it("does without when the app left it blank", () => {
    assert.deepEqual(readTimeline(timeline), timeline);
    assert.deepEqual(readTimeline({ ...timeline, position: 230 }), { ...timeline, position: 200 });
    assert.equal(readTimeline({ ...timeline, duration: 0 }), null);
    // What Windows gives when nobody ever set the time: the year 1601.
    assert.equal(readTimeline({ ...timeline, at: -11_644_473_600_000 }), null);
    assert.equal(readTimeline(undefined), null);
  });
});
