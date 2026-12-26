// A door on the home screen: opens another page, and says one live thing about what is behind it.

import type { DoorFact } from "../../../shared/deck.ts";
import type { Topic } from "../../../shared/protocol.ts";
import { agentsFact, held } from "../agents.ts";
import { el, setText, vibrate } from "../dom.ts";
import { percentOf } from "../format.ts";
import { icon, isIconName } from "../icons.ts";
import type { Store } from "../store.ts";
import { tile, type Def, type WidgetContext } from "./context.ts";

interface Fact {
  text: string;
  tone?: "live" | "away" | "warn";
  /** The same in a word, for a key on the rail. Only what you'd look for there: the rail is quiet otherwise. */
  short?: string;
}

const FACTS: Record<DoorFact, { topics: Topic[]; read: (s: Store) => Fact }> = {
  stream: {
    topics: ["obs", "show"],
    read: (s) => {
      const obs = s.get("obs");
      const show = s.get("show");
      if (!obs?.connected) return { text: obs?.canLaunch ? "OBS isn't open" : "OBS isn't connected" };
      if (obs.streaming) {
        const brb = show?.view === "brb";
        const time = obs.stream?.timecode ?? "00:00:00";
        return { text: `${brb ? "On a break" : "Live"}, ${time}`, tone: brb ? "away" : "live", short: time };
      }
      if (show?.missing.length) return { text: "Set up your scenes", tone: "warn", short: "Set up" };
      if (obs.streamError) return { text: "Didn't go live", tone: "warn", short: "Not live" };
      return { text: "Ready to go live" };
    },
  },
  pc: {
    topics: ["system", "gpu", "battery"],
    read: (s) => {
      const sys = s.get("system");
      const gpu = s.get("gpu");
      if (!sys) return { text: "Waiting for the PC" };
      if (gpu?.temp && gpu.temp >= 85) return { text: `GPU is hot, ${Math.round(gpu.temp)}°C`, tone: "warn", short: `GPU ${Math.round(gpu.temp)}°` };
      const ram = percentOf(sys.ramUsed, sys.ramTotal);
      if (ram >= 92) return { text: `Memory is almost full, ${Math.round(ram)}%`, tone: "warn", short: `RAM ${Math.round(ram)}%` };
      return { text: `CPU ${Math.round(sys.cpu)}%${gpu ? `, GPU ${Math.round(gpu.util)}%` : ""}` };
    },
  },
  agents: {
    topics: ["agents"],
    read: (s) => {
      const state = s.get("agents");
      const { text, calls } = agentsFact(state);
      return { text, tone: calls ? "away" : undefined, short: state && held(state).length ? text : undefined };
    },
  },
};

/** Calls `show` with the door's fact, now and whenever it changes. */
export function watchFact(fact: DoorFact, ctx: WidgetContext, show: (fact: Fact) => void): void {
  const { topics, read } = FACTS[fact];
  for (const topic of topics) ctx.sub(topic, () => show(read(ctx.store)));
}

/** Empty margin left of each drawing, out of 24, so its edge can line up with the name under it. */
const ICON_INSET: Record<string, number> = { broadcast: 3, monitor: 1, apps: 4, chat: 2, terminal: 2 };

export function doorWidget(def: Def<"door">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "door", "button");
  root.dataset.page = def.page;
  root.style.setProperty("--inset", String(ICON_INSET[def.icon ?? ""] ?? 0));
  const fact = el("span", "door-fact", def.note ?? "");
  root.append(
    ...[isIconName(def.icon) ? icon(def.icon) : null, el("span", "door-words", el("span", "door-name", def.label ?? def.page), fact)].filter((n) => n !== null),
  );
  root.addEventListener("click", () => {
    vibrate(8);
    ctx.open(def.page);
  });
  if (def.fact) {
    watchFact(def.fact, ctx, ({ text, tone }) => {
      setText(fact, text);
      root.dataset.tone = tone ?? "";
    });
  }
  return root;
}
