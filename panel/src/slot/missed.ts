// What chat said while you were alive in a round, or in focus.

import { pick } from "../../../shared/missed.ts";
import { el, setText } from "../dom.ts";
import { messageNode } from "../widgets/chat.ts";
import { pressable } from "../widgets/context.ts";
import type { SlotViewFactory } from "./view.ts";

export const missedView: SlotViewFactory = (ctx, changed) => {
  const match = el("span", "missed-match");
  const list = el("ul", "missed-list");
  const note = el("span");
  const ok = el("button", "t-btn", "Got it");
  ok.type = "button";
  pressable(ok, { onPress: () => ctx.run("missed.seen") });
  const name = el("h2");
  const root = el(
    "div",
    "slot-missed",
    el("div", "missed-head", name, match),
    list,
    el("div", "missed-foot", note, ok),
  );

  /** As many as there is room for, the ones that matter most first. */
  const fill = () => {
    const missed = ctx.store.get("missed");
    if (!missed?.messages.length || !list.clientHeight) return;
    let n = missed.messages.length;
    do list.replaceChildren(...pick(missed.messages, n).map(messageNode));
    while (list.scrollHeight > list.clientHeight && --n > 0);
    const left = missed.total - n;
    // After a long focus the chat page no longer has them all.
    if (missed.from === "focus") setText(note, left > 0 ? `and ${left} more` : "");
    else setText(note, `${left > 0 ? `${left} more in Chat. ` : ""}Clears when the next round starts`);
  };
  new ResizeObserver(fill).observe(list);

  const head = () => {
    const focus = ctx.store.get("missed")?.from === "focus";
    const { map, score } = (focus ? null : ctx.store.get("show")?.cs2) ?? {};
    setText(name, focus ? "While you were focused" : "While you were alive");
    setText(match, map ? `${map}${score ? ` ${score.us} – ${score.them}` : ""}` : "");
  };
  ctx.sub("missed", () => {
    changed();
    head();
    fill();
  });
  ctx.sub("show", head);
  return { root, wants: () => !!ctx.store.get("missed")?.messages.length, shown: fill };
};
