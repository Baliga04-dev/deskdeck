// The screen goes dark by itself: when it may, what wakes it, and what the dim clock says and where it stands.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { Beats, dateWords, mayRest, needsYou, songWords, wander } from "../panel/src/rest.ts";
import { Store } from "../panel/src/store.ts";
import type { AgentSession, ChatMessage, FocusState, StateMap, Topic } from "../shared/protocol.ts";

function storeWith(state: { [T in Topic]?: Partial<StateMap[T]> | null }): Store {
  const store = new Store();
  store.replace(state as Partial<StateMap>);
  return store;
}
const needs = (state: Parameters<typeof storeWith>[0]) => needsYou(storeWith(state));

describe("at rest: what needs you", () => {
  it("is nothing on a quiet desk, or before the PC has said anything", () => {
    assert.equal(needs({}), false);
    assert.equal(
      needs({ obs: null, show: null, focus: null, missed: null, agents: null, power: null }),
      false,
    );
    assert.equal(
      needs({
        obs: { connected: true, streaming: false, recording: false },
        show: { cs2: { status: "menu" } as never },
        missed: { from: "round", messages: [], total: 0 },
        agents: { sessions: [], quiet: false },
        power: { pending: null, error: "Windows said no" },
      }),
      false,
    );
  });

  it("is not music, chat or numbers", () => {
    assert.equal(
      needs({
        media: { title: "Midnight Drive", status: "playing" },
        chat: { sources: [], messages: [{ id: "twitch:1" } as ChatMessage] },
        system: { cpu: 99 },
        audio: { volume: 80 },
      }),
      false,
    );
  });

  it("is being live or recording, while OBS is there to say so", () => {
    assert.equal(needs({ obs: { connected: true, streaming: true, recording: false } }), true);
    assert.equal(needs({ obs: { connected: true, streaming: false, recording: true } }), true);
    assert.equal(needs({ obs: { connected: false, streaming: true, recording: true } }), false);
  });

  it("is a CS2 match, dead or alive, but not its menu", () => {
    const cs2 = (status: string) => needs({ show: { cs2: { status, playing: false } as never } });
    assert.deepEqual(["off", "menu", "match"].map(cs2), [false, false, true]);
  });

  it("is a focus timer that runs or is over, not a paused one", () => {
    const focus = (f: Partial<FocusState>) => needs({ focus: { total: 1500, endsAt: null, left: 0, over: false, ...f } });
    assert.equal(focus({ endsAt: 1_000 }), true);
    assert.equal(focus({ over: true }), true);
    assert.equal(focus({ left: 600 }), false);
  });

  it("is an agent that calls for you, not one you have seen, one that works or one kept back", () => {
    const agent = (s: Partial<AgentSession>, quiet = false) =>
      needs({ agents: { sessions: [{ id: "a", name: "deskdeck", state: "permission", what: null, since: 0, seen: false, ...s }], quiet } });
    assert.equal(agent({}), true);
    assert.equal(agent({ state: "question" }), true);
    assert.equal(agent({ state: "stopped" }), true);
    assert.equal(agent({ seen: true }), false);
    assert.equal(agent({ state: "working" }), false);
    assert.equal(agent({ state: "done" }), false);
    assert.equal(agent({}, true), false);
  });

  it("is something you missed, and a PC about to shut down", () => {
    assert.equal(needs({ missed: { from: "focus", messages: [{ id: "twitch:1" } as ChatMessage], total: 1 } }), true);
    assert.equal(needs({ power: { pending: { command: "shutdown", secondsLeft: 9 }, error: null } }), true);
  });

  it("may begin only with the PC there, and a lost connection is no reason to wake", () => {
    const quiet = storeWith({});
    assert.equal(mayRest(quiet, true), true);
    assert.equal(mayRest(quiet, false), false);
    assert.equal(needsYou(quiet), false);
    assert.equal(mayRest(storeWith({ obs: { connected: true, streaming: true } }), true), false);
  });
});

describe("at rest: the dim clock", () => {
  it("puts the day before the month without a comma, whatever the phone's language does", () => {
    const day = new Date(2026, 11, 23);
    for (const locale of ["en-US", "en-GB", "en-IN"]) assert.equal(dateWords(day, locale), "Wednesday 23 December");
    assert.equal(dateWords(day, "de-DE"), "Mittwoch 23 Dezember");
  });

  it("names the song only while it plays", () => {
    const media = { title: "Midnight Drive", artist: "Neon Coast", album: "", app: "", status: "playing", timeline: null } as const;
    assert.deepEqual(songWords(media), { title: "Midnight Drive", by: "by Neon Coast" });
    assert.deepEqual(songWords({ ...media, artist: "" }), { title: "Midnight Drive", by: "" });
    assert.equal(songWords({ ...media, status: "paused" }), null);
    assert.equal(songWords({ ...media, title: "" }), null);
    assert.equal(songWords(null), null);
  });

  it("moves a little every minute, and in any hour by more than the digits are thick", () => {
    const start = Date.UTC(2026, 11, 23, 10, 42);
    const spots = Array.from({ length: 24 * 60 }, (_, m) => wander(start + m * 60_000));
    assert.deepEqual(wander(start), wander(start + 59_999));
    spots.forEach((spot, i) => {
      assert.ok(Math.abs(spot.x) <= 28 && Math.abs(spot.y) <= 16, "stays within the room the stylesheet keeps free");
      const before = spots[i - 1];
      if (!before) return;
      assert.notDeepEqual(spot, before);
      assert.ok(Math.abs(spot.x - before.x) <= 3 && Math.abs(spot.y - before.y) <= 3);
    });
    const span = (values: number[]) => Math.max(...values) - Math.min(...values);
    for (let from = 0; from + 60 <= spots.length; from += 7) {
      const hour = spots.slice(from, from + 60);
      assert.ok(span(hour.map((s) => s.x)) >= 50 && span(hour.map((s) => s.y)) >= 28);
    }
  });
});

describe("at rest: the page's own timers", () => {
  it("stand still, and catch up at once afterwards", (t) => {
    (globalThis as { window?: unknown }).window = globalThis;
    t.after(() => mock.timers.reset());
    mock.timers.enable({ apis: ["setInterval"] });
    const beats = new Beats();
    let clock = 0;
    let gone = 0;
    beats.every(1000, () => clock++);
    const end = beats.every(1000, () => gone++);
    mock.timers.tick(3000);
    assert.deepEqual([clock, gone], [3, 3]);

    beats.stop();
    let late = 0;
    beats.every(500, () => late++); // the phone was turned, and the page built anew
    end();
    mock.timers.tick(60_000);
    assert.deepEqual([clock, gone, late], [3, 3, 0]);

    beats.go();
    assert.deepEqual([clock, gone, late], [4, 3, 1]);
    beats.go(); // running already: no second set of timers
    mock.timers.tick(1000);
    assert.deepEqual([clock, gone, late], [5, 3, 3]);
  });
});
