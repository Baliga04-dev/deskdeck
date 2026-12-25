// The Agents page: one sentence that says whether a coding agent needs you, and next to it how the others are doing.

import { isRunning } from "../../../shared/focus.ts";
import type { AgentSession, AgentsState } from "../../../shared/protocol.ts";
import { callers, held, howLong, wantsYou } from "../agents.ts";
import { el } from "../dom.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

const ago = (s: AgentSession) => {
  const time = howLong(Date.now() - s.since);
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
    const n = held(state).length;
    const until = focus ? "the timer ends" : "you're out";
    return {
      big: focus ? "You're focusing" : "You're in a round",
      small: n ? plural(n, `One of them has something for you. It can wait until ${until}.`, `# of them have something for you. They can wait until ${until}.`) : "Nothing is waiting for you.",
    };
  }
  const working = state.sessions.filter((s) => s.state === "working").length;
  if (working) return { big: "Nothing needs you", small: plural(working, "One agent is working.", "# agents are working.") };
  const waiting = state.sessions.filter(wantsYou).length;
  if (!waiting) return { big: "All finished", small: "It's your turn." };
  return { big: "Nothing new", small: plural(waiting, "You've seen what it said. It's still waiting for you.", "You've seen what they said. They're still waiting for you.") };
}

export function agentsWidget(def: Def<"agents">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "agents");

  const empty = () =>
    el(
      "div",
      "ag-main",
      el("p", "ag-big", "No agents running"),
      el("p", "ag-small", "Start Claude Code on your PC and it shows up here. The first time, run ", el("code", "", "npm run agents"), " in the DeskDeck folder."),
    );

  const asking = (s: AgentSession, more: number) => {
    const ok = el("button", "pill-btn", "Got it");
    ok.type = "button";
    pressable(ok, { onPress: () => ctx.run("agents.seen", { session: s.id }) });
    return el(
      "div",
      "ag-main calls",
      el("p", "ag-who", ASKS[s.state](s.name)),
      el("p", "ag-big", s.what ?? "Have a look at its window"),
      el("p", "ag-small", `${s.state === "stopped" ? `Stopped ${ago(s)}.` : `Asked ${ago(s)}. Answer it on the PC.`}${more ? ` ${plural(more, "One more after this.", "# more after this.")}` : ""}`),
      ok,
    );
  };

  const row = (s: AgentSession, calls: boolean) =>
    el(
      "li",
      `ag-row${calls ? " calls" : ""}${s.state === "done" ? " done" : ""}`,
      el("span", "ag-name", s.name),
      el("span", "ag-time", howLong(Date.now() - s.since)),
      el("span", "ag-what", rowText(s)),
    );

  let shown = "";
  const update = () => {
    const state = ctx.store.get("agents");
    // Rebuilt only when a word changes: a button must not be swapped out under a finger.
    const focus = isRunning(ctx.store.get("focus"));
    const key = JSON.stringify([state, focus, state?.sessions.map((s) => howLong(Date.now() - s.since))]);
    if (key === shown) return;
    shown = key;
    if (!state?.sessions.length) {
      root.replaceChildren(empty());
      return;
    }
    const calling = callers(state);
    const first = calling[0];
    const others = state.sessions.filter((s) => s !== first);
    const words = first ? null : calm(state, focus);
    root.replaceChildren(
      first ? asking(first, calling.length - 1) : el("div", "ag-main", el("p", "ag-big", words!.big), el("p", "ag-small", words!.small)),
      ...(others.length ? [el("ul", "ag-list", ...others.map((s) => row(s, calling.includes(s))))] : []),
    );
  };
  ctx.sub("agents", update);
  ctx.sub("focus", update);
  ctx.every(10_000, update);
  return root;
}
