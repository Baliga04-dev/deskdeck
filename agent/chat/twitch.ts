// Reads a Twitch channel's chat anonymously (no login, read-only) over Twitch's IRC WebSocket.
// https://dev.twitch.tv/docs/chat/irc/ — "justinfanNNNN" is Twitch's documented anonymous nick.

import WebSocket from "ws";
import type { ChatMessage } from "../../shared/protocol.ts";
import type { ChatFeed, ChatSink } from "./feed.ts";

const URL = "wss://irc-ws.chat.twitch.tv:443";
const JOIN_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 30_000;

export interface IrcMessage {
  tags: Record<string, string>;
  /** "nick!nick@nick.tmi.twitch.tv" or "tmi.twitch.tv". */
  prefix: string;
  command: string;
  params: string[];
}

/** Twitch escapes tag values: \s space, \: semicolon, \\ backslash, \r \n. */
export function unescapeTag(value: string): string {
  return value.replace(/\\(.)/g, (_, c: string) => ({ s: " ", ":": ";", "\\": "\\", r: "\r", n: "\n" })[c] ?? c);
}

export function parseIrcLine(line: string): IrcMessage | null {
  let rest = line.replace(/\r?\n$/, "");
  if (!rest) return null;
  const tags: Record<string, string> = {};
  if (rest.startsWith("@")) {
    const end = rest.indexOf(" ");
    if (end < 0) return null;
    for (const pair of rest.slice(1, end).split(";")) {
      const eq = pair.indexOf("=");
      if (eq < 0) tags[pair] = "";
      else tags[pair.slice(0, eq)] = unescapeTag(pair.slice(eq + 1));
    }
    rest = rest.slice(end + 1);
  }
  let prefix = "";
  if (rest.startsWith(":")) {
    const end = rest.indexOf(" ");
    if (end < 0) return null;
    prefix = rest.slice(1, end);
    rest = rest.slice(end + 1);
  }
  const params: string[] = [];
  while (rest) {
    if (rest.startsWith(":")) {
      params.push(rest.slice(1));
      break;
    }
    const end = rest.indexOf(" ");
    if (end < 0) {
      params.push(rest);
      break;
    }
    params.push(rest.slice(0, end));
    rest = rest.slice(end + 1);
  }
  const command = params.shift();
  return command ? { tags, prefix, command, params } : null;
}

function roleOf(badges: string): ChatMessage["role"] {
  const names = badges.split(",").map((b) => b.split("/")[0]);
  if (names.includes("broadcaster")) return "owner";
  if (names.includes("moderator")) return "mod";
  if (names.includes("vip")) return "vip";
  if (names.includes("subscriber") || names.includes("founder")) return "member";
  return null;
}

/** A chat line or a sub / raid notice → a chat message; everything else → null. */
export function toChatMessage(m: IrcMessage, now = Date.now()): ChatMessage | null {
  if (m.command !== "PRIVMSG" && m.command !== "USERNOTICE") return null;
  const nick = m.prefix.split("!")[0] ?? "";
  const author = m.tags["display-name"] || m.tags.login || nick || "someone";
  const at = Number(m.tags["tmi-sent-ts"]) || now;
  const id = `tw:${m.tags.id || `${at}-${author}`}`;
  const base = {
    id,
    platform: "twitch" as const,
    author,
    color: /^#[0-9a-f]{6}$/i.test(m.tags.color ?? "") ? m.tags.color! : null,
    at,
    role: roleOf(m.tags.badges ?? ""),
    first: false,
    mention: false,
  };

  if (m.command === "USERNOTICE") {
    // Subs, resubs, gifts, raids: Twitch writes the sentence for us.
    const system = m.tags["system-msg"] ?? "";
    const said = m.params[1] ?? "";
    if (!system && !said) return null;
    return { ...base, kind: "event", text: said ? `${system} “${said}”` : system, paid: null };
  }

  let text = m.params[1] ?? "";
  // "/me waves" arrives as \x01ACTION waves\x01.
  const action = /^\u0001ACTION (.*)\u0001$/.exec(text);
  if (action) text = action[1] ?? "";
  const bits = Number(m.tags.bits);
  return {
    ...base,
    kind: "message",
    text,
    paid: bits > 0 ? `${bits} bits` : null,
    first: m.tags["first-msg"] === "1",
  };
}

/** "#YourName" / "yourname" → "yourname"; null if it can't be a Twitch login. */
export function normalizeTwitchChannel(raw: string): string | null {
  const name = raw.trim().replace(/^#/, "").toLowerCase();
  return /^[a-z0-9_]{3,25}$/.test(name) ? name : null;
}

export class TwitchFeed implements ChatFeed {
  #channel: string;
  #sink: ChatSink;
  #ws: WebSocket | null = null;
  #running = false;
  #retry: NodeJS.Timeout | null = null;
  #joinTimer: NodeJS.Timeout | null = null;
  #backoff = 2_000;
  #socketFactory: (url: string) => WebSocket;

  constructor(channel: string, sink: ChatSink, socketFactory: (url: string) => WebSocket = (url) => new WebSocket(url)) {
    this.#channel = channel;
    this.#sink = sink;
    this.#socketFactory = socketFactory;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#connect();
  }

  stop(): void {
    this.#running = false;
    if (this.#retry) clearTimeout(this.#retry);
    if (this.#joinTimer) clearTimeout(this.#joinTimer);
    this.#retry = this.#joinTimer = null;
    const ws = this.#ws;
    this.#ws = null;
    ws?.removeAllListeners();
    ws?.on("error", () => {});
    ws?.terminate();
  }

  #connect(): void {
    if (!this.#running) return;
    this.#sink.status("connecting", null);
    const ws = this.#socketFactory(URL);
    this.#ws = ws;
    ws.on("open", () => {
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send("PASS SCHMOOPIIE");
      ws.send(`NICK justinfan${10_000 + Math.floor(Math.random() * 80_000)}`);
      ws.send(`JOIN #${this.#channel}`);
      this.#joinTimer = setTimeout(() => {
        this.#sink.status("error", `Twitch didn't open #${this.#channel}: check the channel name in deck.jsonc`);
      }, JOIN_TIMEOUT_MS);
    });
    ws.on("message", (data) => {
      for (const line of data.toString().split("\r\n")) this.#onLine(line);
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      if (this.#ws !== ws || !this.#running) return;
      this.#ws = null;
      if (this.#joinTimer) clearTimeout(this.#joinTimer);
      this.#sink.status("connecting", "Lost Twitch chat, reconnecting…");
      this.#retry = setTimeout(() => {
        this.#retry = null;
        this.#connect();
      }, this.#backoff);
      this.#backoff = Math.min(MAX_BACKOFF_MS, this.#backoff * 2);
    });
  }

  #onLine(line: string): void {
    const m = parseIrcLine(line);
    if (!m) return;
    switch (m.command) {
      case "PING":
        this.#ws?.send(`PONG :${m.params[0] ?? "tmi.twitch.tv"}`);
        return;
      case "ROOMSTATE":
        if (this.#joinTimer) clearTimeout(this.#joinTimer);
        this.#joinTimer = null;
        this.#backoff = 2_000;
        this.#sink.status("live", null);
        return;
      case "RECONNECT":
        this.#ws?.close();
        return;
      default: {
        const message = toChatMessage(m);
        if (message) this.#sink.message(message);
      }
    }
  }
}
