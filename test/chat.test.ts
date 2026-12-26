// Stream chat: the Twitch IRC parser, the YouTube page / continuation parser, both feeds against fakes,
// and the provider that merges them.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import type WebSocket from "ws";
import type { ChatSink } from "../agent/chat/feed.ts";
import { TwitchFeed, normalizeTwitchChannel, parseIrcLine, toChatMessage, unescapeTag } from "../agent/chat/twitch.ts";
import {
  YouTubeFeed,
  continuationOf,
  liveUrl,
  liveVideoId,
  normalizeYouTubeChannel,
  parseActions,
  parseChatPage,
} from "../agent/chat/youtube.ts";
import { setQuiet } from "../agent/log.ts";
import { ChatProvider, MAX_CHAT, mentionMatcher, type FeedFactory } from "../agent/providers/chat.ts";
import { StateStore } from "../agent/state.ts";
import type { ChatMessage, ChatSource } from "../shared/protocol.ts";

setQuiet(true);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function recordingSink() {
  const messages: ChatMessage[] = [];
  const statuses: [ChatSource["status"], string | null][] = [];
  const sink: ChatSink = {
    message: (m) => messages.push(m),
    status: (s, d) => statuses.push([s, d]),
  };
  return { sink, messages, statuses };
}

// ------------------------------------------------------------------------------------------ Twitch

describe("Twitch chat parsing", () => {
  it("parses tags, prefix, command and trailing text", () => {
    const m = parseIrcLine(
      "@badges=moderator/1,subscriber/12;color=#1E90FF;display-name=Night\\sOwl;first-msg=0;id=abc;tmi-sent-ts=1700000000000 :nightowl!nightowl@nightowl.tmi.twitch.tv PRIVMSG #demo :hello there: friend",
    );
    assert.ok(m);
    assert.equal(m.command, "PRIVMSG");
    assert.equal(m.prefix, "nightowl!nightowl@nightowl.tmi.twitch.tv");
    assert.deepEqual(m.params, ["#demo", "hello there: friend"]);
    assert.equal(m.tags["display-name"], "Night Owl");
    assert.equal(parseIrcLine("PING :tmi.twitch.tv")?.params[0], "tmi.twitch.tv");
    assert.equal(parseIrcLine(""), null);
  });

  it("unescapes tag values", () => {
    assert.equal(unescapeTag("a\\sb\\:c\\\\d"), "a b;c\\d");
  });

  it("turns chat lines, /me, bits and first messages into chat messages", () => {
    const line = (tags: string, text: string) => parseIrcLine(`@${tags} :u!u@u.tmi.twitch.tv PRIVMSG #demo :${text}`)!;
    const plain = toChatMessage(line("badges=moderator/1;color=#1E90FF;display-name=Mira;id=1;tmi-sent-ts=5", "hi"));
    assert.deepEqual(
      { id: plain?.id, author: plain?.author, role: plain?.role, color: plain?.color, at: plain?.at, text: plain?.text },
      { id: "tw:1", author: "Mira", role: "mod", color: "#1E90FF", at: 5, text: "hi" },
    );
    assert.equal(toChatMessage(line("display-name=A;id=2", "\u0001ACTION waves\u0001"))?.text, "waves");
    assert.equal(toChatMessage(line("display-name=A;id=3;bits=100", "cheer100"))?.paid, "100 bits");
    assert.equal(toChatMessage(line("display-name=A;id=4;first-msg=1", "hello"))?.first, true);
    assert.equal(toChatMessage(line("badges=broadcaster/1;display-name=Me;id=5", "x"))?.role, "owner");
    assert.equal(toChatMessage(line("badges=subscriber/3;display-name=S;id=6", "x"))?.role, "member");
    assert.equal(toChatMessage(line("color=;display-name=A;id=7", "x"))?.color, null);
  });

  it("shows subs and raids as events, and ignores everything else", () => {
    const raid = parseIrcLine("@display-name=Cap;id=9;msg-id=raid;system-msg=12\\sraiders\\sfrom\\sCap :tmi.twitch.tv USERNOTICE #demo")!;
    assert.deepEqual(
      { kind: toChatMessage(raid)?.kind, text: toChatMessage(raid)?.text },
      { kind: "event", text: "12 raiders from Cap" },
    );
    const resub = parseIrcLine("@display-name=S;id=10;system-msg=S\\ssubscribed :tmi.twitch.tv USERNOTICE #demo :still here")!;
    assert.equal(toChatMessage(resub)?.text, "S subscribed “still here”");
    assert.equal(toChatMessage(parseIrcLine(":tmi.twitch.tv ROOMSTATE #demo")!), null);
  });

  it("checks channel names", () => {
    assert.equal(normalizeTwitchChannel("#YourName"), "yourname");
    assert.equal(normalizeTwitchChannel("ab"), null);
    assert.equal(normalizeTwitchChannel("has space"), null);
  });
});

