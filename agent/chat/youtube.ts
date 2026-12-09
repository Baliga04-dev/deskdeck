// Reads a YouTube live stream's chat without an API key, the same way youtube.com's pop-out chat does:
// find the channel's current live video, open its chat page, then follow the "continuation" tokens.
// This is not an official API: if YouTube changes its pages, this file is the one to fix.

import type { ChatMessage } from "../../shared/protocol.ts";
import type { ChatFeed, ChatSink } from "./feed.ts";

const ORIGIN = "https://www.youtube.com";
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};
const LIVE_CHECK_MS = 30_000;
const MIN_POLL_MS = 1_500;
const MAX_POLL_MS = 8_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Messages from before DeskDeck connected that are worth showing for context. */
const HISTORY = 15;
const MAX_FAILURES = 3;

type Json = Record<string, unknown>;

const obj = (v: unknown): Json | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Walks a path of keys / indexes; undefined as soon as something is missing. */
function dig(v: unknown, ...path: (string | number)[]): unknown {
  let cur = v;
  for (const key of path) {
    if (typeof key === "number") cur = arr(cur)[key];
    else cur = obj(cur)?.[key];
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** "@Name" or a "UC…" channel id; null when it is neither. */
export function normalizeYouTubeChannel(raw: string): string | null {
  const v = raw.trim();
  if (/^@[A-Za-z0-9._-]{3,30}$/.test(v)) return v;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(v)) return v;
  return null;
}

export function liveUrl(channel: string): string {
  return channel.startsWith("@") ? `${ORIGIN}/${channel}/live` : `${ORIGIN}/channel/${channel}/live`;
}

/** The video id on a channel's /live page, when it is live now or scheduled (chat opens early). */
export function liveVideoId(html: string): string | null {
  const id = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})"/.exec(html)?.[1];
  if (!id) return null;
  return /"isLiveNow":true|"isLive":true|"isUpcoming":true/.test(html) ? id : null;
}

function initialData(html: string): unknown {
  const m = /(?:window\["ytInitialData"\]|var ytInitialData)\s*=\s*(\{.+?\});\s*<\/script>/s.exec(html);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return undefined;
  }
}

export function continuationOf(list: unknown): { continuation: string; timeoutMs: number } | null {
  for (const entry of arr(list)) {
    const data = obj(entry);
    if (!data) continue;
    for (const kind of ["invalidationContinuationData", "timedContinuationData", "reloadContinuationData"]) {
      const c = obj(data[kind]);
      if (c && str(c.continuation)) {
        const timeout = Number(c.timeoutMs);
        return { continuation: str(c.continuation), timeoutMs: Number.isFinite(timeout) ? timeout : 5000 };
      }
    }
  }
  return null;
}

export interface ChatPage {
  continuation: string;
  clientVersion: string;
  apiKey: string | null;
}

/** The pop-out chat page → where to start reading. Prefers "Live chat" (everything) over "Top chat". */
export function parseChatPage(html: string): ChatPage | null {
  const lcr = dig(initialData(html), "contents", "liveChatRenderer");
  if (!lcr) return null;
  const items = dig(lcr, "header", "liveChatHeaderRenderer", "viewSelector", "sortFilterSubMenuRenderer", "subMenuItems");
  const all = str(dig(arr(items)[1], "continuation", "reloadContinuationData", "continuation"));
  const continuation = all || continuationOf(dig(lcr, "continuations"))?.continuation;
  if (!continuation) return null;
  return {
    continuation,
    clientVersion:
      /"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/.exec(html)?.[1] ?? /"clientVersion":"([^"]+)"/.exec(html)?.[1] ?? "2.20250101.00.00",
    apiKey: /"INNERTUBE_API_KEY":"([^"]+)"/.exec(html)?.[1] ?? null,
  };
}

function textOf(message: unknown): string {
  const simple = str(dig(message, "simpleText"));
  if (simple) return simple;
  return arr(dig(message, "runs"))
    .map((run) => {
      const r = obj(run);
      if (!r) return "";
      if (typeof r.text === "string") return r.text;
      const emoji = obj(r.emoji);
      if (!emoji) return "";
      // Standard emoji ids are the emoji itself; channel emoji only have a :shortcut:.
      return emoji.isCustomEmoji ? str(arr(emoji.shortcuts)[0]) : str(emoji.emojiId) || str(arr(emoji.shortcuts)[0]);
    })
    .join("");
}

function roleOf(badges: unknown): ChatMessage["role"] {
  let role: ChatMessage["role"] = null;
  for (const b of arr(badges)) {
    const badge = obj(dig(b, "liveChatAuthorBadgeRenderer"));
    if (!badge) continue;
    const type = str(dig(badge, "icon", "iconType"));
    if (type === "OWNER") return "owner";
    if (type === "MODERATOR") role = "mod";
    else if (badge.customThumbnail && role === null) role = "member";
  }
  return role;
}

