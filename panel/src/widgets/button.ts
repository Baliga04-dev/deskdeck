// A button that runs one action. Optional press-and-hold, and a light that follows any state value.

import type { Topic } from "../../../shared/protocol.ts";
import { TOPICS } from "../../../shared/protocol.ts";
import { el } from "../dom.ts";
import { icon, isIconName } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

/** A named icon from icons.ts, or the text itself (an emoji or a letter). */
export function glyph(name: string | undefined): HTMLElement | null {
  if (!name) return null;
  if (isIconName(name)) return el("span", "chip", icon(name));
  return el("span", "chip text-glyph", name);
}

export function buttonWidget(def: Def<"button">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "btn", "button");
  const label = def.label ?? def.action;
  root.setAttribute("aria-label", def.hold ? `${label} (press and hold)` : label);
  if (def.hold) root.append(el("span", "hold-fill"));
  root.append(...[glyph(def.icon), el("span", "text", label), def.hold ? el("span", "hold-hint", "Hold") : null].filter((n) => n !== null));

  pressable(root, { hold: def.hold, onPress: () => ctx.run(def.action, def.args) });

  if (def.activeWhen) {
    const path = def.activeWhen;
    const topic = path.split(".")[0] as Topic;
    if ((TOPICS as readonly string[]).includes(topic)) {
      ctx.sub(topic, () => {
        const on = Boolean(ctx.store.path(path));
        root.classList.toggle("active", on);
        root.setAttribute("aria-pressed", String(on));
      });
    }
  }
  return root;
}

export function spacerWidget(): HTMLElement {
  const node = el("div", "spacer");
  node.setAttribute("aria-hidden", "true");
  return node;
}
