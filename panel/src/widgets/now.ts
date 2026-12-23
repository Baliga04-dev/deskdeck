// The one place on the home screen that changes. Out of a round it shows what you missed while you were alive; an agent
// that needs you is on top of that, or on top of the song. The rest of the time it is the song.

import { pick } from "../../../shared/missed.ts";
import { callers } from "../agents.ts";
import { el, setText } from "../dom.ts";
import { icon } from "../icons.ts";
import { ASKS } from "./agents.ts";
import { messageNode } from "./chat.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";
import { mediaWidget } from "./media.ts";

export function nowWidget(def: Def<"now">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "slot bare");

  // ---- an agent needs you: opens the Agents page, which says it in full
  const who = el("span", "ask-who");
  const what = el("span", "ask-what");
  const others = el("span", "ask-more");
  const ask = el("button", "ask", icon("terminal"), el("span", "ask-words", who, what), others);
  ask.type = "button";
  pressable(ask, {
    onPress: () => {
      const page = ctx.pageWith("agents");
      if (page) return ctx.open(page);
      const first = callers(ctx.store.get("agents"))[0];
      if (first) return ctx.run("agents.seen", { session: first.id });
    },
  });

  // ---- what chat said meanwhile
  const match = el("span", "missed-match");
  const head = el("div", "missed-head", el("h2", "", "While you were alive"), match);
  const list = el("ul", "missed-list");
  const note = el("span");
  const ok = el("button", "t-btn", "Got it");
  ok.type = "button";
  pressable(ok, { onPress: () => ctx.run("missed.seen") });
  const foot = el("div", "missed-foot", note, ok);

  const song = mediaWidget({ type: "media", x: 1, y: 1 }, ctx, { progress: true });
  root.append(head, ask, list, foot, song);

  /** As many as there is room for, the ones that matter most first. */
  const fill = () => {
    const missed = ctx.store.get("missed");
    if (!missed?.messages.length || !list.clientHeight) return;
    let n = missed.messages.length;
    do list.replaceChildren(...pick(missed.messages, n).map(messageNode));
    while (list.scrollHeight > list.clientHeight && --n > 0);
    const left = missed.total - n;
    setText(note, `${left > 0 ? `${left} more in Chat. ` : ""}Clears when the next round starts`);
  };
  new ResizeObserver(fill).observe(list);

  const update = () => {
    const calling = callers(ctx.store.get("agents"));
    const missed = ctx.store.get("missed")?.messages.length ?? 0;
    const first = calling[0];
    ask.hidden = !first;
    if (first) {
      setText(who, ASKS[first.state](first.name));
      setText(what, first.what ?? "Have a look at its window");
      setText(others, calling.length > 1 ? `${calling.length - 1} more` : "");
    }
    head.hidden = list.hidden = foot.hidden = !missed;
    song.hidden = missed > 0;
    root.classList.toggle("asks", !!first);
  };
  ctx.sub("agents", update);
  ctx.sub("missed", () => {
    update();
    fill();
  });
  ctx.sub("show", (s) => {
    const { map, score } = s?.cs2 ?? {};
    setText(match, map ? `${map}${score ? ` ${score.us} – ${score.them}` : ""}` : "");
  });
  return root;
}
