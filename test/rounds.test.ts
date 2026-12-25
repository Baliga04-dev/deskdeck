// The rounds of a CS2 match: who won each one, worked out from the sides CS2 names, and the strip the phone draws of them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Cs2Link, parseGsi } from "../agent/show/cs2.ts";
import { demoMatch } from "../agent/show/demo.ts";
import { carryOn, readRounds, type Side } from "../agent/show/rounds.ts";
import { roundMarks } from "../panel/src/rounds.ts";
import { matchLength, swapsBefore } from "../shared/rounds.ts";

/** "W" for a round we won. */
const story = (text: string) => [...text].map((c) => c === "W");
const score = (text: string) => ({ us: story(text).filter(Boolean).length, them: story(text).filter((w) => !w).length });
/** What CS2 would say about these rounds when we began as `first`. */
const list = (text: string, first: Side, half: number, from = 1) =>
  Object.fromEntries(
    story(text).map((won, i) => {
      const side = swapsBefore(from + i, half) % 2 ? (first === "CT" ? "T" : "CT") : first;
      const winner = won ? side : side === "CT" ? "T" : "CT";
      return [String(i + 1), winner === "CT" ? ["ct_win_elimination", "ct_win_defuse", "ct_win_time"][i % 3] : ["t_win_elimination", "t_win_bomb"][i % 2]];
    }),
  );

const FIRST = "WLWWLWLWWLWL"; // 7 – 5
const LATE = FIRST + "LWWLLWLWLWL"; // 12 – 11

describe("changing sides", () => {
  it("happens once in a match, and halfway through each overtime", () => {
    const swaps = (rounds: number[], half: number) => rounds.map((r) => swapsBefore(r, half));
    assert.deepEqual(swaps([1, 12, 13, 24], 12), [0, 0, 1, 1]);
    // An overtime begins on the sides the last round was played on.
    assert.deepEqual(swaps([25, 27, 28, 30], 12), [1, 1, 2, 2]);
    assert.deepEqual(swaps([31, 33, 34, 36, 37], 12), [2, 2, 3, 3, 3]);
    assert.deepEqual(swaps([8, 9, 16], 8), [0, 1, 1]);
  });

  it("makes a match longer six rounds at a time", () => {
    assert.deepEqual([0, 1, 24, 25, 30, 31].map((r) => matchLength(r, 12)), [24, 24, 24, 30, 30, 36]);
    assert.equal(matchLength(16, 8), 16);
  });
});

