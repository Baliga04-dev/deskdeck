// Loads, validates and watches config/deck.jsonc, and owns config/secrets.json.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_MIC_INPUT,
  DEFAULT_MIXER,
  DEFAULT_MOMENTS,
  DOOR_FACTS,
  MAX_RAIL,
  MEDIA_COMMANDS,
  MIC_COMMANDS,
  OBS_COMMANDS,
  POWER_COMMANDS,
  VOLUME_COMMANDS,
  WIDGET_TYPES,
  type ActionDef,
  type Deck,
  type DoorDef,
  type PageDef,
  type WidgetDef,
} from "../shared/deck.ts";
import type { ActionArgs } from "../shared/protocol.ts";
import { readApprover, type ApproverRecord } from "./approver.ts";
import { resolveBuiltin } from "./builtins.ts";
import { normalizeTwitchChannel } from "./chat/twitch.ts";
import { normalizeYouTubeChannel } from "./chat/youtube.ts";
import { parseCombo } from "./platform/keys.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const CONFIG_DIR = join(ROOT, "config");
export const DECK_PATH = join(CONFIG_DIR, "deck.jsonc");
export const SECRETS_PATH = join(CONFIG_DIR, "secrets.json");

// ---------------------------------------------------------------------------------------------
// JSON with comments and trailing commas
// ---------------------------------------------------------------------------------------------

/** Removes // and /* *\/ comments and trailing commas, keeping line numbers intact. */
export function stripJsonc(text: string): string {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let noComments = "";
  let inString = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inString) {
      noComments += c;
      if (c === "\\") {
        noComments += src[i + 1] ?? "";
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      noComments += c;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      noComments += "\n";
    } else if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") noComments += "\n";
        i++;
      }
      i++; // skip the closing "/"
    } else {
      noComments += c;
    }
  }

  let out = "";
  inString = false;
  for (let i = 0; i < noComments.length; i++) {
    const c = noComments[i]!;
    if (inString) {
      out += c;
      if (c === "\\") {
        out += noComments[i + 1] ?? "";
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') inString = true;
    if (c === ",") {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j]!)) j++;
      if (noComments[j] === "}" || noComments[j] === "]") continue;
    }
    out += c;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

class Checker {
  errors: string[] = [];

  fail(path: string, message: string): void {
    this.errors.push(`${path}: ${message}`);
  }

  obj(v: unknown, path: string): Obj | null {
    if (v === undefined) return {};
    if (!isObj(v)) {
      this.fail(path, "must be an object { ... }");
      return null;
    }
    return v;
  }

  str(o: Obj, key: string, path: string, fallback?: string): string {
    const v = o[key];
    if (v === undefined && fallback !== undefined) return fallback;
    if (typeof v !== "string" || v.trim() === "") {
      this.fail(`${path}.${key}`, "must be a non-empty text value");
      return fallback ?? "";
    }
    return v;
  }

  optStr(o: Obj, key: string, path: string): string | undefined {
    if (o[key] === undefined) return undefined;
    return this.str(o, key, path);
  }

  int(o: Obj, key: string, path: string, min: number, max: number, fallback?: number): number {
    const v = o[key];
    if (v === undefined && fallback !== undefined) return fallback;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      this.fail(`${path}.${key}`, `must be a whole number from ${min} to ${max}`);
      return fallback ?? min;
    }
    return v;
  }

  bool(o: Obj, key: string, path: string, fallback: boolean): boolean {
    const v = o[key];
    if (v === undefined) return fallback;
    if (typeof v !== "boolean") {
      this.fail(`${path}.${key}`, "must be true or false");
      return fallback;
    }
    return v;
  }

  /** IPv4 addresses from the ranges home networks use. */
  homeAddresses(o: Obj, key: string, path: string): string[] {
    const v = o[key];
    if (v === undefined) return [];
    const home = /^(192\.168|10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/;
    const ok = (a: unknown) => typeof a === "string" && home.test(a) && a.split(".").every((part) => Number(part) <= 255);
    if (!Array.isArray(v) || v.length > 4 || !v.every(ok)) {
      this.fail(`${path}.${key}`, 'must be a list of up to 4 home addresses, e.g. ["192.168.0.50"]');
      return [];
    }
    return v as string[];
  }

  oneOf<T extends string>(o: Obj, key: string, path: string, options: readonly T[]): T {
    const v = o[key];
    if (typeof v !== "string" || !(options as readonly string[]).includes(v)) {
      this.fail(`${path}.${key}`, `must be one of: ${options.join(", ")}`);
      return options[0]!;
    }
    return v as T;
  }
}

