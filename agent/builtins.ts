// Built-in actions the phone can call by name without any config, e.g. "media.next",
// "volume.set" {level}, "obs.setScene" {scene}. Configured actions never contain a dot, so the
// two namespaces cannot collide.

import {
  CAMERA_SIZES,
  CAMERA_SPOTS,
  FOCUS_COMMANDS,
  GAME_FITS,
  KIT_COMMANDS,
  KIT_PARTS,
  MEDIA_COMMANDS,
  MIC_COMMANDS,
  MIXER_COMMANDS,
  OBS_COMMANDS,
  POWER_COMMANDS,
  RECAP_COMMANDS,
  SHOW_COMMANDS,
  SHOW_VIEWS,
  VOLUME_COMMANDS,
  type ActionDef,
  type FocusCommand,
  type KitCommand,
  type MediaCommand,
  type MicCommand,
  type MixerCommand,
  type ObsCommand,
  type PowerCommand,
  type RecapCommand,
  type ShowCommand,
  type VolumeCommand,
} from "../shared/deck.ts";
import type { ActionArgs } from "../shared/protocol.ts";

const MAX_NAME = 200;

function includes<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

export function stringArg(args: ActionArgs, key: string, max = MAX_NAME): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`needs a "${key}" text argument`);
  if (value.length > max) throw new Error(`"${key}" is longer than ${max} characters`);
  return value;
}

function choiceArg<T extends string>(args: ActionArgs, key: string, options: readonly T[]): T {
  const value = args[key];
  if (typeof value !== "string" || !includes(options, value)) throw new Error(`"${key}" must be one of: ${options.join(", ")}`);
  return value;
}

export function booleanArg(args: ActionArgs, key: string): boolean {
  const value = args[key];
  if (typeof value !== "boolean") throw new Error(`needs a "${key}" true/false argument`);
  return value;
}

export function numberArg(args: ActionArgs, key: string, min: number, max: number): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`needs a "${key}" number argument`);
  if (value < min || value > max) throw new Error(`"${key}" must be between ${min} and ${max}`);
  return value;
}

/**
 * Resolves a built-in action name to a definition. Returns null when the name has no dot
 * (so it is a configured action). Throws when it looks built-in but is not valid.
 */
export function resolveBuiltin(name: string, args: ActionArgs = {}): ActionDef | null {
  const dot = name.indexOf(".");
  if (dot < 0) return null;
  const group = name.slice(0, dot);
  const command = name.slice(dot + 1);
  const unknown = () => new Error(`unknown built-in action "${name}"`);

  switch (group) {
    case "media":
      if (!includes<MediaCommand>(MEDIA_COMMANDS, command)) throw unknown();
      return { type: "media", command };
    case "volume": {
      if (!includes<VolumeCommand>(VOLUME_COMMANDS, command)) throw unknown();
      if (command === "set") return { type: "volume", command, level: numberArg(args, "level", 0, 100) };
      const step = args.step === undefined ? undefined : numberArg(args, "step", 1, 50);
      return step === undefined ? { type: "volume", command } : { type: "volume", command, step };
    }
    case "mic":
      if (!includes<MicCommand>(MIC_COMMANDS, command)) throw unknown();
      if (command === "set") return { type: "mic", command, level: Math.round(numberArg(args, "level", 0, 100)) };
      return { type: "mic", command };
    case "obs": {
      if (!includes<ObsCommand>(OBS_COMMANDS, command)) throw unknown();
      if (command === "setScene") return { type: "obs", command, scene: stringArg(args, "scene") };
      if (command === "toggleMute") return { type: "obs", command, input: stringArg(args, "input") };
      if (command === "setVolume") {
        return { type: "obs", command, input: stringArg(args, "input"), value: Math.round(numberArg(args, "value", 0, 100)) };
      }
      if (command === "moment") {
        const scene = stringArg(args, "scene");
        if (args.input === undefined) return { type: "obs", command, scene };
        return { type: "obs", command, scene, input: stringArg(args, "input"), mute: booleanArg(args, "mute") };
      }
      return { type: "obs", command };
    }
    case "power":
      if (!includes<PowerCommand>(POWER_COMMANDS, command)) throw unknown();
      return { type: "power", command };
    case "show":
      if (!includes<ShowCommand>(SHOW_COMMANDS, command)) throw unknown();
      if (command === "view") return { type: "show", command, view: choiceArg(args, "view", SHOW_VIEWS) };
      if (command === "fit") return { type: "show", command, fit: choiceArg(args, "fit", GAME_FITS) };
      if (command === "camera") {
        const def: ActionDef = { type: "show", command };
        if (args.on !== undefined) def.on = booleanArg(args, "on");
        if (args.spot !== undefined) def.spot = choiceArg(args, "spot", CAMERA_SPOTS);
        if (args.size !== undefined) def.size = choiceArg(args, "size", CAMERA_SIZES);
        if (def.on === undefined && !def.spot && !def.size) throw new Error('needs "on", "spot" or "size"');
        return def;
      }
      return { type: "show", command };
    case "kit":
      if (!includes<KitCommand>(KIT_COMMANDS, command)) throw unknown();
      if (command === "pick") return { type: "kit", command, set: stringArg(args, "set", 40) };
      if (command === "title") return { type: "kit", command, index: Math.round(numberArg(args, "index", 0, 50)) };
      return { type: "kit", command, part: choiceArg(args, "part", KIT_PARTS) };
    case "agents":
      if (command !== "seen") throw unknown();
      return { type: "agents", command, session: stringArg(args, "session") };
    case "missed":
      if (command !== "seen") throw unknown();
      return { type: "missed", command };
    case "mixer":
      if (!includes<MixerCommand>(MIXER_COMMANDS, command)) throw unknown();
      if (command === "watch") return { type: "mixer", command };
      if (command === "toggleMute") return { type: "mixer", command, app: stringArg(args, "app") };
      return { type: "mixer", command, app: stringArg(args, "app"), level: Math.round(numberArg(args, "level", 0, 100)) };
    case "focus":
      if (!includes<FocusCommand>(FOCUS_COMMANDS, command)) throw unknown();
      if (command === "start" || command === "add") return { type: "focus", command, minutes: Math.round(numberArg(args, "minutes", 1, 240)) };
      return { type: "focus", command };
    case "recap":
      if (!includes<RecapCommand>(RECAP_COMMANDS, command)) throw unknown();
      return { type: "recap", command };
    default:
      throw unknown();
  }
}

export const BUILTIN_EXAMPLES = [
  "media.playpause",
  "media.next",
  "media.previous",
  "volume.up",
  "volume.down",
  "volume.toggleMute",
  "volume.set {level}",
  "mic.toggle",
  "mic.set {level}",
  "mixer.set {app, level}",
  "mixer.toggleMute {app}",
  "focus.start {minutes}",
  "focus.end",
  "obs.toggleStream",
  "obs.toggleRecord",
  "obs.saveReplay",
  "obs.setScene {scene}",
  "obs.toggleMute {input}",
  "obs.setVolume {input, value}",
  "obs.moment {scene, input?, mute?}",
  "obs.launch",
  "show.view {view}",
  "show.auto",
  "show.back",
  "show.camera {on?, spot?, size?}",
  "show.fit {fit}",
  "show.setup",
  "kit.copy {part}",
  "power.lock",
  "power.sleep",
  "power.shutdown",
  "power.restart",
  "power.cancel",
];
