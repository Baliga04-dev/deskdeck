// The focus timer: how long is left, and its keys. Once it is over, what is done and what to do next.

import { isRunning } from "../../../shared/focus.ts";
import { el, setText } from "../dom.ts";
import { eachSecond, focusLine, focusTime } from "../focus.ts";
import { pressable, type WidgetContext } from "../widgets/context.ts";
import type { SlotViewFactory } from "./view.ts";

function key(ctx: WidgetContext, label: string, press: () => [action: string, minutes?: number]): HTMLButtonElement {
  const node = el("button", "t-btn", label);
  node.type = "button";
  pressable(node, {
    onPress: () => {
      const [action, minutes] = press();
      return ctx.run(`focus.${action}`, minutes === undefined ? undefined : { minutes });
    },
  });
  return node;
}

export const focusView: SlotViewFactory = (ctx, changed) => {
  const state = () => ctx.store.get("focus");
  /** How long it was, in minutes: what it was set for and what you added. */
  const minutes = () => Math.round((state()?.total ?? 0) / 60);

  const name = el("h2");
  const until = el("span", "focus-until");
  const time = el("p", "focus-time");
  time.setAttribute("role", "timer");
  const done = el("p", "focus-done");
  const line = el("p", "focus-line");
  const pause = key(ctx, "Pause", () => [isRunning(state()) ? "pause" : "resume"]);
  const more = key(ctx, "+5 min", () => ["add", 5]);
  const end = key(ctx, "End", () => ["end"]);
  const again = key(ctx, "", () => ["start", minutes()]);
  const close = key(ctx, "", () => ["close"]);
  const root = el(
    "div",
    "slot-focus",
    el("div", "focus-head", name, until),
    time,
    done,
    line,
    el("div", "focus-keys", pause, more, end, again, close),
  );

  const say = () => {
    setText(line, focusLine(ctx.store));
    // The list is right behind this view.
    const n = ctx.store.get("missed")?.total ?? 0;
    setText(close, !n ? "Close" : n === 1 ? "Read it" : "Read them");
  };
  const update = () => {
    const f = state();
    changed();
    if (!f) return;
    const running = isRunning(f);
    root.dataset.state = f.over ? "over" : running ? "running" : "paused";
    setText(name, running || f.over ? "Focus" : "Paused");
    // In the phone's time, like the clock next to it.
    setText(
      until,
      f.endsAt === null
        ? ""
        : `until ${new Date(f.endsAt + ctx.store.ahead).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: !ctx.settings.clock24h })}`,
    );
    setText(done, `${minutes()} ${minutes() === 1 ? "minute" : "minutes"} done`);
    setText(pause, running ? "Pause" : "Resume");
    setText(again, `Another ${minutes()} min`);
    for (const node of [time, pause, more, end]) node.hidden = f.over;
    for (const node of [done, again, close]) node.hidden = !f.over;
    say();
  };
  ctx.sub("focus", update);
  ctx.sub("focus", eachSecond(ctx.store, root, (_f, left) => setText(time, focusTime(left))));
  for (const topic of ["agents", "chat", "missed"] as const) ctx.sub(topic, say);

  return { root, wants: () => !!state() };
};