const ACTION_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function checkAction(c: Checker, raw: unknown, path: string): ActionDef | null {
  const o = c.obj(raw, path);
  if (!o) return null;
  const type = o.type;
  switch (type) {
    case "launch": {
      const args = o.args;
      if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
        c.fail(`${path}.args`, 'must be a list of text values, e.g. ["--flag"]');
      }
      const def: ActionDef = { type, path: c.str(o, "path", path) };
      if (Array.isArray(args)) def.args = args as string[];
      return def;
    }
    case "url": {
      const url = c.str(o, "url", path);
      if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) c.fail(`${path}.url`, 'needs a scheme, e.g. "https://…" or "steam://…"');
      return { type, url };
    }
    case "keys": {
      const combo = c.str(o, "combo", path);
      if (combo) {
        try {
          parseCombo(combo);
        } catch (err) {
          c.fail(`${path}.combo`, (err as Error).message);
        }
      }
      return { type, combo };
    }
    case "media":
      return { type, command: c.oneOf(o, "command", path, MEDIA_COMMANDS) };
    case "volume": {
      const command = c.oneOf(o, "command", path, VOLUME_COMMANDS);
      const def: ActionDef = { type, command };
      if (o.step !== undefined) def.step = c.int(o, "step", path, 1, 50);
      if (command === "set") def.level = c.int(o, "level", path, 0, 100);
      return def;
    }
    case "mic": {
      const command = c.oneOf(o, "command", path, MIC_COMMANDS);
      return command === "set" ? { type, command, level: c.int(o, "level", path, 0, 100) } : { type, command };
    }
    case "obs": {
      const command = c.oneOf(o, "command", path, OBS_COMMANDS);
      const def: ActionDef = { type, command };
      if (command === "setScene" || command === "moment") def.scene = c.str(o, "scene", path);
      if (command === "toggleMute" || command === "setVolume") def.input = c.str(o, "input", path);
      if (command === "setVolume") def.value = c.int(o, "value", path, 0, 100);
      if (command === "moment" && o.input !== undefined) {
        def.input = c.str(o, "input", path);
        def.mute = c.bool(o, "mute", path, true);
      }
      return def;
    }
    case "power":
      return { type, command: c.oneOf(o, "command", path, POWER_COMMANDS) };
    case "show":
    case "kit":
    case "mixer":
    case "focus": {
      // Same names and checks as the built-ins, e.g. { "type": "show", "command": "view", "view": "brb" }.
      const { type: _type, command: rawCommand, ...args } = o;
      const command = c.str({ command: rawCommand }, "command", path);
      if (!command) return null;
      try {
        return resolveBuiltin(`${type}.${command}`, args as ActionArgs);
      } catch (err) {
        c.fail(path, (err as Error).message);
        return null;
      }
    }
    case "sequence": {
      const steps = o.steps;
      if (!Array.isArray(steps) || steps.length === 0 || steps.some((s) => typeof s !== "string")) {
        c.fail(`${path}.steps`, 'must be a list of action names, e.g. ["mic-mute", "obs.toggleStream"]');
        return null;
      }
      const def: ActionDef = { type, steps: steps as string[] };
      if (o.delayMs !== undefined) def.delayMs = c.int(o, "delayMs", path, 0, 10_000);
      return def;
    }
    default:
      c.fail(`${path}.type`, "must be one of: launch, url, keys, media, volume, mic, mixer, focus, obs, show, kit, power, sequence");
      return null;
  }
}

/** Checks that an action reference (from a button or a sequence) points at something real. */
function checkActionRef(
  c: Checker,
  name: unknown,
  args: ActionArgs | undefined,
  actions: Record<string, ActionDef>,
  path: string,
): void {
  if (typeof name !== "string" || name === "") {
    c.fail(path, "must name an action");
    return;
  }
  if (actions[name]) return;
  try {
    if (resolveBuiltin(name, args ?? {}) === null) {
      c.fail(path, `no action named "${name}" in "actions" (built-ins look like "media.next", "obs.toggleStream")`);
    }
  } catch (err) {
    c.fail(path, (err as Error).message);
  }
}

