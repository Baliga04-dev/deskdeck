// Ready-written stream details: pick the kind of night, pick a title, and copy each part to the PC's
// clipboard to paste into Restream or Twitch.

import type { KitPart } from "../../../shared/deck.ts";
import type { KitSet } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

const hashtags = (n: number) => (n === 0 ? "No hashtags" : n === 1 ? "1 hashtag at the end" : `${n} hashtags at the end`);

const PARTS: { part: KitPart; label: string; what: (s: KitSet) => string; done: string }[] = [
  { part: "title", label: "Copy title", what: () => "For Twitch and YouTube", done: "Title copied. Paste it on your PC." },
  { part: "description", label: "Copy description", what: (s) => hashtags(s.description.split("#").length - 1), done: "Description copied. Paste it on your PC." },
  { part: "twitchTags", label: "Copy Twitch tags", what: (s) => s.twitchTags.slice(0, 4).join(", "), done: "Twitch tags copied. Paste them on your PC." },
  { part: "youtubeTags", label: "Copy YouTube tags", what: (s) => s.youtubeTags.slice(0, 3).join(", "), done: "YouTube tags copied. Paste them on your PC." },
];

export function streamKitWidget(def: Def<"stream-kit">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "stream-kit bare");
  const sets = el("div", "segs");
  sets.setAttribute("role", "radiogroup");
  sets.setAttribute("aria-label", "What you're playing");
  const titles = el("div", "kit-titles");
  titles.setAttribute("role", "radiogroup");
  titles.setAttribute("aria-label", "Title");
  const problem = el("p", "kit-problem");

  const copies = PARTS.map(({ part, label, what, done }) => {
    const hint = el("span", "copy-hint");
    const svg = icon("copy");
    const b = el("button", "copy", svg, el("span", "copy-words", el("span", "lbl", label), hint));
    b.type = "button";
    let timer: number | undefined;
    pressable(b, {
      onPress: async () => {
        if (!(await ctx.run("kit.copy", { part }))) return;
        ctx.toast(done);
        b.classList.add("done");
        setIcon(svg, "check");
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          b.classList.remove("done");
          setIcon(svg, "copy");
        }, 4000);
      },
    });
    return { b, hint, what };
  });
  const links = (def.links ?? []).map(({ label, action }) => {
    const b = el("button", "text-btn", icon("openApp"), el("span", "lbl", label));
    b.type = "button";
    pressable(b, { onPress: () => ctx.run(action) });
    return b;
  });
  root.append(
    el("div", "kit-left", sets, titles, problem),
    el("div", "kit-right", ...copies.map((c) => c.b), links.length ? el("div", "kit-sites", ...links) : null),
  );

  const choice = (label: string, onPress: () => Promise<unknown>) => {
    const b = el("button", "", label);
    b.type = "button";
    b.setAttribute("role", "radio");
    pressable(b, { onPress });
    return b;
  };
  const mark = (list: HTMLElement, className: string, chosen: number) =>
    [...list.children].forEach((b, i) => {
      b.className = className;
      b.classList.toggle("on", i === chosen);
      b.setAttribute("aria-checked", String(i === chosen));
    });

  let drawn = "";
  ctx.sub("kit", (k) => {
    const chosen = k?.sets.find((s) => s.id === k.set);
    problem.hidden = !k?.error;
    setText(problem, k?.error ?? "");
    if (!k) return;
    // Picking only moves the highlight; new buttons are made when there is something new to show.
    const key = JSON.stringify([k.sets, k.set]);
    if (key !== drawn) {
      drawn = key;
      if (sets.children.length !== k.sets.length || k.sets.some((s, i) => sets.children[i]!.textContent !== s.label)) {
        sets.replaceChildren(...k.sets.map((s) => choice(s.label, () => ctx.run("kit.pick", { set: s.id }))));
      }
      titles.replaceChildren(...(chosen?.titles ?? []).map((t, i) => choice(t, () => ctx.run("kit.title", { index: i }))));
    }
    mark(sets, "seg", k.sets.findIndex((s) => s.id === k.set));
    mark(titles, "kit-title", k.title);
    for (const c of copies) {
      c.b.disabled = !chosen;
      setText(c.hint, chosen ? c.what(chosen) : "");
    }
  });
  return root;
}