/** One renderer → a chat message, or null for things DeskDeck doesn't show (banners, polls, …). */
function fromItem(item: Json, now: number): ChatMessage | null {
  const [kind, value] = Object.entries(item)[0] ?? [];
  const r = obj(value);
  if (!kind || !r) return null;
  const id = str(r.id);
  if (!id) return null;
  const usec = Number(r.timestampUsec);
  const base = {
    id: `yt:${id}`,
    platform: "youtube" as const,
    author: str(dig(r, "authorName", "simpleText")) || "someone",
    color: null,
    at: Number.isFinite(usec) && usec > 0 ? Math.round(usec / 1000) : now,
    role: roleOf(r.authorBadges),
    first: false,
    mention: false,
  };
  switch (kind) {
    case "liveChatTextMessageRenderer":
      return { ...base, kind: "message", text: textOf(r.message), paid: null };
    case "liveChatPaidMessageRenderer":
    case "liveChatPaidStickerRenderer":
      return { ...base, kind: "message", text: textOf(r.message), paid: str(dig(r, "purchaseAmountText", "simpleText")) || "Super Chat" };
    case "liveChatMembershipItemRenderer":
      return { ...base, kind: "event", text: textOf(r.headerSubtext) || textOf(r.headerPrimaryText) || "New member", paid: null };
    default:
      return null;
  }
}

export function parseActions(actions: unknown, now = Date.now()): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const action of arr(actions)) {
    const item = obj(dig(action, "addChatItemAction", "item"));
    const message = item && fromItem(item, now);
    if (message && (message.text || message.paid || message.kind === "event")) out.push(message);
  }
  return out;
}

type Fetch = typeof fetch;

export interface YouTubeTiming {
  /** How often to look for a live stream while there is none. */
  liveCheckMs: number;
  /** Never poll chat faster than this, whatever YouTube suggests. */
  minPollMs: number;
}

const TIMING: YouTubeTiming = { liveCheckMs: LIVE_CHECK_MS, minPollMs: MIN_POLL_MS };

export class YouTubeFeed implements ChatFeed {
  #channel: string;
  #sink: ChatSink;
  #fetch: Fetch;
  #running = false;
  #timer: NodeJS.Timeout | null = null;
  #page: ChatPage | null = null;
  #first = true;
  #failures = 0;
  #timing: YouTubeTiming;

  constructor(channel: string, sink: ChatSink, fetchFn: Fetch = fetch, timing: YouTubeTiming = TIMING) {
    this.#channel = channel;
    this.#sink = sink;
    this.#fetch = fetchFn;
    this.#timing = timing;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#sink.status("connecting", null);
    this.#schedule(0, () => this.#findLive());
  }

  stop(): void {
    this.#running = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#page = null;
  }

  #schedule(ms: number, fn: () => Promise<void>): void {
    if (!this.#running) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void fn();
    }, ms);
  }

  async #get(url: string): Promise<Response> {
    return this.#fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  async #findLive(): Promise<void> {
    try {
      const res = await this.#get(liveUrl(this.#channel));
      if (!this.#running) return;
      if (res.status === 404) {
        this.#sink.status("error", `No YouTube channel "${this.#channel}": check "chat.youtube" in deck.jsonc`);
        return this.#schedule(this.#timing.liveCheckMs * 4, () => this.#findLive());
      }
      const videoId = res.ok ? liveVideoId(await res.text()) : null;
      if (!videoId) {
        this.#sink.status("waiting", `Waiting for ${this.#channel} to go live`);
        return this.#schedule(this.#timing.liveCheckMs, () => this.#findLive());
      }
      const chat = await this.#get(`${ORIGIN}/live_chat?is_popout=1&v=${videoId}`);
      const page = chat.ok ? parseChatPage(await chat.text()) : null;
      if (!this.#running) return;
      if (!page) {
        this.#sink.status("error", "Live chat is turned off for this stream");
        return this.#schedule(this.#timing.liveCheckMs * 2, () => this.#findLive());
      }
      this.#page = page;
      this.#first = true;
      this.#failures = 0;
      this.#sink.status("live", null);
      this.#schedule(0, () => this.#poll());
    } catch {
      if (!this.#running) return;
      this.#sink.status("error", "Can't reach YouTube; trying again");
      this.#schedule(this.#timing.liveCheckMs, () => this.#findLive());
    }
  }

  async #poll(): Promise<void> {
    const page = this.#page;
    if (!page) return this.#findLive();
    let next: { continuation: string; timeoutMs: number } | null = null;
    try {
      const url = `${ORIGIN}/youtubei/v1/live_chat/get_live_chat?prettyPrint=false${page.apiKey ? `&key=${page.apiKey}` : ""}`;
      const res = await this.#fetch(url, {
        method: "POST",
        headers: { ...HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({
          context: { client: { clientName: "WEB", clientVersion: page.clientVersion, hl: "en" } },
          continuation: page.continuation,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: unknown = await res.json();
      if (!this.#running) return;
      const lcc = dig(body, "continuationContents", "liveChatContinuation");
      next = lcc ? continuationOf(dig(lcc, "continuations")) : null;
      if (!next) {
        // No way forward: the stream ended.
        this.#page = null;
        this.#sink.status("waiting", `Waiting for ${this.#channel} to go live`);
        return this.#schedule(this.#timing.liveCheckMs, () => this.#findLive());
      }
      let messages = parseActions(dig(lcc, "actions"));
      if (this.#first) messages = messages.slice(-HISTORY);
      this.#first = false;
      this.#failures = 0;
      for (const m of messages) this.#sink.message(m);
      page.continuation = next.continuation;
      this.#schedule(Math.min(MAX_POLL_MS, Math.max(this.#timing.minPollMs, next.timeoutMs)), () => this.#poll());
    } catch {
      if (!this.#running) return;
      this.#failures++;
      if (this.#failures >= MAX_FAILURES) {
        this.#page = null;
        this.#sink.status("connecting", "YouTube chat stopped answering; looking for the stream again");
        return this.#schedule(5_000, () => this.#findLive());
      }
      this.#schedule(MAX_POLL_MS, () => this.#poll());
    }
  }
}
