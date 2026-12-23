// Demo mode chat: made-up viewers on both platforms, so the Stream page can be tried without a stream.

import type { ChatMessage, ChatPlatform } from "../../shared/protocol.ts";
import type { ChatFeed, ChatSink } from "./feed.ts";

type Line = Pick<ChatMessage, "author" | "text"> & Partial<Pick<ChatMessage, "color" | "role" | "paid" | "first" | "kind">>;

/** @YOU stands for the channel, so that line counts as a mention. */
const LINES: Record<ChatPlatform, Line[]> = {
  twitch: [
    { author: "pixel_pilot", text: "that clutch was insane", color: "#9ACD32" },
    { author: "NightOwlGG", text: "what's your sens?", color: "#1E90FF", role: "member" },
    { author: "mod_mira", text: "reminder: be nice in chat", color: "#00FF7F", role: "mod" },
    { author: "first_timer_42", text: "hi! just found the stream", color: "#FF69B4", first: true },
    { author: "LagWizard", text: "PogChamp PogChamp", color: "#B22222" },
    { author: "quietkeys", text: "@YOU how long are you streaming today?", color: "#5F9EA0" },
    { author: "raid_captain", text: "raided with 12 viewers", kind: "event" },
    { author: "bitsy", text: "take my bits", color: "#DAA520", paid: "100 bits" },
  ],
  youtube: [
    { author: "@ChaiAndCode", text: "audio is perfect today 👌" },
    { author: "@ritu.plays", text: "which game next?" },
    { author: "@deskdeck_fan", text: "love the overlay", role: "member" },
    { author: "@sam_k", text: "first time here, hello from Pune 👋" },
    { author: "@nova", text: "GG!", paid: "₹100" },
    { author: "@loopy", text: "can you show your settings?" },
    { author: "@ChaiAndCode", text: "Welcome to the channel!", kind: "event" },
  ],
};

export class DemoChatFeed implements ChatFeed {
  #platform: ChatPlatform;
  #channel: string;
  #sink: ChatSink;
  #timer: NodeJS.Timeout | null = null;
  #n = 0;

  constructor(platform: ChatPlatform, channel: string, sink: ChatSink) {
    this.#platform = platform;
    this.#channel = channel.replace(/^@/, "");
    this.#sink = sink;
  }

  start(): void {
    this.#sink.status("live", null);
    const next = () => {
      this.#timer = setTimeout(
        () => {
          this.#emit();
          next();
        },
        1500 + Math.random() * (this.#platform === "twitch" ? 2500 : 4500),
      );
    };
    for (let i = 0; i < 3; i++) this.#emit();
    next();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #emit(): void {
    const lines = LINES[this.#platform];
    const line = lines[Math.floor(Math.random() * lines.length)]!;
    this.#n++;
    this.#sink.message({
      id: `${this.#platform === "twitch" ? "tw" : "yt"}:demo-${Date.now()}-${this.#n}`,
      platform: this.#platform,
      kind: line.kind ?? "message",
      author: line.author,
      color: line.color ?? null,
      text: line.text.replace("@YOU", `@${this.#channel}`),
      at: Date.now(),
      role: line.role ?? null,
      paid: line.paid ?? null,
      first: line.first ?? false,
      mention: false,
    });
  }
}