/** The page it opens is checked against the page list once every page is read. */
function checkDoor(c: Checker, o: Obj, path: string): DoorDef {
  const door: DoorDef = { page: c.str(o, "page", path), label: c.optStr(o, "label", path), icon: c.optStr(o, "icon", path) };
  if (o.fact !== undefined) door.fact = c.oneOf(o, "fact", path, DOOR_FACTS);
  return door;
}

function checkRail(c: Checker, raw: unknown, path: string): DoorDef[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RAIL) {
    c.fail(path, `must be a list of 1 to ${MAX_RAIL} doors, e.g. [{ "page": "stream", "label": "Stream", "icon": "broadcast" }]`);
    return [];
  }
  return raw.flatMap((door, i) => {
    const o = c.obj(door, `${path}[${i}]`);
    return o ? [checkDoor(c, o, `${path}[${i}]`)] : [];
  });
}

function checkWidget(c: Checker, raw: unknown, path: string, page: PageDef, actions: Record<string, ActionDef>): WidgetDef | null {
  const o = c.obj(raw, path);
  if (!o) return null;
  const type = c.oneOf(o, "type", path, WIDGET_TYPES);
  const x = c.int(o, "x", path, 1, page.columns);
  const y = c.int(o, "y", path, 1, page.rows);
  const w = c.int(o, "w", path, 1, page.columns, 1);
  const h = c.int(o, "h", path, 1, page.rows, 1);
  if (x + w - 1 > page.columns) c.fail(path, `sticks out of the grid: x ${x} + w ${w} is past column ${page.columns}`);
  if (y + h - 1 > page.rows) c.fail(path, `sticks out of the grid: y ${y} + h ${h} is past row ${page.rows}`);
  c.optStr(o, "title", path);
  c.optStr(o, "color", path);

  if (type === "button") {
    let args: ActionArgs | undefined;
    if (o.args !== undefined) {
      if (!isObj(o.args) || Object.values(o.args).some((v) => !["string", "number", "boolean"].includes(typeof v))) {
        c.fail(`${path}.args`, "must be an object of text, number or true/false values");
      } else {
        args = o.args as ActionArgs;
      }
    }
    checkActionRef(c, o.action, args, actions, `${path}.action`);
    c.optStr(o, "label", path);
    c.optStr(o, "icon", path);
    c.optStr(o, "activeWhen", path);
    c.bool(o, "hold", path, false);
  } else if (type === "obs-mute") {
    c.str(o, "input", path);
    c.optStr(o, "label", path);
  } else if (type === "power") {
    const buttons = o.buttons;
    const allowed = POWER_COMMANDS.filter((cmd) => cmd !== "cancel");
    if (
      buttons !== undefined &&
      (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > 6 || buttons.some((b) => !allowed.includes(b)))
    ) {
      c.fail(`${path}.buttons`, `must be a list of 1 to 6 of: ${allowed.join(", ")}`);
    }
  } else if (type === "obs-live") {
    c.optStr(o, "mic", path);
  } else if (type === "obs-moments") {
    c.optStr(o, "mic", path);
    if (o.moments === undefined) {
      o.moments = DEFAULT_MOMENTS.map((m) => ({ ...m }));
    } else if (!Array.isArray(o.moments) || o.moments.length === 0 || o.moments.length > 6) {
      c.fail(`${path}.moments`, 'must be a list of 1 to 6 keys, e.g. [{ "label": "BRB", "scene": "BRB", "mic": "mute" }]');
    } else {
      o.moments.forEach((raw, i) => {
        const m = c.obj(raw, `${path}.moments[${i}]`);
        if (!m) return;
        const mpath = `${path}.moments[${i}]`;
        if (c.str(m, "label", mpath).length > 20) c.fail(`${mpath}.label`, "must be at most 20 characters");
        c.str(m, "scene", mpath);
        if (m.mic !== undefined) c.oneOf(m, "mic", mpath, ["mute", "unmute", "keep"] as const);
        c.optStr(m, "icon", mpath);
      });
    }
  } else if (type === "obs-mixer") {
    if (o.inputs === undefined) {
      o.inputs = DEFAULT_MIXER.map((ch) => ({ ...ch }));
    } else if (!Array.isArray(o.inputs) || o.inputs.length === 0 || o.inputs.length > 4) {
      c.fail(`${path}.inputs`, 'must be a list of 1 to 4 OBS audio sources, e.g. [{ "input": "Mic/Aux", "label": "Mic" }]');
    } else {
      o.inputs.forEach((raw, i) => {
        const ch = c.obj(raw, `${path}.inputs[${i}]`);
        if (!ch) return;
        c.str(ch, "input", `${path}.inputs[${i}]`);
        c.optStr(ch, "label", `${path}.inputs[${i}]`);
      });
    }
  } else if (type === "stream-kit" && o.links !== undefined) {
    if (!Array.isArray(o.links) || o.links.length > 3) {
      c.fail(`${path}.links`, 'must be a list of up to 3, e.g. [{ "label": "Open Restream", "action": "restream" }]');
    } else {
      o.links.forEach((raw, i) => {
        const link = c.obj(raw, `${path}.links[${i}]`);
        if (!link) return;
        c.str(link, "label", `${path}.links[${i}]`);
        checkActionRef(c, link.action, undefined, actions, `${path}.links[${i}].action`);
      });
    }
  } else if (type === "door") {
    checkDoor(c, o, path);
    c.optStr(o, "note", path);
  } else if (type === "clock") {
    c.bool(o, "seconds", path, false);
  } else if (type === "disk") {
    c.optStr(o, "drive", path);
  }
  return { ...o, type, x, y, w, h } as WidgetDef;
}

