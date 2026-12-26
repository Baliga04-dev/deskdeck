// The "chat" topic: Twitch and YouTube chat merged into one list, read-only. Marks messages that
// mention you, keeps the last 60, and publishes at most four times a second however busy chat gets.

import type { Deck } from "../../shared/deck.ts";
import type { ChatMessage, ChatPlatform, ChatSource, ChatState } from "../../shared/protocol.ts";
import type { ChatFeed, ChatSink } from "../chat/feed.ts";
import { TwitchFeed } from "../chat/twitch.ts";
import { YouTubeFeed } from "../chat/youtube.ts";
import { createLogger } from "../log.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("chat");
export const MAX_CHAT = 60;
const MAX_TEXT = 500;
const PUBLISH_MS = 250;

export type ChatSettings = Deck["chat"];
export type FeedFactory = (platform: ChatPlatform, channel: string, sink: ChatSink) => ChatFeed;

export const REAL_FEEDS: FeedFactory = (platform, channel, sink) =>
  platform === "twitch" ? new TwitchFeed(channel, sink) : new YouTubeFeed(channel, sink);

/** Your channel names and highlight words, matched as whole words (with or without @), any case. */
export function mentionMatcher(words: string[]): (text: string) => boolean {
  const clean = [...new Set(words.map((w) => w.trim().replace(/^[@#]/, "").toLowerCase()).filter((w) => w.length >= 2))];
  if (clean.length === 0) return () => false;
  const escaped = clean.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@?(${escaped.join("|")})(?=$|[^\\p{L}\\p{N}_])`, "iu");
  return (text) => re.test(text);
}

function configured(settings: ChatSettings): { platform: ChatPlatform; channel: string }[] {
  const out: { platform: ChatPlatform; channel: string }[] = [];
  if (settings.twitch) out.push({ platform: "twitch", channel: settings.twitch });
  if (settings.youtube) out.push({ platform: "youtube", channel: settings.youtube });
  return out;
}

export class ChatProvider implements Provider {
  readonly name = "chat";
  #store: StateStore;
  #settings: () => ChatSettings;
  #factory: FeedFactory;
  #feeds: ChatFeed[] = [];
  #running = false;
  #key = "";
  #sources = new Map<ChatPlatform, ChatSource>();
  #messages: ChatMessage[] = [];
  /** The last ones of each platform, on the list or not: a chat that connects again brings its last lines along. */
  #seen = new Map<ChatPlatform, Set<string>>();
  #mentions: (text: string) => boolean = () => false;
  #publishTimer: NodeJS.Timeout | null = null;

  constructor(store: StateStore, settings: () => ChatSettings, factory: FeedFactory = REAL_FEEDS) {
    this.#store = store;
    this.#settings = settings;
    this.#factory = factory;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    const settings = this.#settings();
    this.#key = JSON.stringify(settings);
    const list = configured(settings);
    this.#mentions = mentionMatcher([...settings.highlight, ...list.map((s) => s.channel)]);
    this.#sources = new Map(list.map(({ platform, channel }) => [platform, { platform, channel, status: "connecting", detail: null }]));
    this.#feeds = list.map(({ platform, channel }) => this.#factory(platform, channel, this.#sinkFor(platform)));
    for (const feed of this.#feeds) feed.start();
    this.#publish();
  }

  stop(): void {
    this.#running = false;
    for (const feed of this.#feeds) feed.stop();
    this.#feeds = [];
    if (this.#publishTimer) clearTimeout(this.#publishTimer);
    this.#publishTimer = null;
  }

  /** deck.jsonc changed: restart the feeds if the channels or words did. */
  reconfigure(): void {
    if (!this.#running || JSON.stringify(this.#settings()) === this.#key) return;
    log.info("chat settings changed: reconnecting");
    this.stop();
    this.#messages = [];
    this.#seen.clear();
    this.start();
  }

  status(): string {
    if (!this.#running) return "stopped";
    if (this.#sources.size === 0) return "off (no channels in deck.jsonc)";
    return [...this.#sources.values()].map((s) => `${s.platform}: ${s.status}`).join(", ");
  }

  #sinkFor(platform: ChatPlatform): ChatSink {
    return {
      message: (m) => this.#add(m),
      status: (status, detail) => {
        const source = this.#sources.get(platform);
        if (!this.#running || !source || (source.status === status && source.detail === detail)) return;
        if (status === "error" && source.detail !== detail) log.info(`${platform}: ${detail ?? status}`);
        this.#sources.set(platform, { ...source, status, detail });
        this.#schedulePublish();
      },
    };
  }

  #add(m: ChatMessage): void {
    if (!this.#running || !this.#isNew(m)) return;
    const text = m.text.length > MAX_TEXT ? `${m.text.slice(0, MAX_TEXT)}…` : m.text;
    const mention = m.kind === "message" && m.role !== "owner" && this.#mentions(text);
    this.#messages.push({ ...m, text, mention });
    if (this.#messages.length > MAX_CHAT) this.#messages.splice(0, this.#messages.length - MAX_CHAT);
    this.#schedulePublish();
  }

  #isNew({ platform, id }: ChatMessage): boolean {
    const seen = this.#seen.get(platform) ?? new Set();
    this.#seen.set(platform, seen);
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > MAX_CHAT) seen.delete(seen.values().next().value!);
    return true;
  }

  #schedulePublish(): void {
    if (this.#publishTimer) return;
    this.#publishTimer = setTimeout(() => {
      this.#publishTimer = null;
      this.#publish();
    }, PUBLISH_MS);
  }

  #publish(): void {
    const state: ChatState = { sources: [...this.#sources.values()], messages: [...this.#messages] };
    this.#store.set("chat", state);
  }
}