class FakeSocket extends EventEmitter {
  sent: string[] = [];
  terminated = false;
  send(line: string) {
    this.sent.push(line);
  }
  close() {
    this.emit("close");
  }
  terminate() {
    this.terminated = true;
  }
}

describe("TwitchFeed", () => {
  it("joins anonymously, answers PING, reports live and passes messages on", () => {
    const socket = new FakeSocket();
    const { sink, messages, statuses } = recordingSink();
    const feed = new TwitchFeed("demo", sink, () => socket as unknown as WebSocket);
    feed.start();
    socket.emit("open");
    assert.deepEqual(socket.sent.slice(0, 2), ["CAP REQ :twitch.tv/tags twitch.tv/commands", "PASS SCHMOOPIIE"]);
    assert.match(socket.sent[2]!, /^NICK justinfan\d+$/);
    assert.equal(socket.sent[3], "JOIN #demo");

    socket.emit("message", Buffer.from(":tmi.twitch.tv ROOMSTATE #demo\r\nPING :tmi.twitch.tv\r\n"));
    assert.equal(socket.sent.at(-1), "PONG :tmi.twitch.tv");
    socket.emit("message", Buffer.from("@display-name=A;id=1 :a!a@a.tmi.twitch.tv PRIVMSG #demo :hey\r\n"));
    assert.deepEqual(statuses.at(-1), ["live", null]);
    assert.deepEqual(messages.map((m) => m.text), ["hey"]);

    feed.stop();
    assert.equal(socket.terminated, true);
  });

  it("reconnects after the connection drops", async () => {
    const sockets: FakeSocket[] = [];
    const { sink, statuses } = recordingSink();
    const feed = new TwitchFeed("demo", sink, () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s as unknown as WebSocket;
    });
    feed.start();
    sockets[0]!.emit("close");
    assert.deepEqual(statuses.at(-1), ["connecting", "Lost Twitch chat, reconnecting…"]);
    feed.stop();
    await wait(10);
    assert.equal(sockets.length, 1, "no reconnect after stop");
  });
});

// ------------------------------------------------------------------------------------------ YouTube

const LIVE_HTML = `<html><link rel="canonical" href="https://www.youtube.com/watch?v=abcdefghijk">"isLiveNow":true</html>`;
const CHANNEL_HTML = `<html><link rel="canonical" href="https://www.youtube.com/@someone"></html>`;

function chatPageHtml(): string {
  const data = {
    contents: {
      liveChatRenderer: {
        continuations: [{ invalidationContinuationData: { continuation: "TOP", timeoutMs: 5000 } }],
        header: {
          liveChatHeaderRenderer: {
            viewSelector: {
              sortFilterSubMenuRenderer: {
                subMenuItems: [
                  { title: "Top chat", continuation: { reloadContinuationData: { continuation: "TOP" } } },
                  { title: "Live chat", continuation: { reloadContinuationData: { continuation: "ALL" } } },
                ],
              },
            },
          },
        },
      },
    },
  };
  return `<script>ytcfg.set({"INNERTUBE_API_KEY":"key123","INNERTUBE_CONTEXT_CLIENT_VERSION":"2.20261206.00.00"});</script><script>window["ytInitialData"] = ${JSON.stringify(data)};</script>`;
}

const text = (id: string, author: string, runs: unknown[], extra: object = {}) => ({
  addChatItemAction: {
    item: { liveChatTextMessageRenderer: { id, authorName: { simpleText: author }, message: { runs }, timestampUsec: "1700000000000000", ...extra } },
  },
});

