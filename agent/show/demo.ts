// The demo's pretend CS2: what the game would send while you play three matches in turn, five rounds of each. One is around
// half time, one just begins, one goes down to the last round.

import { swapsBefore } from "../../shared/rounds.ts";

/** A match every 150 seconds: a while in the menu, then rounds of 26 seconds. */
const CYCLE = 150;
const MENU = 20;
const ROUND = 26;
const HALF = 12;
/** Seconds into a round. */
const LIVE = 3;
const FRAG = 8;
/** You die, or the round ends with you alive. Either way you are out of it. */
const OUT = 13;
const OVER = 22;

const MATCHES = [
  { map: "de_mirage", from: 10 },
  { map: "de_inferno", from: 0 },
  { map: "de_ancient", from: 19 },
];
/** W: won, l: lost, S: won, and you lived. 13 – 11 in the end. */
const ROUNDS = "WlSWlWlSWlWl" + "lWSllWlSlWlS";
const KILLS = [1, 0, 2, 1, 0, 1, 1, 3, 1, 0, 2, 0, 0, 2, 1, 0, 1, 2, 0, 2, 0, 1, 1, 3];
const ASSISTS = [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

export function demoMatch(t: number, token: string): unknown {
  const step = (t % CYCLE) - MENU;
  const { map, from } = MATCHES[Math.floor(t / CYCLE) % MATCHES.length]!;
  const me = { auth: { token }, provider: { steamid: "1" } };
  if (step <= 0) return { ...me, player: { steamid: "1", activity: "menu" } };

  const at = from + Math.floor(step / ROUND);
  const second = step % ROUND;
  const lived = ROUNDS[at] === "S";
  const over = second >= (lived ? OUT : OVER);
  const done = at + (over ? 1 : 0);
  const last = done === ROUNDS.length;

  const onCt = (round: number) => swapsBefore(round, HALF) % 2 === 0;
  const won = (i: number) => ROUNDS[i] !== "l";
  const winner = (i: number) => (won(i) === onCt(i + 1) ? (i % 3 ? "ct_win_elimination" : "ct_win_defuse") : i % 3 ? "t_win_elimination" : "t_win_bomb");
  const played = [...Array(done).keys()];
  const us = played.filter(won).length;
  const ct = onCt(at + 1) ? us : done - us;

  const dead = second >= OUT && !lived;
  return {
    ...me,
    map: {
      name: map,
      mode: "premier",
      phase: last ? "gameover" : over && done === HALF ? "intermission" : "live",
      round: done,
      round_wins: Object.fromEntries(played.map((i) => [i + 1, winner(i)])),
      team_ct: { score: ct },
      team_t: { score: done - ct },
    },
    round: { phase: over ? "over" : second < LIVE ? "freezetime" : "live" },
    player: {
      // While dead, CS2 talks about the teammate you are watching.
      steamid: dead ? "2" : "1",
      team: onCt(at + 1) ? "CT" : "T",
      state: { health: dead ? 64 : 100 },
      match_stats: {
        kills: sum(KILLS.slice(0, at)) + (second >= FRAG ? KILLS[at]! : 0),
        assists: sum(ASSISTS.slice(0, at)),
        deaths: [...ROUNDS.slice(0, at)].filter((r) => r !== "S").length,
      },
    },
  };
}
