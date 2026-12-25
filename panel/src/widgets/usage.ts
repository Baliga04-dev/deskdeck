// How much of Claude's five-hour and weekly limits is gone, against how much of the time has: two rulers.
// The bar is what you used, the thin line is where the clock is. A bar ahead of its line runs out early.

import { el, setText } from "../dom.ts";
import { LIMITS, missing, ruler, type LimitKey } from "../usage.ts";
import { tile, type Def, type WidgetContext } from "./context.ts";

const MINUTE = 60_000;

function buildRuler(key: LimitKey, ctx: WidgetContext): { root: HTMLElement; update: (now: number) => void } {
  const percent = el("span", "us-percent");
  const says = el("span", "us-says");
  const resets = el("span", "us-resets");
  const fill = el("i", "us-fill");
  const line = el("i", "us-now");
  const scale = el("div", "us-scale", el("div", "us-track", fill));
  scale.setAttribute("role", "img");
  const { name, parts } = LIMITS[key];
  for (let i = 1; i < parts; i++) {
    const mark = el("i", "us-mark");
    mark.style.left = `${(i / parts) * 100}%`;
    scale.append(mark);
  }
  scale.append(line);
  const root = el("section", "us-ruler", el("h2", "us-name", name), percent, says, resets, scale);

  const update = (now: number) => {
    const state = ctx.store.get("usage");
    const r = ruler(key, state?.[key] ?? null, state?.at ?? 0, now, ctx.settings.clock24h);
    setText(percent, r.percent);
    setText(says, r.says);
    setText(resets, r.resets);
    root.classList.toggle("warn", r.warn);
    fill.style.transform = `translateX(${r.used - 100}%)`;
    line.hidden = r.gone === null;
    line.style.left = `${(r.gone ?? 0) * 100}%`;
    scale.setAttribute("aria-label", r.percent ? `${r.percent} used${r.gone === null ? "" : `, ${Math.round(r.gone * 100)}% of the time gone`}` : r.says);
  };
  return { root, update };
}

export function usageWidget(def: Def<"usage">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "usage");
  const rulers = (Object.keys(LIMITS) as LimitKey[]).map((key) => buildRuler(key, ctx));
  const plans = () => el("span", "", "Only Pro, Max and Ultra plans have them.");
  const notes = {
    link: el("p", "us-empty", "Run ", el("code", "", "npm run agents"), " on your PC to see your Claude limits here.", plans()),
    reply: el("p", "us-empty", "Your Claude limits show here after Claude Code's next reply.", plans()),
  };

  let shown: "link" | "reply" | null | undefined;
  const update = () => {
    const why = missing(ctx.store.get("usage"));
    if (why !== shown) {
      shown = why;
      root.replaceChildren(...(why ? [notes[why]] : rulers.map((r) => r.root)));
    }
    // By the minute, so the line and the words hold still in between.
    const now = Math.floor(ctx.store.now() / MINUTE) * MINUTE;
    for (const r of rulers) r.update(now);
  };
  ctx.sub("usage", update);
  ctx.every(10_000, update);
  return root;
}