function checkPage(c: Checker, raw: unknown, path: string, actions: Record<string, ActionDef>): PageDef | null {
  const o = c.obj(raw, path);
  if (!o) return null;
  const id = c.str(o, "id", path);
  const page: PageDef = {
    id,
    title: c.str(o, "title", path, id),
    icon: c.optStr(o, "icon", path),
    accent: c.optStr(o, "accent", path),
    group: c.optStr(o, "group", path),
    columns: c.int(o, "columns", path, 1, 12),
    rows: c.int(o, "rows", path, 1, 8),
    widgets: [],
  };
  if (o.rail !== undefined) page.rail = checkRail(c, o.rail, `${path}.rail`);
  if (!Array.isArray(o.widgets)) {
    c.fail(`${path}.widgets`, "must be a list [ ... ]");
    return page;
  }
  const taken = new Map<string, number>();
  o.widgets.forEach((rawWidget, i) => {
    const wpath = `${path}.widgets[${i}]`;
    const widget = checkWidget(c, rawWidget, wpath, page, actions);
    if (!widget) return;
    page.widgets.push(widget);
    // It lies over the others on purpose, and only when there is something in it.
    if (widget.type === "stream-recap") return;
    for (let dx = 0; dx < (widget.w ?? 1); dx++) {
      for (let dy = 0; dy < (widget.h ?? 1); dy++) {
        const cell = `${widget.x + dx},${widget.y + dy}`;
        const other = taken.get(cell);
        if (other !== undefined) c.fail(wpath, `overlaps widgets[${other}] at column ${widget.x + dx}, row ${widget.y + dy}`);
        taken.set(cell, i);
      }
    }
  });
  return page;
}

export interface DeckResult {
  deck: Deck | null;
  errors: string[];
}

