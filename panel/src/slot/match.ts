// The match you are in: the score, every round so far, and your numbers. Only what your own scoreboard shows.

import type { Cs2State } from "../../../shared/protocol.ts";
import { held } from "../agents.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { roundMarks } from "../rounds.ts";
import { pressable, type WidgetContext } from "../widgets/context.ts";
import { flip, iconButton, played } from "../widgets/media.ts";
import type { SlotViewFactory } from "./view.ts";

/** A picture made of text or shapes, with words of its own for who can't see it. */
function figure(className: string, ...children: Node[]): HTMLElement {
  const root = el("div", className, ...children);
  root.setAttribute("role", "img");
  return root;
}

/** The song on one line: what it is, and the two keys worth having in the middle of a match. */
function songLine(ctx: WidgetContext): HTMLElement {
  const title = el("span", "match-title");
  const artist = el("span", "match-artist");
  const play = iconButton("pause", "Pause");
  const next = iconButton("next", "Next");
  const root = el("div", "match-song", icon("music"), el("div", "match-track", title, artist), play.btn, next.btn);
  pressable(play.btn, { onPress: () => flip(ctx, "media", "media.playpause", played(ctx)) });
  pressable(next.btn, { onPress: () => ctx.run("media.next") });
  ctx.sub("media", (m) => {
    const playing = m?.status === "playing";
    root.hidden = !playing && m?.status !== "paused";
    if (!m) return;
    setText(title, m.title || "Unknown title");
    setText(artist, m.artist);
    setIcon(play.svg, playing ? "pause" : "play");
    play.btn.setAttribute("aria-label", playing ? "Pause" : "Play");
  });
  return root;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** "Premier, round 13", "Premier", "Round 13". */
function kindText({ mode, round }: Cs2State): string {
  if (!round) return mode ?? "";
  return mode ? `${mode}, round ${round}` : `Round ${round}`;
}

export const matchView: SlotViewFactory = (ctx, changed) => {
  const map = el("h2", "match-map");
  const kind = el("span", "match-kind");
  const us = el("span");
  const them = el("span", "match-them");
  const score = figure("match-score", us, them);
  const strip = figure("match-rounds");
  const numbers = [el("span"), el("span"), el("span")] as const;
  const stats = figure("match-stats", numbers[0], el("i", "", "/"), numbers[1], el("i", "", "/"), numbers[2]);
  const waiting = el("span", "match-waiting");
  const root = el(
    "section",
    "slot-match",
    el("div", "match-in", el("div", "match-head", map, kind), score, strip, el("div", "match-foot", stats, waiting, songLine(ctx))),
  );
  root.setAttribute("aria-label", "Your match");

  let drawn = "";
  const drawRounds = (cs2: Cs2State) => {
    const marks = roundMarks(cs2);
    strip.hidden = !marks.length;
    const key = marks.map((m) => m.is + m.apart).join();
    if (key === drawn) return;
    drawn = key;
    strip.replaceChildren(...marks.map((m) => el("i", `r-${m.is}${m.apart ? " apart" : ""}`)));
    const won = cs2.rounds?.filter(Boolean).length ?? 0;
    strip.setAttribute("aria-label", `Rounds so far: ${won} won, ${(cs2.rounds?.length ?? 0) - won} lost`);
  };

  ctx.sub("show", (s) => {
    changed();
    const cs2 = s?.cs2;
    // What was there stays while the slot goes to something else.
    if (cs2?.status !== "match") return;
    setText(map, cs2.map ?? "");
    setText(kind, kindText(cs2));
    // Without a score, your own numbers are the big ones.
    root.classList.toggle("no-score", !cs2.score);
    score.hidden = !cs2.score;
    if (cs2.score) {
      setText(us, String(cs2.score.us));
      setText(them, String(cs2.score.them));
      score.setAttribute("aria-label", `You ${cs2.score.us}, they ${cs2.score.them}`);
    }
    drawRounds(cs2);
    stats.hidden = !cs2.stats;
    if (cs2.stats) {
      const { kills, deaths, assists } = cs2.stats;
      [kills, deaths, assists].forEach((n, i) => setText(numbers[i]!, String(n)));
      stats.setAttribute("aria-label", `${count(kills, "kill")}, ${count(deaths, "death")}, ${count(assists, "assist")}`);
    }
  });
  ctx.sub("agents", (a) => {
    const n = a ? held(a).length : 0;
    setText(waiting, n ? `${n} waiting until you're out` : "");
  });
  return { root, wants: () => ctx.store.get("show")?.cs2.status === "match" };
};
