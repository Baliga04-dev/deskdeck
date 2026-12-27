// What Claude Code asks, in full, with the keys to answer it: only on the phone that may (agent/approver.ts).
// The command is the headline and Claude's own description of it a footnote, because the command is what will run. A yes
// takes a hold, and first the end of the text must have been on the screen.

import type { AgentAsk, AskPart, AskQuestion } from "../../../shared/protocol.ts";
import { el, setText, vibrate } from "../dom.ts";
import { isShown, pressable, type WidgetContext } from "./context.ts";

export interface AskCard {
  root: HTMLElement;
  /** `seen` puts it aside without answering. */
  show(ask: AgentAsk, words: { who: string; when: string }, seen: () => Promise<unknown>): void;
  clear(): void;
}

/** A browser likes to break a line after a hyphen, which would tear "--force" in two. */
const unbroken = (text: string): (string | Node)[] => text.split(/(\S*-\S*)/).map((bit, i) => (i % 2 ? el("span", "q-word", bit) : bit));

function partNode(part: AskPart, main: boolean): HTMLElement {
  const long = part.text.length > 240 ? "long" : part.text.length > 70 ? "" : "short";
  const text = part.kind
    ? el("div", `q-text q-${part.kind}`, ...part.text.replace(/\n$/, "").split("\n").map((line) => el("p", "", ...(line ? unbroken(line) : [" "]))))
    : el("p", `q-text${main ? ` q-main ${long}` : ""}`, ...(part.text ? unbroken(part.text) : ["(empty)"]));
  return el("section", "q-part", main && !part.kind ? null : el("h3", "", part.label), text);
}

/** The options of one question. Returns what is picked, as places in the list. */
function questionNode(q: AskQuestion, changed: () => void): { root: HTMLElement; picked: () => number[] } {
  const keys = q.options.map((o) => {
    const key = el("button", "q-option", el("b", "", o.label), o.about ? el("span", "", o.about) : null);
    key.type = "button";
    key.setAttribute("aria-pressed", "false");
    return key;
  });
  const isOn = (key: Element) => key.getAttribute("aria-pressed") === "true";
  for (const key of keys) {
    key.addEventListener("click", () => {
      vibrate(8);
      const on = q.several ? !isOn(key) : true;
      if (!q.several) for (const other of keys) other.setAttribute("aria-pressed", "false");
      key.setAttribute("aria-pressed", String(on));
      changed();
    });
  }
  const root = el("section", "q-part", el("h2", "q-ask", q.text), q.several ? el("p", "q-several", "Pick one or more") : null, el("div", "q-options", ...keys));
  return { root, picked: () => keys.flatMap((key, i) => (isOn(key) ? [i] : [])) };
}

export function askCard(ctx: WidgetContext): AskCard {
  const who = el("p", "ag-who");
  const when = el("p", "q-when");
  const all = el("div", "q-all");
  const keys = el("div", "q-keys");
  const root = el("div", "ag-ask", el("div", "q-head", who, when), all, keys);
  let id = "";
  let letGo = () => {};
  /** Looks again whether the yes can be given. */
  let check = () => {};

  const key = (label: string, className: string, onPress: () => Promise<unknown> | void, hold = false) => {
    const hint = el("span", "hold-hint");
    const node = el("button", `pill-btn ${className}`, hold ? el("i", "hold-fill") : null, el("span", "", label), hint);
    node.type = "button";
    return { node, hint, cancel: pressable(node, { hold, onPress }) };
  };

  const build = (ask: AgentAsk, seen: () => Promise<unknown>) => {
    const later = key("Answer on the PC", "q-later", seen);
    if (ask.questions.length) {
      const questions = ask.questions.map((q) => questionNode(q, () => check()));
      const send = key("Send answer", "q-yes", () => ctx.answer(ask.id, true, questions.map((q) => q.picked())));
      check = () => {
        const left = questions.filter((q) => !q.picked().length).length;
        send.node.disabled = left > 0;
        setText(send.hint, !left ? "" : questions.length === 1 ? "Pick one first" : `${left} left to pick`);
      };
      all.replaceChildren(...questions.map((q) => q.root), el("p", "q-several", "For an answer of your own, go to the PC."));
      keys.replaceChildren(send.node, later.node);
    } else {
      const yes = key("Allow", "q-yes", () => ctx.answer(ask.id, true), true);
      const no = key("Deny", "q-no", () => ctx.answer(ask.id, false));
      letGo = yes.cancel;
      let read = false;
      check = () => {
        read ||= isShown(all) && all.clientHeight > 0 && all.scrollTop + all.clientHeight >= all.scrollHeight - 4;
        yes.node.disabled = !read;
        setText(yes.hint, read ? "Hold" : "Read to the end first");
        all.classList.toggle("more", !read);
      };
      all.replaceChildren(...ask.parts.map((p, i) => partNode(p, i === 0)));
      keys.replaceChildren(yes.node, no.node, later.node);
    }
    all.scrollTop = 0;
    check();
  };
  all.addEventListener("scroll", () => check(), { passive: true });
  new ResizeObserver(() => check()).observe(all);

  const clear = () => {
    // The keys go with their question: a finger that is already down must not answer the next one.
    letGo();
    letGo = check = () => {};
    id = "";
    all.replaceChildren();
    keys.replaceChildren();
  };
  return {
    root,
    clear,
    show(ask, words, seen) {
      setText(who, words.who);
      setText(when, words.when);
      if (ask.id === id) return;
      clear();
      id = ask.id;
      build(ask, seen);
    },
  };
}
