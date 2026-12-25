// The one place on the home screen that changes. It shows the first of its views that has something to say, and an agent
// that needs you stands on top of whichever that is.

import { callers } from "../agents.ts";
import { el, setText } from "../dom.ts";
import { icon } from "../icons.ts";
import { focusView } from "../slot/focus.ts";
import { matchView } from "../slot/match.ts";
import { missedView } from "../slot/missed.ts";
import { songView } from "../slot/song.ts";
import type { SlotView, SlotViewFactory } from "../slot/view.ts";
import { ASKS } from "./agents.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

/** What matters most first. The song is always there to fall back on. */
const VIEWS: SlotViewFactory[] = [focusView, missedView, matchView, songView];

/** An agent needs you: opens the Agents page, which says it in full. */
function askKey(ctx: WidgetContext): { root: HTMLElement; update(): boolean } {
  const who = el("span", "ask-who");
  const what = el("span", "ask-what");
  const others = el("span", "ask-more");
  const root = el("button", "ask", icon("terminal"), el("span", "ask-words", who, what), others);
  root.type = "button";
  pressable(root, {
    onPress: () => {
      const page = ctx.pageWith("agents");
      if (page) return ctx.open(page);
      const first = callers(ctx.store.get("agents"))[0];
      if (first) return ctx.run("agents.seen", { session: first.id });
    },
  });
  const update = () => {
    const calling = callers(ctx.store.get("agents"));
    const first = calling[0];
    root.hidden = !first;
    if (first) {
      setText(who, ASKS[first.state](first.name));
      setText(what, first.what ?? "Have a look at its window");
      setText(others, calling.length > 1 ? `${calling.length - 1} more` : "");
    }
    return !!first;
  };
  return { root, update };
}

export function nowWidget(def: Def<"now">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "slot bare");
  const ask = askKey(ctx);
  let views: SlotView[] = [];
  let current: SlotView | undefined;

  const update = () => {
    // The views ask while they are being made, before all of them are there.
    if (!views.length) return;
    const next = views.find((v) => v.wants());
    if (next === current) return;
    current = next;
    for (const v of views) v.root.hidden = v !== next;
    next?.shown?.();
  };
  views = VIEWS.map((make) => make(ctx, update));
  root.append(ask.root, ...views.map((v) => v.root));
  update();
  ctx.sub("agents", () => root.classList.toggle("asks", ask.update()));
  return root;
}
