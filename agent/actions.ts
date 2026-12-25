// Turns an action name from the phone into something happening on the PC.
// The phone can only name actions; definitions live in deck.jsonc on the PC.

import type { ActionDef, Deck } from "../shared/deck.ts";
import type { ActionArgs } from "../shared/protocol.ts";
import { resolveBuiltin } from "./builtins.ts";
import { createLogger } from "./log.ts";
import { parseCombo } from "./platform/keys.ts";
import type { Platform } from "./platform/types.ts";
import type { PowerControl } from "./power.ts";
import type { AgentsControl } from "./providers/agents.ts";
import type { FocusControl } from "./providers/focus.ts";
import type { MissedControl } from "./providers/missed.ts";
import type { MixerControl } from "./providers/mixer.ts";
import type { ObsControl } from "./providers/obs.ts";
import type { RecapControl } from "./providers/recap.ts";
import type { ShowControl } from "./providers/show.ts";
import type { KitControl } from "./show/kit.ts";

const log = createLogger("action");
const MAX_SEQUENCE_DEPTH = 4;

export interface ActionContext {
  platform: Platform;
  obs: ObsControl | null;
  power: Pick<PowerControl, "run">;
  show?: ShowControl | null;
  kit?: KitControl | null;
  agents?: AgentsControl | null;
  missed?: MissedControl | null;
  focus?: FocusControl | null;
  mixer?: MixerControl | null;
  recap?: RecapControl | null;
  deck: () => Deck;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ActionRegistry {
  #ctx: ActionContext;

  constructor(ctx: ActionContext) {
    this.#ctx = ctx;
  }

  /** Resolves a name (+ args for built-ins) to a definition. Throws a readable error if unknown. */
  resolve(name: string, args: ActionArgs = {}): ActionDef {
    if (typeof name !== "string" || name.length === 0 || name.length > 100) throw new Error("bad action name");
    const configured = Object.hasOwn(this.#ctx.deck().actions, name) ? this.#ctx.deck().actions[name] : undefined;
    if (configured) return configured;
    const builtin = resolveBuiltin(name, args);
    if (!builtin) throw new Error(`no action named "${name}"`);
    return builtin;
  }

  async run(name: string, args: ActionArgs = {}, depth = 0): Promise<void> {
    const def = this.resolve(name, args);
    const shown = Object.keys(args).length ? " " + JSON.stringify(args) : "";
    // Sent every few seconds while a phone looks at the preview or the mixer: not worth a log line.
    if (name !== "show.watch" && name !== "mixer.watch") log.info(`${name}${shown}`);
    await this.#execute(def, depth);
  }

  async #execute(def: ActionDef, depth: number): Promise<void> {
    const { platform, obs, power } = this.#ctx;
    switch (def.type) {
      case "launch":
        return platform.launch(def.path, def.args ?? []);
      case "url":
        return platform.openUrl(def.url);
      case "keys":
        return platform.sendKeys(parseCombo(def.combo));
      case "media":
        return platform.media(def.command);
      case "volume":
        return platform.volume(def.command, def.command === "set" ? def.level : def.step);
      case "mic":
        return platform.mic(def.command, def.level);
      case "obs":
        if (!obs) throw new Error('OBS control is turned off ("obs.enabled" in deck.jsonc)');
        return obs.run(def.command, { scene: def.scene, input: def.input, value: def.value, mute: def.mute });
      case "power":
        return power.run(def.command);
      case "show":
        if (!this.#ctx.show) throw new Error('Stream scenes are turned off ("show.enabled" and "obs.enabled" in deck.jsonc)');
        return this.#ctx.show.run(def);
      case "kit":
        if (!this.#ctx.kit) throw new Error("There are no stream details on this PC (config/stream.jsonc)");
        return this.#ctx.kit.run(def);
      case "agents":
        if (!this.#ctx.agents) throw new Error("There are no coding agents here");
        return this.#ctx.agents.run(def);
      case "missed":
        return this.#ctx.missed?.seen();
      case "focus":
        return this.#ctx.focus?.run(def);
      case "mixer":
        if (!this.#ctx.mixer) throw new Error("This PC has no volume mixer DeskDeck can reach");
        return this.#ctx.mixer.run(def);
      case "recap":
        return this.#ctx.recap?.run(def);
      case "sequence":
        if (depth >= MAX_SEQUENCE_DEPTH) throw new Error("sequences are nested too deeply");
        for (const [i, step] of def.steps.entries()) {
          if (i > 0 && def.delayMs) await sleep(def.delayMs);
          await this.run(step, {}, depth + 1);
        }
        return;
    }
  }
}
