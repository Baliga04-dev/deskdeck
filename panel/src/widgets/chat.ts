// Stream chat tile: Twitch and YouTube chat in one feed, read-only, sized to read at arm's length.
// New lines are appended (never a full redraw), and scrolling up pauses the auto-scroll.

import type { ChatMessage, ChatSource, ChatState } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { tile, type Def, type WidgetContext } from "./context.ts";

const PLATFORM = { twitch: "Twitch", youtube: "YouTube" } as const;
const STATUS_WORD: Record<ChatSource["status"], string> = {
  connecting: "connecting",
  live: "",
  waiting: "not live",
  error: "problem",
};
const ROLE_TAG: Record<NonNullable<ChatMessage["role"]>, string> = { owner: "You", mod: "Mod", vip: "VIP", member: "Sub" };

/** YouTube has no name colours; give each viewer a steady one from a palette that reads on black. */
const PALETTE = ["#7cc4ff", "#ffb86b", "#9be38b", "#f59ae6", "#ffd866", "#8be9fd", "#c3a6ff", "#ff9e9e"];

function hashColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

/** Twitch names can be dark blue on black; lift dark colours toward white until they read. */
export function readableColor(hex: string | null, name: string): string {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return hashColor(name);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
  if (lum >= 0.45) return hex;
  const t = Math.min(0.75, 0.45 - lum + 0.25);
  const mix = (c: number) => Math.round(c + (255 - c) * t);
  return `rgb(${mix(r!)} ${mix(g!)} ${mix(b!)})`;
}

/** One line of chat, the name first so the names stand in one column. Also in What you missed. */
export function messageNode(m: ChatMessage): HTMLElement {
  const li = el("li", `c-msg ${m.platform}${m.kind === "event" ? " event" : ""}${m.mention ? " mention" : ""}${m.paid ? " paid" : ""}${m.first ? " first" : ""}`);
  // Real spaces between the pieces: without them a long name and the first word count as one, and break in the middle.
  const add = (node: HTMLElement) => li.append(node, " ");
  li.append(el("span", "sr-only", `${PLATFORM[m.platform]}: `));
  // YouTube's "Welcome to the channel!" doesn't say who; Twitch's lines already do.
  if (m.kind !== "event" || (m.author && !m.text.includes(m.author))) {
    const author = el("span", "c-author", m.author);
    if (m.kind !== "event") author.style.setProperty("--who", readableColor(m.color, m.author));
    add(author);
  }
  if (m.role) add(el("span", `c-tag ${m.role}`, m.role === "member" && m.platform === "youtube" ? "Member" : ROLE_TAG[m.role]));
  if (m.first) add(el("span", "c-tag first", "First time"));
  if (m.paid) add(el("span", "c-paid", m.paid));
  if (m.text) li.append(el("span", "c-text", m.text));
  return li;
}

function sourcePill(s: ChatSource): HTMLElement {
  const word = STATUS_WORD[s.status];
  const pill = el("span", "c-src", el("span", "c-dot"), PLATFORM[s.platform], word ? el("span", "c-state", ` ${word}`) : null);
  pill.dataset.platform = s.platform;
  pill.dataset.status = s.status;
  pill.title = s.detail ?? `${PLATFORM[s.platform]} ${s.channel}`;
  return pill;
}

function emptyText(c: ChatState | null | undefined): string {
  if (!c) return "Waiting for the PC…";
  if (c.sources.length === 0) {
    return 'Add your channels in config/deck.jsonc, and chat shows here. "chat": { "twitch": "yourname", "youtube": "@yourname" }';
  }
  // Source details are short phrases ("Waiting for @x to go live"): end each as a sentence.
  const notes = c.sources
    .filter((s) => s.status !== "live" && s.detail)
    .map((s) => (/[.!?…]$/.test(s.detail!) ? s.detail : `${s.detail}.`));
  return [...notes, "Chat from Twitch and YouTube shows here."].join(" ");
}

export function streamChatWidget(def: Def<"stream-chat">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "stream-chat");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", def.title ?? "Stream chat");
  const sources = el("div", "c-sources");
  const note = el("p", "c-note");
  note.hidden = true;
  const log = el("ol", "c-log");
  log.setAttribute("role", "log");
  // A busy chat would talk over everything else; screen reader users can read the list instead.
  log.setAttribute("aria-live", "off");
  log.setAttribute("aria-label", "Chat messages");
  const empty = el("p", "c-empty");
  const more = el("button", "c-more");
  more.type = "button";
  more.hidden = true;

  root.append(el("div", "c-head", el("div", "label", def.title ?? "Chat"), sources), note, log, empty, more);

  const rendered = new Map<string, HTMLElement>();
  let stick = true;
  let unseen = 0;
  const toBottom = () => {
    log.scrollTop = log.scrollHeight;
    unseen = 0;
    more.hidden = true;
  };
  // A line about a problem over the log, or turning the phone, takes room at the top; the newest lines stay where they are.
  new ResizeObserver(() => stick && toBottom()).observe(log);
  log.addEventListener("scroll", () => {
    stick = log.scrollHeight - log.scrollTop - log.clientHeight < 32;
    if (stick && unseen) toBottom();
  });
  more.addEventListener("click", () => {
    stick = true;
    toBottom();
  });

  let shownSources = "";
  ctx.sub("chat", (c) => {
    const key = JSON.stringify(c?.sources ?? []);
    if (key !== shownSources) {
      shownSources = key;
      sources.replaceChildren(...(c?.sources ?? []).map(sourcePill));
      const problem = c?.sources.find((s) => s.status === "error" && s.detail);
      note.hidden = !problem;
      setText(note, problem?.detail ?? "");
    }

    const messages = c?.messages ?? [];
    const ids = new Set(messages.map((m) => m.id));
    for (const [id, node] of rendered) {
      if (!ids.has(id)) {
        node.remove();
        rendered.delete(id);
      }
    }
    let added = 0;
    for (const m of messages) {
      if (rendered.has(m.id)) continue;
      const node = messageNode(m);
      log.append(node);
      rendered.set(m.id, node);
      added++;
    }
    log.hidden = messages.length === 0;
    empty.hidden = messages.length > 0;
    setText(empty, emptyText(c));
    if (added === 0) return;
    if (stick) {
      requestAnimationFrame(toBottom);
    } else {
      unseen += added;
      more.hidden = false;
      setText(more, `${unseen} new ↓`);
    }
  });
  return root;
}