export function validateDeck(raw: unknown, platform: NodeJS.Platform = process.platform): DeckResult {
  const c = new Checker();
  const root = c.obj(raw, "deck");
  if (!root) return { deck: null, errors: c.errors };

  const server = c.obj(root.server, "server") ?? {};
  const obs = c.obj(root.obs, "obs") ?? {};
  const power = c.obj(root.power, "power") ?? {};
  const chat = c.obj(root.chat, "chat") ?? {};
  const show = c.obj(root.show, "show") ?? {};
  const agents = c.obj(root.agents, "agents") ?? {};
  const gpu = c.obj(root.gpu, "gpu") ?? {};
  const system = c.obj(root.system, "system") ?? {};
  const panel = c.obj(root.panel, "panel") ?? {};

  const obsUrl = c.str(obs, "url", "obs", "ws://127.0.0.1:4455");
  if (!/^wss?:\/\//.test(obsUrl)) c.fail("obs.url", 'must start with "ws://" or "wss://"');

  const twitchRaw = typeof chat.twitch === "string" ? chat.twitch.trim() : "";
  const twitch = twitchRaw ? normalizeTwitchChannel(twitchRaw) : "";
  if (chat.twitch !== undefined && (typeof chat.twitch !== "string" || twitch === null)) {
    c.fail("chat.twitch", 'must be your Twitch channel name, e.g. "yourname" (or "" for none)');
  }
  const youtubeRaw = typeof chat.youtube === "string" ? chat.youtube.trim() : "";
  const youtube = youtubeRaw ? normalizeYouTubeChannel(youtubeRaw) : "";
  if (chat.youtube !== undefined && (typeof chat.youtube !== "string" || youtube === null)) {
    c.fail("chat.youtube", 'must be your YouTube handle like "@yourname", or a channel id starting with "UC" (or "" for none)');
  }
  let highlight: string[] = [];
  if (chat.highlight !== undefined) {
    if (
      !Array.isArray(chat.highlight) ||
      chat.highlight.length > 10 ||
      chat.highlight.some((w) => typeof w !== "string" || w.trim().length < 2 || w.length > 40)
    ) {
      c.fail("chat.highlight", 'must be a list of up to 10 words, e.g. ["yourname", "nickname"]');
    } else {
      highlight = chat.highlight as string[];
    }
  }

  let disks: string[] = platform === "win32" ? ["C:\\"] : ["/"];
  if (system.disks !== undefined) {
    if (!Array.isArray(system.disks) || system.disks.some((d) => typeof d !== "string")) {
      c.fail("system.disks", 'must be a list of drives, e.g. ["C:\\\\", "D:\\\\"]');
    } else {
      disks = system.disks as string[];
    }
  }

  const actions: Record<string, ActionDef> = {};
  const rawActions = c.obj(root.actions, "actions") ?? {};
  for (const [name, def] of Object.entries(rawActions)) {
    if (!ACTION_NAME.test(name)) {
      c.fail(`actions.${name}`, "names use letters, digits, - and _ only (no dots; dots are for built-ins)");
      continue;
    }
    const checked = checkAction(c, def, `actions.${name}`);
    if (checked) actions[name] = checked;
  }
  for (const [name, def] of Object.entries(actions)) {
    if (def.type !== "sequence") continue;
    def.steps.forEach((step, i) => {
      if (step === name) c.fail(`actions.${name}.steps[${i}]`, "a sequence cannot run itself");
      else checkActionRef(c, step, undefined, actions, `actions.${name}.steps[${i}]`);
    });
  }

  const pages: PageDef[] = [];
  if (!Array.isArray(root.pages) || root.pages.length === 0) {
    c.fail("pages", "must be a list with at least one page");
  } else {
    const ids = new Set<string>();
    root.pages.forEach((rawPage, i) => {
      const page = checkPage(c, rawPage, `pages[${i}]`, actions);
      if (!page) return;
      if (ids.has(page.id)) c.fail(`pages[${i}].id`, `"${page.id}" is used by another page`);
      ids.add(page.id);
      pages.push(page);
    });
    pages.forEach((page, i) => {
      if (i > 0 && page.rail) c.fail(`pages[${i}].rail`, "only the first page, the home screen, can have a rail");
      const leadsSomewhere = (door: DoorDef, path: string) => {
        if (!ids.has(door.page)) c.fail(`${path}.page`, `no page with the id "${door.page}"`);
        else if (door.page === page.id) c.fail(`${path}.page`, "a door can't open its own page");
      };
      page.rail?.forEach((door, j) => leadsSomewhere(door, `pages[${i}].rail[${j}]`));
      page.widgets.forEach((w, j) => w.type === "door" && leadsSomewhere(w, `pages[${i}].widgets[${j}]`));
    });
  }

  const deck: Deck = {
    server: {
      host: c.str(server, "host", "server", "0.0.0.0"),
      port: c.int(server, "port", "server", 1, 65535, 8765),
      addresses: c.homeAddresses(server, "addresses", "server"),
    },
    obs: { enabled: c.bool(obs, "enabled", "obs", true), url: obsUrl },
    chat: { twitch: twitch ?? "", youtube: youtube ?? "", highlight },
    show: {
      enabled: c.bool(show, "enabled", "show", true),
      name: typeof show.name === "string" ? show.name.trim().slice(0, 40) : "",
      mic: c.str(show, "mic", "show", DEFAULT_MIC_INPUT),
      startMinutes: c.int(show, "startMinutes", "show", 1, 60, 5),
      camera: typeof show.camera === "string" ? show.camera.trim() : "",
    },
    power: { graceSeconds: c.int(power, "graceSeconds", "power", 0, 120, 10), keepAwake: c.bool(power, "keepAwake", "power", true) },
    agents: { betweenRounds: c.bool(agents, "betweenRounds", "agents", true) },
    gpu: { enabled: c.bool(gpu, "enabled", "gpu", true) },
    system: { disks },
    panel: {
      pixelShift: c.bool(panel, "pixelShift", "panel", true),
      dimAfterMinutes: c.int(panel, "dimAfterMinutes", "panel", 0, 240, 0),
      restAfterMinutes: c.int(panel, "restAfterMinutes", "panel", 0, 240, 0),
      clock24h: c.bool(panel, "clock24h", "panel", false),
    },
    actions,
    pages,
  };
  return c.errors.length > 0 ? { deck: null, errors: c.errors } : { deck, errors: [] };
}

export function parseDeckText(text: string, platform?: NodeJS.Platform): DeckResult {
  let raw: unknown;
  try {
    raw = JSON.parse(stripJsonc(text));
  } catch (err) {
    return { deck: null, errors: [`deck.jsonc is not valid JSON: ${(err as Error).message}`] };
  }
  return validateDeck(raw, platform);
}

export function loadDeck(path = DECK_PATH): DeckResult {
  if (!existsSync(path)) return { deck: null, errors: [`${path} does not exist`] };
  return parseDeckText(readFileSync(path, "utf8"));
}

/** Calls back with every successfully validated change. Polling works on WSL shares too. */
export function watchDeck(path: string, onDeck: (result: DeckResult) => void): () => void {
  const listener = (curr: { mtimeMs: number }, prev: { mtimeMs: number }) => {
    if (curr.mtimeMs !== prev.mtimeMs) onDeck(loadDeck(path));
  };
  watchFile(path, { interval: 1000 }, listener);
  return () => unwatchFile(path, listener);
}

// ---------------------------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------------------------

export interface Secrets {
  /** Pairing token the phone must present. */
  token: string;
  /** OBS WebSocket server password. Empty = read it from OBS's own settings on this PC. */
  obsPassword: string;
  /** What CS2 sends along with its game state, so nothing else on this PC can pretend to be it. */
  cs2Token: string;
  /** The same, for what Claude Code reports. */
  agentsToken: string;
  /** Proves to the hook that an answer comes from DeskDeck. Unlike the token, it is never sent. */
  answerKey: string;
  /** The phone that may answer Claude Code. */
  approver: ApproverRecord | null;
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function readSecrets(path: string): Obj {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isObj(parsed) ? parsed : {};
  } catch {
    throw new Error(`${path} is not valid JSON; fix it or delete it to create a new one (phones will need pairing again)`);
  }
}

const filePassword = (raw: Obj) => (typeof raw.obsPassword === "string" ? raw.obsPassword : "");

export function loadSecrets(path = SECRETS_PATH): { secrets: Secrets; created: boolean } {
  const raw = readSecrets(path);
  let created = false;
  let token = typeof raw.token === "string" && raw.token.length >= 32 ? raw.token : "";
  if (!token) {
    token = newToken();
    created = true;
  }
  const known = (key: string) => (typeof raw[key] === "string" && raw[key].length >= 32 ? raw[key] : null);
  const secrets: Secrets = {
    token,
    obsPassword: process.env.DESKDECK_OBS_PASSWORD ?? filePassword(raw),
    cs2Token: known("cs2Token") ?? newToken(),
    agentsToken: known("agentsToken") ?? newToken(),
    answerKey: known("answerKey") ?? newToken(),
    approver: readApprover(raw.approver),
  };
  if (created || !known("cs2Token") || !known("agentsToken") || !known("answerKey")) saveSecrets(secrets, path);
  return { secrets, created };
}

/** The OBS password stays as it is in the file: ours may come from the environment, which is never written to disk. */
export function saveSecrets(secrets: Secrets, path = SECRETS_PATH): void {
  const { token, cs2Token, agentsToken, answerKey, approver } = secrets;
  const onDisk = { token, obsPassword: filePassword(readSecrets(path)), cs2Token, agentsToken, answerKey, approver };
  writeFileSync(path, JSON.stringify(onDisk, null, 2) + "\n", { mode: 0o600 });
}
