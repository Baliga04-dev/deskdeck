// Ready-written stream details: pick the kind of night, pick a title, and copy each part to the PC's
// clipboard to paste into Restream or Twitch.

import type { KitPart } from "../../../shared/deck.ts";
import type { KitSet } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

const PARTS: { part: KitPart; label: string; what: (s: KitSet) => string; done: string }[] = [
  { part: "title", label: "Title", what: () => "For Twitch and YouTube", done: "Title copied. Paste it on your PC" },
  { part: "description", label: "Description", what: (s) => `${s.description.split("#").length - 1} hashtags at the end`, done: "Description copied. Paste it on your PC" },
  { part: "twitchTags", label: "Twitch tags", what: (s) => s.twitchTags.slice(0, 4).join(", "), done: "Twitch tags copied. Paste them on your PC" },
  { part: "youtubeTags", label: "YouTube tags", what: (s) => s.youtubeTags.slice(0, 3).join(", "), done: "YouTube tags copied. Paste them on your PC" },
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

  let drawn = "";
  ctx.sub("kit", (k) => {
    const chosen = k?.sets.find((s) => s.id === k.set);
    problem.hidden = !k?.error;
    setText(problem, k?.error ?? "");
    const key = JSON.stringify(k);
    if (key === drawn || !k) return;
    drawn = key;
    sets.replaceChildren(
      ...k.sets.map((s) => {
        const b = el("button", `seg${s.id === k.set ? " on" : ""}`, s.label);
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(s.id === k.set));
        pressable(b, { onPress: () => ctx.run("kit.pick", { set: s.id }) });
        return b;
      }),
    );
    titles.replaceChildren(
      ...(chosen?.titles ?? []).map((t, i) => {
        const b = el("button", `kit-title${i === k.title ? " on" : ""}`, t);
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(i === k.title));
        pressable(b, { onPress: () => ctx.run("kit.title", { index: i }) });
        return b;
      }),
    );
    for (const c of copies) {
      c.b.disabled = !chosen;
      setText(c.hint, chosen ? c.what(chosen) : "");
    }
  });
  return root;
}