describe("YouTube chat parsing", () => {
  it("checks handles and builds the /live address", () => {
    assert.equal(normalizeYouTubeChannel(" @Some.One "), "@Some.One");
    assert.equal(normalizeYouTubeChannel("UC" + "a".repeat(22)), "UC" + "a".repeat(22));
    assert.equal(normalizeYouTubeChannel("someone"), null);
    assert.equal(liveUrl("@x_y"), "https://www.youtube.com/@x_y/live");
    assert.equal(liveUrl("UC" + "a".repeat(22)), `https://www.youtube.com/channel/UC${"a".repeat(22)}/live`);
  });

  it("finds the live video only when the channel is live", () => {
    assert.equal(liveVideoId(LIVE_HTML), "abcdefghijk");
    assert.equal(liveVideoId(CHANNEL_HTML), null);
    assert.equal(liveVideoId(LIVE_HTML.replace('"isLiveNow":true', "")), null);
  });

  it("reads the chat page, preferring the full 'Live chat' view", () => {
    assert.deepEqual(parseChatPage(chatPageHtml()), { continuation: "ALL", clientVersion: "2.20261206.00.00", apiKey: "key123" });
    assert.equal(parseChatPage("<html>no chat here</html>"), null);
  });

  it("follows any kind of continuation", () => {
    assert.deepEqual(continuationOf([{ timedContinuationData: { continuation: "T", timeoutMs: 3000 } }]), { continuation: "T", timeoutMs: 3000 });
    assert.equal(continuationOf([]), null);
  });

  it("turns actions into messages: text, emoji, badges, Super Chats, members", () => {
    const messages = parseActions([
      text("1", "@ann", [{ text: "hi " }, { emoji: { emojiId: "👋", shortcuts: [":wave:"] } }]),
      text("2", "@mod", [{ text: "be nice" }], {
        authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: "MODERATOR" }, tooltip: "Moderator" } }],
      }),
      text("3", "@me", [{ text: "thanks" }], { authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: "OWNER" } } }] }),
      text("4", "@fan", [{ emoji: { emojiId: "UCx/abc", isCustomEmoji: true, shortcuts: [":party:"] } }], {
        authorBadges: [{ liveChatAuthorBadgeRenderer: { customThumbnail: { thumbnails: [] }, tooltip: "Member" } }],
      }),
      {
        addChatItemAction: {
          item: {
            liveChatPaidMessageRenderer: {
              id: "5",
              authorName: { simpleText: "@rich" },
              purchaseAmountText: { simpleText: "₹100.00" },
              message: { runs: [{ text: "GG" }] },
            },
          },
        },
      },
      {
        addChatItemAction: {
          item: { liveChatMembershipItemRenderer: { id: "6", authorName: { simpleText: "@new" }, headerSubtext: { simpleText: "Welcome to Members!" } } },
        },
      },
      { addChatItemAction: { item: { liveChatViewerEngagementMessageRenderer: { id: "7" } } } },
      { markChatItemAsDeletedAction: {} },
    ]);
    assert.deepEqual(
      messages.map((m) => [m.id, m.author, m.text, m.role, m.paid, m.kind]),
      [
        ["yt:1", "@ann", "hi 👋", null, null, "message"],
        ["yt:2", "@mod", "be nice", "mod", null, "message"],
        ["yt:3", "@me", "thanks", "owner", null, "message"],
        ["yt:4", "@fan", ":party:", "member", null, "message"],
        ["yt:5", "@rich", "GG", null, "₹100.00", "message"],
        ["yt:6", "@new", "Welcome to Members!", null, null, "event"],
      ],
    );
    assert.equal(messages[0]!.at, 1_700_000_000_000);
  });
});

/** A fake youtube.com: /live, the chat page, then get_live_chat answers from a queue. */
function fakeYouTube(opts: { live: boolean; polls: unknown[] }) {
  const requests: { url: string; body?: unknown }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/live")) return new Response(opts.live ? LIVE_HTML : CHANNEL_HTML);
    if (url.includes("/live_chat?")) return new Response(chatPageHtml());
    if (url.includes("get_live_chat")) return Response.json(opts.polls.shift() ?? {});
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return { fetchFn, requests };
}

const poll = (continuation: string, actions: unknown[]) => ({
  continuationContents: {
    liveChatContinuation: { continuations: [{ invalidationContinuationData: { continuation, timeoutMs: 1 } }], actions },
  },
});

describe("YouTubeFeed", () => {
  it("waits while the channel isn't live", async () => {
    const { fetchFn } = fakeYouTube({ live: false, polls: [] });
    const { sink, statuses } = recordingSink();
    const feed = new YouTubeFeed("@someone", sink, fetchFn, { liveCheckMs: 10_000, minPollMs: 1 });
    feed.start();
    await wait(30);
    feed.stop();
    assert.deepEqual(statuses.at(-1), ["waiting", "Waiting for @someone to go live"]);
  });

  it("reads chat, keeps only recent history at first, and notices when the stream ends", async () => {
    const history = Array.from({ length: 20 }, (_, i) => text(`h${i}`, "@old", [{ text: `old ${i}` }]));
    const { fetchFn, requests } = fakeYouTube({
      live: true,
      polls: [poll("NEXT1", history), poll("NEXT2", [text("new", "@ann", [{ text: "hello" }])]), {}],
    });
    const { sink, messages, statuses } = recordingSink();
    const feed = new YouTubeFeed("@someone", sink, fetchFn, { liveCheckMs: 10_000, minPollMs: 1 });
    feed.start();
    await wait(80);
    feed.stop();

    assert.equal(messages.filter((m) => m.author === "@old").length, 15, "only the last 15 history messages");
    assert.equal(messages.at(-1)?.text, "hello");
    const chatCalls = requests.filter((r) => r.url.includes("get_live_chat"));
    assert.match(chatCalls[0]!.url, /key=key123/);
    assert.deepEqual(
      chatCalls.map((r) => (r.body as { continuation: string }).continuation),
      ["ALL", "NEXT1", "NEXT2"],
    );
    assert.equal((chatCalls[0]!.body as { context: { client: { clientVersion: string } } }).context.client.clientVersion, "2.20261206.00.00");
    assert.deepEqual(statuses.map((s) => s[0]), ["connecting", "live", "waiting"]);
  });
});

