// The timeline of a stream as plain shapes: matches as bars with map and score, breaks, clips, chat and the hours.
// Only arithmetic, so the page (SVG) and the saved picture (canvas) draw the very same thing, and it can be tested.
// Time runs to the right, or down when the phone is upright.

import type { RecapState } from "../../shared/protocol.ts";
import { outcome } from "../../shared/recap.ts";

export type Style = "map" | "score" | "time";
/** won and text are the brightest; open is a match without an end; quiet is for words and lines that can wait. */
export type Tone = "won" | "lost" | "open" | "break" | "chat" | "quiet" | "track";
export type Shape =
  | { kind: "box"; x: number; y: number; w: number; h: number; r: number; tone: Tone }
  /** x is the start, middle or end of the words, y their baseline. */
  | { kind: "text"; x: number; y: number; text: string; style: Style; size: number; anchor: "start" | "middle" | "end"; tone: Tone }
  /** A saved clip, by its middle. */
  | { kind: "clip"; x: number; y: number; size: number };

export interface ChartOptions {
  width: number;
  height: number;
  /** 1 on the phone; larger for a picture. */
  scale?: number;
  down?: boolean;
  /** Width of a text in px at a font size in px. */
  measure(text: string, style: Style, size: number): number;
  /** "9:05 PM", or "9 PM" for a whole hour. */
  clock(at: number, wholeHour: boolean): string;
}

/** Font sizes: with room, and where it is tight. */
const SIZE: Record<Style, [number, number]> = { map: [18, 16], score: [20, 18], time: [14, 14] };

/** Chat this quiet doesn't get tall bars, or one message would look like a crowd. */
const FEW = 5;
const HOUR = 3_600_000;

interface Bar {
  at: number;
  size: number;
  /** Where the next match starts, or the end. */
  next: number;
  map: string;
  score: string;
  tone: "won" | "lost" | "open";
  /** Still going when the stream ended. */
  runsOn: boolean;
}

interface Label {
  at: number;
  /** Where the score ends when it stands on the same line. */
  end: number;
  bar: Bar;
  map: boolean;
}

/** Hours between start and end that fit between the two times at the ends: every one, or every 2nd, 3rd, 6th or 12th. */
export function hours(from: number, to: number, fits: (shown: number[]) => boolean): number[] {
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  for (const step of [1, 2, 3, 6, 12]) {
    const shown: number[] = [];
    for (let t = first.getTime() + HOUR; t < to; t += HOUR) if (new Date(t).getHours() % step === 0) shown.push(t);
    if (fits(shown)) return shown;
  }
  return [];
}

/**
 * Puts words beside the bars, as many as fit, never over each other. They stay clear of the next match too, unless
 * the matches are so short that hardly one would have words: then every second or third has them.
 */
function label(bars: Bar[], length: number, gap: number, need: (b: Bar, map: boolean) => number, over = false): Label[] {
  const out: Label[] = [];
  let edge = 0;
  for (const bar of bars) {
    const last = bar.next >= length;
    const limit = last || over ? length : bar.next - gap;
    for (const map of [true, false]) {
      const wide = need(bar, map);
      // Only at the very end the words may start before their bar.
      const at = last ? Math.min(bar.at, limit - wide) : bar.at;
      if (at < edge || at + wide > limit) continue;
      const end = Math.max(at + wide, bar.at + bar.size);
      out.push({ at, end, bar, map });
      edge = at + wide + gap;
      break;
    }
  }
  return !over && out.length * 2 < bars.length ? label(bars, length, gap, need, true) : out;
}

