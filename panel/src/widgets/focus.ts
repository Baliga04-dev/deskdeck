// The key by the clock that starts a focus timer. It opens in place: the lengths stand where the date was.

import { el } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, type WidgetContext } from "./context.ts";

/** In minutes: a quick thing, the usual, and a lesson's worth. */
const LENGTHS = [15, 25, 50];
/** Opened by mistake, it gives the date its place back. */
const CLOSE_MS = 15_000;

export function dateRow(date: HTMLElement, ctx: WidgetContext): HTMLElement {
  const row = el("div", "date-row", date);
  // The timer's view is in the slot: without one, nothing could pause or end it.
  if (!ctx.pageWith("now")) return row;

  const svg = icon("timer");
  const key = el("button", "t-btn focus-key", svg);
  key.type = "button";
  const picks = el("div", "focus-picks");
  picks.setAttribute("role", "group");
  picks.setAttribute("aria-label", "How long to focus");
  row.append(picks, key);

  let isOpen = false;
  let timer: number | undefined;
  const open = (on: boolean) => {
    isOpen = on;
    clearTimeout(timer);
    if (on) timer = window.setTimeout(() => open(false), CLOSE_MS);
    date.hidden = on;
    picks.hidden = !on;
    setIcon(svg, on ? "close" : "timer");
    key.setAttribute("aria-expanded", String(on));
    key.setAttribute("aria-label", on ? "Close" : "Start a focus timer");
  };
  for (const minutes of LENGTHS) {
    const pick = el("button", "t-btn", el("span", "", String(minutes)), el("span", "pick-unit", "min"));
    pick.type = "button";
    pick.setAttribute("aria-label", `${minutes} minutes`);
    pressable(pick, { onPress: async () => (await ctx.run("focus.start", { minutes })) && open(false) });
    picks.append(pick);
  }
  pressable(key, { onPress: () => open(!isOpen) });

  ctx.sub("focus", (f) => {
    // Its place stays empty, so the date doesn't move.
    const busy = !!f && !f.over;
    key.classList.toggle("off", busy);
    if (busy) open(false);
  });
  open(false);
  return row;
}
