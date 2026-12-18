// The stream kit: titles, description and tags written ahead of time in config/stream.jsonc.
// The phone picks a set and copies each part to the PC's clipboard, ready to paste into Restream or Twitch.

import { existsSync, readFileSync, unwatchFile, watchFile } from "node:fs";
import type { ActionDef, KitPart } from "../../shared/deck.ts";
import type { KitSet } from "../../shared/protocol.ts";
import { stripJsonc } from "../config.ts";
import { createLogger } from "../log.ts";
import type { Platform } from "../platform/types.ts";
import type { StateStore } from "../state.ts";
import type { LocalStore } from "./local.ts";

const log = createLogger("kit");

/** Limits the platforms enforce; breaking one means a cut-off title or ignored tags. */
export const LIMITS = { title: 100, description: 5000, twitchTag: 25, twitchTags: 10, youtubeTags: 500 };

export type KitAction = Extract<ActionDef, { type: "kit" }>;
export interface KitControl {
  run(def: KitAction): Promise<void>;
}

/** Puts the rank in, or takes " {rank}" out cleanly when there is none. */
export function fillRank(text: string, rank: string): string {
  return rank ? text.replaceAll("{rank}", rank) : text.replace(/ ?\{rank\}/g, "");
}

export function parseKit(text: string): { sets: KitSet[]; errors: string[] } {
  const errors: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(stripJsonc(text));
  } catch (err) {
    return { sets: [], errors: [`stream.jsonc is not valid JSON: ${(err as Error).message}`] };
  }
  const list = (raw as { sets?: unknown } | null)?.sets;
  if (!Array.isArray(list) || list.length === 0) return { sets: [], errors: ['stream.jsonc: "sets" must be a list with at least one set'] };

  const ids = new Set<string>();
  const sets = list.map((item, i): KitSet => {
    const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const at = `sets[${i}]`;
    const str = (key: string, required = true): string => {
      const v = o[key];
      if (typeof v === "string" && (v.trim() || !required)) return v.trim();
      if (v !== undefined || required) errors.push(`${at}.${key}: must be a text value`);
      return "";
    };
    const strings = (key: string): string[] => {
      const v = o[key];
      if (Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s.trim())) return (v as string[]).map((s) => s.trim());
      errors.push(`${at}.${key}: must be a list of texts`);
      return [];
    };
    const id = str("id");
    if (ids.has(id)) errors.push(`${at}.id: "${id}" is used twice`);
    ids.add(id);
    const rank = o.rank === undefined ? "" : str("rank", false);
    const titles = strings("titles").map((t) => fillRank(t, rank));
    // A list reads better in the file than one long line; blank entries are blank lines.
    const lines = o.description;
    const asList = Array.isArray(lines) && lines.every((l) => typeof l === "string");
    const description = fillRank(asList ? lines.join("\n").trim() : str("description"), rank);
    const twitchTags = strings("twitchTags");
    const youtubeTags = strings("youtubeTags");

    titles.forEach((t, j) => {
      if (t.length > LIMITS.title) errors.push(`${at}.titles[${j}]: ${t.length} characters, YouTube allows ${LIMITS.title}`);
    });
    if (description.length > LIMITS.description) errors.push(`${at}.description: longer than ${LIMITS.description} characters`);
    if (twitchTags.length > LIMITS.twitchTags) errors.push(`${at}.twitchTags: Twitch takes ${LIMITS.twitchTags} at most`);
    for (const tag of twitchTags) {
      if (!/^[\p{L}\p{N}]+$/u.test(tag) || tag.length > LIMITS.twitchTag) {
        errors.push(`${at}.twitchTags: "${tag}" must be letters and digits only, up to ${LIMITS.twitchTag}`);
      }
    }
    if (youtubeTags.join(",").length > LIMITS.youtubeTags) errors.push(`${at}.youtubeTags: YouTube takes ${LIMITS.youtubeTags} characters in total`);
    return { id, label: str("label"), titles, description, twitchTags, youtubeTags };
  });
  return { sets: errors.length ? [] : sets, errors };
}

const PART_TEXT: Record<KitPart, (set: KitSet, title: number) => string> = {
  title: (s, i) => s.titles[i] ?? s.titles[0]!,
  description: (s) => s.description,
  twitchTags: (s) => s.twitchTags.join(", "),
  youtubeTags: (s) => s.youtubeTags.join(", "),
};

export class StreamKit implements KitControl {
  #store: StateStore;
  #local: LocalStore;
  #platform: Pick<Platform, "copyText">;
  #path: string;
  #sets: KitSet[] = [];
  #error: string | null = null;
  #onChange: () => void = () => {};

  constructor(opts: { store: StateStore; local: LocalStore; platform: Pick<Platform, "copyText">; path: string }) {
    this.#store = opts.store;
    this.#local = opts.local;
    this.#platform = opts.platform;
    this.#path = opts.path;
    this.load();
  }

  load(): void {
    const { sets, errors } = existsSync(this.#path)
      ? parseKit(readFileSync(this.#path, "utf8"))
      : { sets: [], errors: ["config/stream.jsonc is missing"] };
    if (errors.length) {
      log.warn(`stream details not applied:\n  - ${errors.join("\n  - ")}`);
      this.#error = errors[0]!;
      // A typo must not take the last good details away.
      if (this.#sets.length === 0) this.#sets = sets;
    } else {
      this.#sets = sets;
      this.#error = null;
    }
    this.#publish();
  }

  watch(): () => void {
    const listener = (a: { mtimeMs: number }, b: { mtimeMs: number }) => {
      if (a.mtimeMs !== b.mtimeMs) this.load();
    };
    watchFile(this.#path, { interval: 1000 }, listener);
    return () => unwatchFile(this.#path, listener);
  }

  /** Called when the chosen title changes: the Starting screen shows it. */
  onChange(listener: () => void): void {
    this.#onChange = listener;
  }

  #chosen(): { set: KitSet; title: number } | null {
    const set = this.#sets.find((s) => s.id === this.#local.data.kitSet) ?? this.#sets[0];
    if (!set) return null;
    return { set, title: Math.min(this.#local.data.kitTitle, set.titles.length - 1) };
  }

  /** The chosen title, or "" when there are no stream details. */
  get title(): string {
    const c = this.#chosen();
    return c ? PART_TEXT.title(c.set, c.title) : "";
  }

  async run(def: KitAction): Promise<void> {
    const chosen = this.#chosen();
    if (!chosen) throw new Error(this.#error ?? "There are no stream details in config/stream.jsonc");
    switch (def.command) {
      case "pick":
        if (!this.#sets.some((s) => s.id === def.set)) throw new Error(`No stream details called "${def.set}"`);
        this.#local.set({ kitSet: def.set!, kitTitle: 0 });
        break;
      case "title":
        if (!chosen.set.titles[def.index ?? -1]) throw new Error("That title isn't there any more");
        this.#local.set({ kitSet: chosen.set.id, kitTitle: def.index! });
        break;
      case "copy":
        await this.#platform.copyText(PART_TEXT[def.part ?? "title"](chosen.set, chosen.title));
        return;
    }
    this.#publish();
  }

  #publish(): void {
    const c = this.#chosen();
    this.#store.set("kit", { sets: this.#sets, set: c?.set.id ?? "", title: c?.title ?? 0, error: this.#error });
    this.#onChange();
  }
}