export function chart(r: RecapState, o: ChartOptions): Shape[] {
  const k = o.scale ?? 1;
  const down = o.down ?? false;
  const length = down ? o.height : o.width;
  const span = Math.max(1, r.endedAt - r.startedAt);
  const pos = (t: number) => ((t - r.startedAt) / span) * length;
  const text = (style: Style, small = false) => SIZE[style][small ? 1 : 0] * k;
  const wide = (s: string, style: Style, small = false) => o.measure(s, style, text(style, small));

  const bars = r.matches.map((m, i): Bar => {
    const how = outcome(m);
    const at = pos(m.from);
    const next = r.matches[i + 1];
    return {
      at,
      size: Math.max(3 * k, pos(m.to) - at - (next ? k : 0)),
      next: next ? pos(next.from) : length,
      map: m.map,
      score: `${m.score.us} – ${m.score.them}`,
      tone: how === "won" ? "won" : how === "open" ? "open" : "lost",
      runsOn: how === "open" && m.to >= r.endedAt,
    };
  });
  const words = (b: Bar): Tone => (b.tone === "won" ? "won" : "quiet");
  // Marks on top of each other can't be counted anyway: the number is in the line above.
  const mark = 18 * k;
  const clips: number[] = [];
  for (const c of [...r.clips].sort((a, b) => a - b)) {
    const at = Math.min(Math.max(pos(c), mark / 2), length - mark / 2);
    if (at - (clips.at(-1) ?? -mark) >= mark * 0.8) clips.push(at);
  }
  const chat = r.chat?.total ? r.chat.counts : [];
  const peak = Math.max(FEW, ...chat);
  const breaks = r.breaks.map((b) => {
    const size = Math.max(6 * k, pos(b.to) - pos(b.from));
    return { at: Math.min(pos(b.from), length - size), size };
  });
  const ends = [o.clock(r.startedAt, false), o.clock(r.endedAt, false)] as const;

  return down ? drawDown() : drawAcross();

  function drawAcross(): Shape[] {
    const out: Shape[] = [];
    const pad = 14 * k;
    const oneLine = label(bars, length, pad, (b, map) => (map ? wide(b.map, "map") + pad + wide(b.score, "score") : Infinity));
    const stacked = bars.some((b) => b.tone !== "open" && !oneLine.some((l) => l.bar === b));
    const labels = stacked
      ? label(bars, length, 7 * k, (b, map) => Math.max(map ? wide(b.map, "map", true) : 0, wide(b.score, "score", true)))
      : oneLine;

    // The rows that have something in them, from the top, and then as a block in the middle of the space there is.
    const row = bars.length || breaks.length || clips.length || !chat.length;
    const labelRow = labels.length ? (stacked ? 48 : 32) * k : 0;
    const clipRow = clips.length ? 32 * k : 0;
    const timeRow = 24 * k;
    const fixed = labelRow + (row ? 10 * k : 0) + clipRow + timeRow;
    const chatRow = chat.length ? Math.min(70 * k, Math.max(24 * k, o.height - fixed)) : 0;
    let y = Math.max(0, (o.height - fixed - chatRow) / 2);

    for (const l of labels) {
      const { bar } = l;
      const tone = words(bar);
      const score = { kind: "text", text: bar.score, style: "score", size: text("score", stacked), tone } as const;
      if (stacked) {
        if (l.map) out.push({ kind: "text", x: l.at, y: y + 16 * k, text: bar.map, style: "map", size: text("map", true), anchor: "start", tone });
        out.push({ ...score, x: l.at, y: y + 38 * k, anchor: "start" });
      } else {
        out.push({ kind: "text", x: l.at, y: y + 20 * k, text: bar.map, style: "map", size: text("map"), anchor: "start", tone });
        out.push({ ...score, x: l.end, y: y + 20 * k, anchor: "end" });
      }
    }
    y += labelRow;
    if (row) {
      // With no match on it there is still a stream for the breaks and clips to sit on.
      if (!bars.length) out.push({ kind: "box", x: 0, y: y + 4 * k, w: length, h: 2 * k, r: k, tone: "track" });
      for (const b of bars) {
        out.push({ kind: "box", x: b.at, y, w: b.size, h: 10 * k, r: 3 * k, tone: b.tone });
        if (b.runsOn) out.push({ kind: "box", x: length - Math.min(4 * k, b.size), y, w: Math.min(4 * k, b.size), h: 10 * k, r: 0, tone: b.tone });
      }
      for (const b of breaks) out.push({ kind: "box", x: b.at, y: y + 3 * k, w: b.size, h: 4 * k, r: 2 * k, tone: "break" });
      y += 10 * k;
    }
    for (const c of clips) out.push({ kind: "clip", x: c, y: y + 19 * k, size: mark });
    y += clipRow;
    const pitch = length / Math.max(1, chat.length);
    chat.forEach((v, i) => {
      const h = Math.max(2 * k, (v / peak) * (chatRow - 6 * k));
      out.push({ kind: "box", x: i * pitch + pitch * 0.1, y: y + chatRow - h, w: pitch * 0.8, h, r: Math.min(2 * k, h / 2), tone: "chat" });
    });
    y += chatRow + 19 * k;
    const time = { kind: "text", y, style: "time", size: text("time"), tone: "quiet" } as const;
    const free = [wide(ends[0], "time") + pad, length - wide(ends[1], "time") - pad] as const;
    const shown = hours(r.startedAt, r.endedAt, (list) => {
      let edge = free[0];
      return list.every((t) => {
        const half = wide(o.clock(t, true), "time") / 2;
        if (pos(t) - half < free[0] || pos(t) + half > free[1]) return true; // the end's own time says enough
        const ok = pos(t) - half >= edge;
        edge = pos(t) + half + pad;
        return ok;
      });
    });
    out.push({ ...time, x: 0, text: ends[0], anchor: "start" }, { ...time, x: length, text: ends[1], anchor: "end" });
    for (const t of shown) {
      const name = o.clock(t, true);
      const half = wide(name, "time") / 2;
      if (pos(t) - half >= free[0] && pos(t) + half <= free[1]) out.push({ ...time, x: pos(t), text: name, anchor: "middle" });
    }
    return out;
  }

  function drawDown(): Shape[] {
    const out: Shape[] = [];
    const line = 26 * k;
    const labels = label(bars, length, 2 * k, () => line);
    const shown = hours(r.startedAt, r.endedAt, (list) => list.length < 2 || pos(list[1]!) - pos(list[0]!) >= line);
    const times = [...ends, ...shown.map((t) => o.clock(t, true))];

    let x = Math.max(...times.map((t) => wide(t, "time")));
    const time = { kind: "text", x: 0, style: "time", size: text("time"), anchor: "start", tone: "quiet" } as const;
    out.push({ ...time, y: 11 * k, text: ends[0] }, { ...time, y: length - k, text: ends[1] });
    for (const t of shown) if (pos(t) >= line && pos(t) <= length - line) out.push({ ...time, y: pos(t) + 5 * k, text: o.clock(t, true) });
    x += 16 * k;

    if (!bars.length) out.push({ kind: "box", x: x + 4 * k, y: 0, w: 2 * k, h: length, r: k, tone: "track" });
    for (const b of bars) {
      out.push({ kind: "box", x, y: b.at, w: 10 * k, h: b.size, r: 3 * k, tone: b.tone });
      if (b.runsOn) out.push({ kind: "box", x, y: length - Math.min(4 * k, b.size), w: 10 * k, h: Math.min(4 * k, b.size), r: 0, tone: b.tone });
    }
    for (const b of breaks) out.push({ kind: "box", x: x + 3 * k, y: b.at, w: 4 * k, h: b.size, r: 2 * k, tone: "break" });
    x += 10 * k;

    if (labels.length) {
      const score = x + 14 * k + Math.max(...labels.map((l) => wide(l.bar.map, "map"))) + 14 * k;
      for (const l of labels) {
        const base = l.at + 18 * k + Math.max(0, l.bar.size - line) / 2;
        const tone = words(l.bar);
        out.push({ kind: "text", x: x + 14 * k, y: base, text: l.bar.map, style: "map", size: text("map"), anchor: "start", tone });
        out.push({ kind: "text", x: score, y: base, text: l.bar.score, style: "score", size: text("score"), anchor: "start", tone });
      }
      x = score + Math.max(...labels.map((l) => wide(l.bar.score, "score")));
    }
    // The chat gets the rest of the width, from the clips on.
    if (clips.length) {
      x += 14 * k;
      for (const c of clips) out.push({ kind: "clip", x: x + mark / 2, y: c, size: mark });
      x += mark;
    }
    x += 14 * k;
    const pitch = length / Math.max(1, chat.length);
    chat.forEach((v, i) => {
      const w = Math.max(2 * k, (v / peak) * Math.max(0, o.width - x));
      out.push({ kind: "box", x, y: i * pitch + pitch * 0.15, w, h: pitch * 0.7, r: Math.min(2 * k, w / 2), tone: "chat" });
    });
    return out;
  }
}
