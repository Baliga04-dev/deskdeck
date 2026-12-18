// Turns an action name from the phone into something happening on the PC.
// The phone can only name actions; definitions live in deck.jsonc on the PC.

import type { ActionDef, Deck } from "../shared/deck.ts";
import type { ActionArgs } from "../shared/protocol.ts";
import { resolveBuiltin } from "./builtins.ts";
import { createLogger } from "./log.ts";
import { parseCombo } from "./platform/keys.ts";
import type { Platform } from "./platform/types.ts";
import type { PowerControl } from "./power.ts";
import type { ObsControl } from "./providers/obs.ts";
import type { ShowControl } from "./providers/show.ts";
import type { TigaControl } from "./providers/tiga.ts";
import type { KitControl } from "./show/kit.ts";

const log = createLogger("action");
const MAX_SEQUENCE_DEPTH = 4;

export interface ActionContext {
  platform: Platform;
  obs: ObsControl | null;
  power: Pick<PowerControl, "run">;
  tiga: TigaControl | null;
  show?: ShowControl | null;
  kit?: KitControl | null;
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
    // What someone asks Tiga stays out of the log; Tiga keeps its own history.
    const shown = def.type === "tiga" && def.command === "ask" ? "" : Object.keys(args).length ? " " + JSON.stringify(args) : "";
    // Sent every few seconds while a phone looks at the preview: not worth a log line.
    if (name !== "show.watch") log.info(`${name}${shown}`);
    await this.#execute(def, depth);
  }

  async #execute(def: ActionDef, depth: number): Promise<void> {
    const { platform, obs, power, tiga } = this.#ctx;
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
        return platform.mic(def.command);
      case "obs":
        if (!obs) throw new Error('OBS control is turned off ("obs.enabled" in deck.jsonc)');
        return obs.run(def.command, { scene: def.scene, input: def.input, value: def.value, mute: def.mute });
      case "power":
        return power.run(def.command);
      case "tiga":
        if (!tiga) throw new Error('Tiga is turned off ("tiga.enabled" in deck.jsonc)');
        return tiga.run(def);
      case "show":
        if (!this.#ctx.show) throw new Error('Stream scenes are turned off ("show.enabled" and "obs.enabled" in deck.jsonc)');
        return this.#ctx.show.run(def);
      case "kit":
        if (!this.#ctx.kit) throw new Error("There are no stream details on this PC (config/stream.jsonc)");
        return this.#ctx.kit.run(def);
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
