// The Agents page: one sentence that says whether a coding agent needs you, and next to it how the others are doing.
// On the phone that may answer Claude Code, a question takes the page, with the keys to answer it.

import { isRunning } from "../../../shared/focus.ts";
import type { AgentSession, AgentsState } from "../../../shared/protocol.ts";
import { callers, held, howLong, wantsYou } from "../agents.ts";
import { el, setText } from "../dom.ts";
import { askCard } from "./ask.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

const ago = (s: AgentSession, now: number) => {
  const time = howLong(now - s.since);
  return time === "just now" ? time : `${time} ago`;
};

/** Above the question: whose it is. */
export const ASKS: Record<AgentSession["state"], (name: string) => string> = {
  permission: (name) => `${name} needs a yes`,
  question: (name) => `${name} has a question`,
  stopped: (name) => `${name} stopped`,
  working: (name) => `${name} is working`,
  done: (name) => `${name} finished`,
};

function rowText(s: AgentSession): string {
  switch (s.state) {
    case "permission":
      return s.what ? `Needs a yes: ${s.what}` : "Needs a yes";
    case "question":
      return s.what ?? "Has a question";
    case "stopped":
      return s.what ? `Stopped: ${s.what}` : "Stopped";
    case "working":
      return s.what ?? "Working";
    case "done":
      return "Finished";
  }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace("#", String(n)));

/** The sentence when no agent has the word. */
function calm(state: AgentsState, focus: boolean): { big: string; small: string } {
  if (state.quiet) {
    const until = focus ? "the timer ends" : "you're out";
    return {
      big: focus ? "You're focusing" : "You're in a round",
      small: held(state).length ? plural(held(state).length, `One agent needs you. It waits until ${until}.`, `# agents need you. They wait until ${until}.`) : "No agent is waiting for you.",
    };
  }
  const working = state.sessions.filter((s) => s.state === "working").length;
  if (working) return { big: "Nothing needs you", small: plural(working, "One agent is working.", "# agents are working.") };
  const waiting = state.sessions.filter(wantsYou).length;
  if (!waiting) return { big: "All finished", small: "It's your turn." };
  return { big: "Nothing new", small: plural(waiting, "One agent still waits for your answer.", "# agents still wait for your answer.") };
}

export function agentsWidget(def: Def<"agents">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "agents");
  // Made once and only given new words: a button must not be swapped out under a finger, nor a list you scrolled go
  // back to its top because a minute went by.
  const who = el("p", "ag-who");
  const big = el("p", "ag-big");
  const small = el("p", "ag-small");
  const start = el(
    "p",
    "ag-small",
    "Start Claude Code on your PC and you see it here. The first time, run ",
    el("code", "", "npm run agents"),
    " in the DeskDeck folder.",
  );
  const ok = el("button", "pill-btn", "Got it");
  ok.type = "button";
  let first: AgentSession | undefined;
  pressable(ok, { onPress: () => (first ? ctx.run("agents.seen", { session: first.id }) : undefined) });
  const main = el("div", "ag-main", who, big, small, start, ok);
  const list = el("ul", "ag-list");
  const card = askCard(ctx);
  root.append(main, list, card.root);

  /** By the PC's clock, which `since` is from: the phone's can be minutes off. */
  const howLongSince = (s: AgentSession) => howLong(ctx.store.now() - s.since);
  const row = (s: AgentSession, calls: boolean) =>
    el(
      "li",
      `ag-row${calls ? " calls" : ""}${s.state === "done" ? " done" : ""}`,
      el("span", "ag-name", s.name),
      el("span", "ag-time", howLongSince(s)),
      el("span", "ag-what", rowText(s)),
    );

  const asked = (s: AgentSession, more: number, here: boolean) =>
    `${s.state === "stopped" ? `Stopped ${ago(s, ctx.store.now())}.` : `Asked ${ago(s, ctx.store.now())}.${here ? "" : " Answer it on the PC."}`}${more ? ` ${plural(more, "One more after this.", "# more after this.")}` : ""}`;

  let shown = "";
  const update = () => {
    const state = ctx.store.get("agents");
    const sessions = state?.sessions ?? [];
    const focus = isRunning(ctx.store.get("focus"));
    const calling = callers(state);
    first = calling[0];
    const ask = first && ctx.store.get("asks")?.find((a) => a.session === first!.id);
    root.classList.toggle("answering", !!ask);
    main.hidden = !!ask;
    card.root.hidden = !ask;
    if (ask) card.show(ask, { who: ASKS[first!.state](first!.name), when: asked(first!, calling.length - 1, true) }, () => ctx.run("agents.seen", { session: ask.session }));
    else card.clear();
    const words = first ? { big: first.what ?? "Look at its window on the PC", small: asked(first, calling.length - 1, false) } : sessions.length ? calm(state!, focus) : { big: "No agents running", small: "" };
    main.classList.toggle("calls", !!first);
    setText(who, first ? ASKS[first.state](first.name) : "");
    setText(big, words.big);
    setText(small, words.small);
    who.hidden = ok.hidden = !first;
    small.hidden = !sessions.length;
    start.hidden = sessions.length > 0;

    const others = sessions.filter((s) => s !== first);
    list.hidden = !others.length || !!ask;
    const key = JSON.stringify(others.map((s) => [s.name, rowText(s), s.state, calling.includes(s), howLongSince(s)]));
    if (key === shown) return;
    shown = key;
    list.replaceChildren(...others.map((s) => row(s, calling.includes(s))));
  };
  ctx.sub("agents", update);
  ctx.sub("asks", update);
  ctx.sub("focus", update);
  ctx.every(10_000, update);
  return root;
}
