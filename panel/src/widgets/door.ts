// A door on the home screen: opens another page, and says one live thing about what is behind it.

import type { DoorFact } from "../../../shared/deck.ts";
import type { Topic } from "../../../shared/protocol.ts";
import { agentsFact } from "../agents.ts";
import { el, setText, vibrate } from "../dom.ts";
import { percentOf } from "../format.ts";
import { icon, isIconName } from "../icons.ts";
import type { Store } from "../store.ts";
import { tile, type Def, type WidgetContext } from "./context.ts";

interface Fact {
  text: string;
  tone?: "live" | "away" | "warn";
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
        return { text: `${brb ? "On a break" : "Live"}, ${obs.stream?.timecode ?? "00:00:00"}`, tone: brb ? "away" : "live" };
      }
      if (show?.missing.length) return { text: "Set up your scenes", tone: "warn" };
      return { text: obs.streamError ? "Didn't go live" : "Ready to go live", tone: obs.streamError ? "warn" : undefined };
    },
  },
  pc: {
    topics: ["system", "gpu", "battery"],
    read: (s) => {
      const sys = s.get("system");
      const gpu = s.get("gpu");
      if (!sys) return { text: "Waiting for the PC" };
      if (gpu?.temp && gpu.temp >= 85) return { text: `GPU is hot, ${Math.round(gpu.temp)}°C`, tone: "warn" };
      const ram = percentOf(sys.ramUsed, sys.ramTotal);
      if (ram >= 92) return { text: `Memory is full, ${Math.round(ram)}%`, tone: "warn" };
      return { text: `CPU ${Math.round(sys.cpu)}%${gpu ? `, GPU ${Math.round(gpu.util)}%` : ""}` };
    },
  },
  agents: {
    topics: ["agents"],
    read: (s) => {
      const { text, calls } = agentsFact(s.get("agents"));
      return { text, tone: calls ? "away" : undefined };
    },
  },
};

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
    const { topics, read } = FACTS[def.fact];
    const update = () => {
      const { text, tone } = read(ctx.store);
      setText(fact, text);
      root.dataset.tone = tone ?? "";
    };
    for (const topic of topics) ctx.sub(topic, update);
  }
  return root;
}