describe("reading CS2's list of rounds", () => {
  it("reads the first half from the side we are on", () => {
    // As CS2 sends it.
    const wins = { "1": "ct_win_elimination", "2": "t_win_bomb", "3": "ct_win_time", "4": "ct_win_defuse", "5": "t_win_elimination" };
    assert.deepEqual(readRounds(wins, "CT", { us: 3, them: 2 }, 12), story("WLWWL"));
    assert.deepEqual(readRounds(wins, "T", { us: 2, them: 3 }, 12), story("LWLLW"));
    assert.deepEqual(readRounds({}, "CT", { us: 0, them: 0 }, 12), []);
  });

  it("knows we were on the other side before half time", () => {
    for (const text of [FIRST + "L", LATE]) {
      assert.deepEqual(readRounds(list(text, "CT", 12), "T", score(text), 12), story(text));
      assert.deepEqual(readRounds(list(text, "T", 12), "CT", score(text), 12), story(text));
    }
  });

  it("reads half time before and after the sides change, but not a tie, where it can't tell", () => {
    const wins = list(FIRST, "CT", 12);
    assert.deepEqual(readRounds(wins, "CT", score(FIRST), 12), story(FIRST));
    assert.deepEqual(readRounds(wins, "T", score(FIRST), 12), story(FIRST));
    const tie = "WLWWLWLWLLWL";
    assert.equal(readRounds(list(tie, "CT", 12), "T", { us: 6, them: 6 }, 12), null);
    // One round later there is no doubt any more.
    assert.deepEqual(readRounds(list(tie + "W", "CT", 12), "T", { us: 7, them: 6 }, 12), story(tie + "W"));
  });

  it("reads Wingman, where a half has eight rounds", () => {
    const text = "WWLWLLWLWL";
    assert.deepEqual(readRounds(list(text, "T", 8), "CT", score(text), 8), story(text));
  });

  it("reads overtime when the list has every round", () => {
    const tied = LATE + "L";
    for (const [text, side] of [[tied + "WL", "T"], [tied + "WLWL", "CT"], [tied + "WLWLLWWW", "CT"], [tied + "WLWLLWWWLW", "T"]] as const) {
      assert.deepEqual(readRounds(list(text, "CT", 12), side, score(text), 12), story(text), text);
    }
  });

  it("says nothing when the list and the score tell different stories", () => {
    const wins = list(LATE, "CT", 12);
    assert.equal(readRounds(wins, "T", { us: 11, them: 12 }, 12), null, "the other way round");
    assert.equal(readRounds(wins, "CT", score(LATE), 12), null, "on the other side");
    assert.equal(readRounds(wins, "T", { us: 12, them: 10 }, 12), null, "a round too many");
    assert.equal(readRounds(wins, "T", { us: 13, them: 11 }, 12), null, "a round too few");
    // Overtime starts the list again, so on its own it is only the end of the story.
    assert.equal(readRounds(list("WL", "CT", 12, 25), "T", { us: 13, them: 13 }, 12), null);
    const gap: Record<string, unknown> = { ...list("WLW", "CT", 12), "5": "ct_win_time" };
    assert.equal(readRounds(gap, "CT", { us: 3, them: 1 }, 12), null, "round 4 is missing");
  });

  it("survives rubbish", () => {
    const one = { us: 1, them: 0 };
    for (const wins of [undefined, null, 7, "ct_win_time", [], [1], {}, { "1": "" }, { "1": null }, { "1": "nobody_won" }, { "1": { ct: 1 } }, { x: "ct_win_time" }]) {
      assert.equal(readRounds(wins, "CT", one, 12), null, JSON.stringify(wins));
    }
    assert.equal(readRounds({}, "CT", { us: 1, them: -1 }, 12), null);
    assert.equal(readRounds({ "1": "ct_win_time" }, "CT", { us: 0.5, them: 0.5 }, 12), null);
  });
});

describe("following the score", () => {
  it("adds the round that just ended, and nothing it can't be sure of", () => {
    assert.deepEqual(carryOn(story("WL"), { us: 1, them: 1 }), story("WL"));
    assert.deepEqual(carryOn(story("WL"), { us: 2, them: 1 }), story("WLW"));
    assert.deepEqual(carryOn(story("WL"), { us: 1, them: 2 }), story("WLL"));
    assert.equal(carryOn(story("WL"), { us: 2, them: 2 }), null, "in which order?");
    assert.equal(carryOn(story("WL"), { us: 3, them: 1 }), null);
    assert.equal(carryOn(story("WWL"), { us: 1, them: 2 }), null, "the sides changed halfway through the message");
    assert.equal(carryOn(story("WL"), { us: 0, them: 0 }), null);
  });
});

// ---------- in CS2's messages ----------

const TOKEN = "cs2-token-for-tests";
interface Say {
  /** The rounds so far; we begin as CT. */
  text: string;
  wins?: unknown;
  map?: Record<string, unknown>;
  phase?: string;
  team?: string;
}
const gsi = ({ text, wins, map, phase = "live", team }: Say) => {
  const side = team ?? (swapsBefore(text.length + 1, 12) % 2 ? "T" : "CT");
  const { us, them } = score(text);
  return {
    auth: { token: TOKEN },
    provider: { steamid: "765" },
    player: { steamid: "765", team: side, state: { health: 100 } },
    round: { phase },
    map: {
      name: "de_mirage",
      mode: "premier",
      phase: "live",
      round: text.length,
      team_ct: { score: side === "T" ? them : us },
      team_t: { score: side === "T" ? us : them },
      ...(wins === undefined ? {} : { round_wins: wins }),
      ...map,
    },
  };
};