// ------------------------------------------------------------------------------------------ provider

describe("ChatProvider", () => {
  const settings = { twitch: "demo", youtube: "@demo", highlight: ["captain"] };

  function setup() {
    const sinks: Record<string, ChatSink> = {};
    const started: string[] = [];
    const factory: FeedFactory = (platform, channel, sink) => {
      sinks[platform] = sink;
      return { start: () => started.push(`${platform}:${channel}`), stop: () => started.push(`stop ${platform}`) };
    };
    const store = new StateStore();
    let current = settings;
    const provider = new ChatProvider(store, () => current, factory);
    return { store, provider, sinks, started, set: (s: typeof settings) => (current = s) };
  }

  const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
    id,
    platform: "twitch",
    kind: "message",
    author: "someone",
    color: null,
    text: "hello",
    at: 1,
    role: null,
    paid: null,
    first: false,
    mention: false,
    ...over,
  });

  it("drops the lines a chat brings along when it connects again, also those the list has let go of", async () => {
    const { store, provider, sinks } = setup();
    provider.start();
    sinks.youtube!.message(msg("yt:1", { platform: "youtube" }));
    for (let i = 0; i < 2 * MAX_CHAT; i++) sinks.twitch!.message(msg(`tw:${i}`));
    for (const id of ["yt:1", "yt:2"]) sinks.youtube!.message(msg(id, { platform: "youtube" }));
    await wait(300);
    const { messages } = store.get("chat")!;
    assert.deepEqual([messages.length, messages.filter((m) => m.platform === "youtube").map((m) => m.id)], [MAX_CHAT, ["yt:2"]]);
    provider.stop();
  });

  it("starts one feed per configured platform and publishes their status", () => {
    const { store, provider, sinks, started } = setup();
    provider.start();
    assert.deepEqual(started, ["twitch:demo", "youtube:@demo"]);
    assert.deepEqual(store.get("chat")?.sources.map((s) => s.status), ["connecting", "connecting"]);
    sinks.youtube!.status("waiting", "Waiting for @demo to go live");
    provider.stop();
  });

  it("merges messages, drops repeats, marks mentions and keeps the last 60", async () => {
    const { store, provider, sinks } = setup();
    provider.start();
    sinks.twitch!.message(msg("tw:1", { text: "hey @demo nice play" }));
    sinks.twitch!.message(msg("tw:1"));
    sinks.youtube!.message(msg("yt:1", { platform: "youtube", text: "the CAPTAIN is here" }));
    sinks.twitch!.message(msg("tw:2", { text: "demolition time" }));
    sinks.twitch!.message(msg("tw:3", { text: "@demo me", role: "owner" }));
    await wait(300);
    const chat = store.get("chat")!;
    assert.deepEqual(
      chat.messages.map((m) => [m.id, m.mention]),
      [
        ["tw:1", true],
        ["yt:1", true],
        ["tw:2", false],
        ["tw:3", false],
      ],
    );
    for (let i = 0; i < 70; i++) sinks.twitch!.message(msg(`tw:x${i}`));
    await wait(300);
    assert.equal(store.get("chat")!.messages.length, MAX_CHAT);
    assert.equal(store.get("chat")!.messages.at(-1)!.id, "tw:x69");
    provider.stop();
  });

  it("is off when no channels are set, and restarts when deck.jsonc changes them", () => {
    const { store, provider, started, set } = setup();
    set({ twitch: "", youtube: "", highlight: [] });
    provider.start();
    assert.deepEqual(store.get("chat"), { sources: [], messages: [] });
    assert.match(provider.status(), /off/);
    set({ twitch: "other", youtube: "", highlight: [] });
    provider.reconfigure();
    assert.deepEqual(started, ["twitch:other"]);
    provider.stop();
  });
});

describe("mentionMatcher", () => {
  it("matches whole words, with or without @, in any case", () => {
    const m = mentionMatcher(["Demo", "@cap"]);
    assert.equal(m("hi demo"), true);
    assert.equal(m("hi @DEMO!"), true);
    assert.equal(m("demolition"), false);
    assert.equal(m("cap?"), true);
    assert.equal(mentionMatcher([])("anything"), false);
  });
});
