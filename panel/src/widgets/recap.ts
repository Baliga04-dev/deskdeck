// What happened in the last stream. Covers the tiles under it once a stream ends, and is not there otherwise.
// Closing it lives on the PC, so every phone agrees; a small key on the preview brings it back.

import type { RecapState } from "../../../shared/protocol.ts";
import { headline, outcome, recapLine } from "../../../shared/recap.ts";
import { el, setText } from "../dom.ts";
import { icon, svgEl } from "../icons.ts";
import { chart, type ChartOptions } from "../recap-chart.ts";
import { measure, recapPicture } from "../recap-picture.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

/** How long a key says that it worked. */
const SAID_MS = 3000;

/** Calls back with the recap, or with null while you are live: whatever a phone still has then is about the past. */
function subRecap(ctx: WidgetContext, fn: (r: RecapState | null) => void): void {
  let before: RecapState | null | undefined;
  const update = () => {
    const r = ctx.store.get("obs")?.streaming ? null : (ctx.store.get("recap") ?? null);
    if (r === before) return;
    before = r;
    fn(r);
  };
  ctx.sub("recap", update);
  ctx.sub("obs", update);
}

const clockOf = (ctx: WidgetContext): ChartOptions["clock"] => {
  const hour12 = !ctx.settings.clock24h;
  const full = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12 });
  const hour = hour12 ? new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12 }) : full;
  return (at, wholeHour) => (wholeHour ? hour : full).format(at);
};

/** A key that says for a moment that it worked. Both texts are always in it, so it never changes its width. */
function sayingKey(label: string, done: string, onPress: () => Promise<boolean>): HTMLButtonElement {
  const before = el("span", "", label);
  const after = el("span", "rc-done", done);
  const key = el("button", "t-btn rc-key", el("span", "rc-say", before, after));
  key.type = "button";
  let timer: number | undefined;
  pressable(key, {
    onPress: async () => {
      if (!(await onPress())) return;
      key.classList.add("said");
      clearTimeout(timer);
      timer = window.setTimeout(() => key.classList.remove("said"), SAID_MS);
    },
  });
  return key;
}

/** For those who can't see the timeline. */
function inWords(r: RecapState): string {
  const how = { won: "won", lost: "lost", drew: "a draw", open: "not finished" };
  const matches = r.matches.map((m) => `${m.map} ${m.score.us} to ${m.score.them}, ${how[outcome(m)]}`);
  return ["Timeline of the stream", ...matches].join(". ");
}

export function streamRecapWidget(def: Def<"stream-recap">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "recap bare");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Your last stream");
  root.hidden = true;
  const live = el("h1", "rc-live");
  const line = el("p", "rc-line");
  const plot = svgEl("svg", { class: "rc-plot", role: "img" });
  const clock = clockOf(ctx);
  const mark = icon("replay").firstElementChild!.getAttribute("d")!;

  const save = sayingKey("Save as picture", "Saved in Pictures", async () => {
    const r = ctx.store.get("recap");
    if (!r) return false;
    try {
      await ctx.savePicture(await recapPicture(r, clock, mark));
      return true;
    } catch (err) {
      ctx.toast((err as Error).message);
      return false;
    }
  });
  const copy = sayingKey("Copy the text", "Copied", () => ctx.run("recap.copy"));
  const clips = sayingKey("Open clips", "Opened", () => ctx.run("recap.clips"));
  const close = el("button", "t-btn rc-key rc-close", "Close");
  close.type = "button";
  pressable(close, { onPress: () => ctx.run("recap.close") });
  root.append(el("div", "rc-head", live, line), el("div", "rc-room", plot), el("div", "rc-keys", save, copy, clips, close));

  let shown: RecapState | null = null;
  let size = { width: 0, height: 0 };
  const draw = () => {
    if (!shown || !size.width || !size.height) return;
    const { width, height } = size;
    plot.setAttribute("viewBox", `0 0 ${width} ${height}`);
    plot.setAttribute("aria-label", inWords(shown));
    const shapes = chart(shown, { width, height, down: height > width, measure, clock });
    plot.replaceChildren(
      ...shapes.map((s) => {
        const at = (v: number) => v.toFixed(1);
        if (s.kind === "box") return svgEl("rect", { class: `rc-${s.tone}`, x: at(s.x), y: at(s.y), width: at(s.w), height: at(s.h), rx: at(s.r) });
        if (s.kind === "clip") return svgEl("path", { class: "rc-clip", d: mark, transform: `translate(${at(s.x - s.size / 2)} ${at(s.y - s.size / 2)}) scale(${s.size / 24})` });
        const text = svgEl("text", { class: `rc-${s.style} rc-${s.tone}`, x: at(s.x), y: at(s.y), "font-size": String(s.size), "text-anchor": s.anchor });
        text.textContent = s.text;
        return text;
      }),
    );
  };
  new ResizeObserver(([entry]) => {
    const box = entry!.contentRect;
    if (box.width === size.width && box.height === size.height) return;
    size = { width: box.width, height: box.height };
    draw();
  }).observe(plot.parentElement!);
  // Words are measured to see what fits, which is only right in our own font.
  void document.fonts.ready.then(draw);

  subRecap(ctx, (r) => {
    shown = r && !r.closed ? r : null;
    if (shown) {
      setText(live, headline(shown));
      // Breaks between the facts when it is too long for one line, never inside one.
      const facts = recapLine(shown).split(", ").map((fact) => fact.replaceAll(" ", "\u00a0"));
      setText(line, facts.join(", ") || "No matches, clips or chat this time");
      clips.hidden = !shown.clips.length;
      draw();
    }
    root.hidden = !shown;
    // What it covers can't be seen, pressed or read out, and the preview stops asking for pictures. The page is put
    // together right after this, so the others may not be there yet.
    queueMicrotask(() => {
      for (const other of root.parentElement?.children ?? []) if (other !== root) other.toggleAttribute("inert", !root.hidden);
    });
  });
  return root;
}

/** Brings back a recap you closed. Only there when you aren't live and there is one. */
export function lastStreamKey(ctx: WidgetContext): HTMLElement | null {
  if (!ctx.pageWith("stream-recap")) return null;
  const key = el("button", "t-btn rc-again", icon("replay"), "Last stream");
  key.type = "button";
  pressable(key, { onPress: () => ctx.run("recap.open") });
  subRecap(ctx, (r) => (key.hidden = !r?.closed));
  return key;
}