describe("the rounds in a match", () => {
  it("come from the list CS2 sends", () => {
    assert.deepEqual(parseGsi(gsi({ text: LATE, wins: list(LATE, "CT", 12) }), TOKEN)?.rounds, story(LATE));
    assert.equal(parseGsi(gsi({ text: LATE }), TOKEN)?.rounds, null, "an older settings file doesn't ask for it");
    assert.equal(parseGsi(gsi({ text: "WL", wins: list("WL", "CT", 12), team: "" }), TOKEN)?.rounds, null, "no side yet");
    // How long a half of a casual match is, is up to the server.
    assert.equal(parseGsi(gsi({ text: "WL", wins: list("WL", "CT", 12), map: { mode: "casual" } }), TOKEN)?.rounds, null);
  });

  it("have a number that fits what you see: the one being played, or just over", () => {
    const round = (text: string, phase: string, map = {}) => parseGsi(gsi({ text, phase, map }), TOKEN)?.round;
    assert.equal(round("", "live", { phase: "warmup" }), null, "warmup counts for nothing");
    assert.equal(round("", "freezetime"), 1);
    assert.equal(round("", "live"), 1);
    // The count of finished rounds goes up at once, while round 1 is still on screen.
    assert.equal(round("W", "over"), 1);
    assert.equal(round("W", "freezetime"), 2);
    assert.equal(round(FIRST, "over"), 12);
    assert.equal(round(FIRST, "over", { phase: "intermission" }), 12);
    assert.equal(round(FIRST, "freezetime"), 13);
    assert.equal(round(LATE + "W", "over", { phase: "gameover" }), 24);
    assert.equal(round(LATE + "W", "live", { phase: "gameover" }), 24);
    assert.equal(round("W", "live", { mode: "deathmatch" }), null);
    assert.equal(round("W", "live", { round: "two" }), null);
  });

  it("have no score in deathmatch", () => {
    assert.equal(parseGsi(gsi({ text: "", map: { mode: "deathmatch" } }), TOKEN)?.score, null);
  });

  it("go on into overtime, where CS2 starts its list again", () => {
    const link = new Cs2Link(() => 0);
    link.receive(gsi({ text: LATE, wins: list(LATE, "CT", 12) }), TOKEN);
    let text = LATE + "L";
    link.receive(gsi({ text, wins: list(text, "CT", 12), phase: "over" }), TOKEN);
    for (const next of "WLWLWL" + "WWL") {
      text += next;
      const overtime = text.slice(24 + Math.floor((text.length - 25) / 6) * 6);
      link.receive(gsi({ text, wins: list(overtime, "CT", 12, text.length - overtime.length + 1), phase: "over" }), TOKEN);
      assert.deepEqual(link.current.rounds, story(text), text);
    }
  });

  it("are known from the score alone when you were there from the start", () => {
    const link = new Cs2Link(() => 0);
    for (let n = 0; n <= LATE.length; n++) link.receive(gsi({ text: LATE.slice(0, n) }), TOKEN);
    assert.deepEqual(link.current.rounds, story(LATE));
  });

  it("are left out when you came in halfway and the list doesn't add up", () => {
    const link = new Cs2Link(() => 0);
    link.receive(gsi({ text: FIRST + "WW", wins: { "13": "t_win_bomb", "14": "t_win_bomb" } }), TOKEN);
    assert.equal(link.current.rounds, null);
    assert.equal(link.current.round, 15, "the rest is there");
    assert.deepEqual(link.current.score, { us: 9, them: 5 });
    // The next round doesn't bring back the ones nobody saw.
    link.receive(gsi({ text: FIRST + "WWW" }), TOKEN);
    assert.equal(link.current.rounds, null);
  });

  it("outlast one message that makes no sense, but not the match", () => {
    const link = new Cs2Link(() => 0);
    link.receive(gsi({ text: "" }), TOKEN);
    link.receive(gsi({ text: "W" }), TOKEN);
    link.receive(gsi({ text: "W", team: "T", map: { team_ct: { score: 1 }, team_t: { score: 0 } } }), TOKEN);
    assert.equal(link.current.rounds, null, "the side changed and the score didn't");
    link.receive(gsi({ text: "WL" }), TOKEN);
    assert.deepEqual(link.current.rounds, story("WL"));
    link.receive({ auth: { token: TOKEN } }, TOKEN);
    link.receive(gsi({ text: "WLW" }), TOKEN);
    assert.equal(link.current.rounds, null, "another match on the same map");
    link.receive(gsi({ text: "" }), TOKEN);
    assert.deepEqual(link.current.rounds, []);
  });
});

