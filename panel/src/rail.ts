// The keys on the edge of the screen: at home the doors; behind one of them Home and the pages you can switch to, or the
// other doors when there is only one page. Down the left side, or along the bottom when the phone is upright.

import type { DoorDef, PageDef } from "../../shared/deck.ts";
import { callers } from "./agents.ts";
import { el, setText, vibrate } from "./dom.ts";
import { icon, isIconName } from "./icons.ts";
import type { WidgetContext } from "./widgets/context.ts";
import { watchFact } from "./widgets/door.ts";

function key(className: string, name: string, iconName?: string): HTMLButtonElement {
  const node = el("button", `rail-key ${className}`, isIconName(iconName) ? icon(iconName) : null, el("span", "rail-name", name));
  node.type = "button";
  return node;
}

function doorKey(door: DoorDef, here: boolean, ctx: WidgetContext): HTMLElement {
  const name = door.label ?? door.page;
  const node = key("rail-door", name, door.icon);
  node.dataset.page = door.page;
  if (here) {
    node.classList.add("on");
    node.setAttribute("aria-current", "page");
  }
  node.addEventListener("click", () => {
    if (here) return;
    vibrate(8);
    ctx.open(door.page);
  });
  if (door.fact) {
    const short = el("span", "rail-fact");
    node.append(short);
    watchFact(door.fact, ctx, (fact) => {
      setText(short, fact.short ?? "");
      node.dataset.tone = fact.tone ?? "";
      // There is no room for the whole fact, so it is only read out.
      node.setAttribute("aria-label", `${name}: ${fact.text}`);
    });
  }
  return node;
}

/** Home, with how much there is to read there. With `calls` it also turns amber when an agent needs you. */
function homeKey(ctx: WidgetContext, goHome: () => void, calls = false): HTMLElement {
  const node = key("rail-home", "Home", "home");
  const count = el("span", "rail-count");
  node.append(count);
  node.addEventListener("click", goHome);
  const update = () => {
    const calling = calls ? callers(ctx.store.get("agents")).length : 0;
    const n = (ctx.store.get("missed")?.total ?? 0) + calling;
    count.hidden = n === 0;
    setText(count, n > 99 ? "99+" : String(n));
    node.dataset.tone = calling ? "away" : "";
    node.setAttribute("aria-label", `Home${n ? `, ${n} to read` : ""}${calling ? ". An agent needs you" : ""}`);
  };
  ctx.sub("missed", update);
  ctx.sub("agents", update);
  return node;
}

export interface RailOptions {
  home: PageDef;
  /** The pages of the section you are in. */
  section: PageDef[];
  portrait: boolean;
  goHome(): void;
  /** Makes a key switch to a page of this section. */
  wireTab(tab: HTMLButtonElement, page: PageDef): void;
}

export function railKeys(ctx: WidgetContext, { home, section, portrait, goHome, wireTab }: RailOptions): { keys: HTMLElement[]; tabs: HTMLElement[] } {
  const here = section[0]!;
  const doors = () => (home.rail ?? []).map((door) => doorKey(door, door.page === here.id, ctx));
  if (here === home) return { keys: doors(), tabs: [] };
  if (section.length === 1) return { keys: [homeKey(ctx, goHome), ...doors()], tabs: [] };
  const tabs = section.map((page) => {
    const tab = key("rail-tab", page.title, page.icon);
    wireTab(tab, page);
    return tab;
  });
  const list = el("div", "rail-tabs", ...tabs);
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-orientation", portrait ? "horizontal" : "vertical");
  // A key of its own for an agent that needs you would push the tabs aside just as you reach for one. Home says it: the question is there.
  return { keys: [homeKey(ctx, goHome, true), list], tabs };
}