// ---------- on the phone ----------

describe("the strip", () => {
  const strip = (text: string, more: { round?: number | null; mode?: string | null } = {}) =>
    roundMarks({ mode: more.mode === undefined ? "Premier" : more.mode, rounds: story(text), round: more.round === undefined ? text.length + 1 : more.round });
  const count = (marks: { is: string }[], is: string) => marks.filter((m) => m.is === is).length;

  it("has a mark for every round of the match", () => {
    const marks = strip(FIRST);
    assert.equal(marks.length, 24);
    assert.deepEqual(marks.slice(0, 3).map((m) => m.is), ["won", "lost", "won"]);
    assert.equal(marks[12]!.is, "now");
    assert.equal(count(marks, "next"), 11);
    assert.deepEqual(marks.flatMap((m, i) => (m.apart ? [i + 1] : [])), [13]);
    assert.equal(strip("WWLWL", { mode: "Wingman" }).length, 16);
  });

  it("outlines no round between the end of one and the start of the next", () => {
    assert.equal(count(strip(FIRST, { round: 12 }), "now"), 0);
    assert.equal(count(strip("", { round: null }), "now"), 0, "warmup");
  });

  it("grows by an overtime at a time", () => {
    const tied = LATE + "L";
    assert.equal(strip(tied, { round: 24 }).length, 24, "12 – 12 may be where it ends");
    assert.equal(strip(tied).length, 30);
    const second = strip(tied + "WLWLWL");
    assert.equal(second.length, 36);
    assert.deepEqual(second.flatMap((m, i) => (m.apart ? [i + 1] : [])), [13, 25, 31]);
  });

  it("promises no more rounds once the match is won, and keeps the marks where they are", () => {
    const won = strip("WWWWWWLWWWWWWW", { round: 14 });
    assert.equal(won.length, 24);
    assert.equal(count(won, "next"), 0);
    assert.equal(count(won, "none"), 10);
    assert.equal(count(strip(LATE + "LWLWLWW", { round: 31 }), "next"), 5, "a second overtime");
    assert.equal(count(strip(LATE + "LWWWW", { round: 28 }), "next"), 0, "16 – 12");
  });

  it("doesn't guess how long a casual match gets, and is empty without rounds", () => {
    const casual = strip("WWL", { mode: "Casual" });
    assert.equal(count(casual, "next"), 0);
    assert.equal(casual.length, 24);
    assert.deepEqual(roundMarks({ mode: "Premier", rounds: null, round: 9 }), []);
  });
});

describe("the demo's matches", () => {
  it("add up in every second, change sides, and leave you out of the round at second 13", () => {
    const link = new Cs2Link(() => 0);
    const sides = new Set<string>();
    let longest = 0;
    for (let t = 0; t < 450; t++) {
      const body = demoMatch(t, TOKEN) as { player: { team?: string } };
      assert.ok(link.receive(body, TOKEN));
      const cs2 = link.current;
      const step = (t % 150) - 20;
      assert.equal(cs2.status, step > 0 ? "match" : "menu", `second ${t}`);
      if (step <= 0) continue;
      sides.add(`${cs2.map} ${body.player.team}`);
      assert.ok(cs2.rounds, `second ${t}`);
      assert.equal(cs2.rounds.length, cs2.score!.us + cs2.score!.them);
      assert.ok(cs2.round === cs2.rounds.length || cs2.round === cs2.rounds.length + 1);
      assert.equal(cs2.playing, step % 26 >= 3 && step % 26 < 13, `second ${t}`);
      longest = Math.max(longest, cs2.rounds.length);
    }
    assert.deepEqual([...sides], ["Mirage CT", "Mirage T", "Inferno CT", "Ancient T"]);
    assert.equal(longest, 24);
    assert.deepEqual(link.current.score, { us: 13, them: 11 });
  });
});
