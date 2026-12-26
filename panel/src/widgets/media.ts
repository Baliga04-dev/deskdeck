// Now playing (cover, controls, volume) and the PC's sound: speakers and mic.

import type { MediaState, StateMap } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon, type IconName } from "../icons.ts";
import { songPosition, songTime } from "../song.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

export function iconButton(name: IconName, label: string, className = ""): { btn: HTMLButtonElement; svg: SVGSVGElement } {
  const svg = icon(name);
  const btn = el("button", `icon-btn ${className}`.trim(), svg);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  return { btn, svg };
}

const SEND_EVERY_MS = 120;

/**
 * Runs a toggle and shows the new state at once: the PC only looks once a second, and a key that seems to have done
 * nothing gets tapped again. If the PC hasn't confirmed it by then, the old state comes back.
 */
export async function flip<T extends "audio" | "media">(ctx: WidgetContext, topic: T, action: string, change: Partial<NonNullable<StateMap[T]>>): Promise<void> {
  const before = ctx.store.get(topic);
  const guess = before ? ({ ...before, ...change } as StateMap[T]) : null;
  if (guess) ctx.store.set(topic, guess);
  const undo = () => {
    if (guess && ctx.store.get(topic) === guess) ctx.store.set(topic, before as StateMap[T]);
  };
  if (await ctx.run(action)) window.setTimeout(undo, 2500);
  else undo();
}

/** The PC's master volume: a mute key, a fader and its number. */
function volumeFader(ctx: WidgetContext): HTMLElement {
  const mute = iconButton("volume", "Mute speakers", "vol-mute");
  const range = el("input", "fader");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.setAttribute("aria-label", "Volume");
  const value = el("span", "fader-value", "—");
  const root = el("div", "vol", mute.btn, range, value);
  pressable(mute.btn, { onPress: () => flip(ctx, "audio", "volume.toggleMute", { muted: !ctx.store.get("audio")?.muted }) });

  let dragging = false;
  let holdUntil = 0; // ignore echoes from the PC just after a drag
  let timer: number | undefined;
  let sent = -1;
  const show = (v: number) => {
    range.style.setProperty("--fill", `${v}%`);
    setText(value, String(v));
  };
  const send = () => {
    const v = Number(range.value);
    if (v === sent) return;
    sent = v;
    void ctx.run("volume.set", { level: v });
  };
  range.addEventListener("input", () => {
    show(Number(range.value));
    if (timer !== undefined) return;
    send();
    timer = window.setTimeout(() => {
      timer = undefined;
      send();
    }, SEND_EVERY_MS);
  });
  range.addEventListener("pointerdown", () => (dragging = true));
  const release = () => {
    if (dragging) holdUntil = Date.now() + 900;
    dragging = false;
    send();
  };
  range.addEventListener("pointerup", release);
  range.addEventListener("pointercancel", release);

  ctx.sub("audio", (a) => {
    const off = a?.volume === null || a?.volume === undefined;
    root.classList.toggle("muted", a?.muted === true);
    mute.btn.disabled = range.disabled = off;
    setIcon(mute.svg, a?.muted ? "volumeOff" : "volume");
    mute.btn.setAttribute("aria-label", a?.muted ? "Unmute speakers" : "Mute speakers");
    if (off) return setText(value, "—");
    if (dragging || Date.now() < holdUntil) return;
    sent = a!.volume!;
    range.value = String(sent);
    show(sent);
  });
  return root;
}

/** How far the song is. Not there at all when the app doesn't say. */
function progressLine(ctx: WidgetContext): HTMLElement {
  const at = el("span");
  const of = el("span");
  const root = el("div", "progress", el("div", "progress-line"), el("div", "progress-times", at, of));
  const update = () => {
    const song = ctx.store.get("media");
    root.hidden = !song?.timeline;
    if (!song?.timeline) return;
    const position = songPosition(song, ctx.store.now());
    root.style.setProperty("--fill", `${(position / song.timeline.duration) * 100}%`);
    setText(at, songTime(position));
    setText(of, songTime(song.timeline.duration));
  };
  ctx.sub("media", update);
  ctx.every(1000, update);
  return root;
}

/** Paused or playing from where it is now, so the line doesn't jump back until the PC says so itself. */
export function played(ctx: WidgetContext): Partial<MediaState> {
  const song = ctx.store.get("media");
  const status = song?.status === "playing" ? "paused" : "playing";
  if (!song?.timeline) return { status };
  const now = ctx.store.now();
  return { status, timeline: { ...song.timeline, position: songPosition(song, now), at: now } };
}

export function mediaWidget(def: Def<"media">, ctx: WidgetContext, opts: { progress?: boolean } = {}): HTMLElement {
  const root = tile(def, "media");
  const cover = el("img", "cover");
  cover.alt = "";
  const blank = el("div", "cover blank", icon("music"));
  const app = el("div", "app");
  const title = el("div", "title", "Nothing playing");
  const artist = el("div", "artist");
  const prev = iconButton("previous", "Previous");
  const play = iconButton("play", "Play", "play");
  const next = iconButton("next", "Next");
  root.append(
    el("div", "now", cover, blank, el("div", "track", app, title, artist)),
    ...(opts.progress ? [progressLine(ctx)] : []),
    el("div", "controls", prev.btn, play.btn, next.btn, volumeFader(ctx)),
  );

  pressable(prev.btn, { onPress: () => ctx.run("media.previous") });
  pressable(play.btn, { onPress: () => flip(ctx, "media", "media.playpause", played(ctx)) });
  pressable(next.btn, { onPress: () => ctx.run("media.next") });

  ctx.sub("art", (art) => {
    if (art) cover.src = art;
    cover.hidden = !art;
    blank.hidden = !!art;
  });
  ctx.sub("media", (m) => {
    const playing = m?.status === "playing";
    root.classList.toggle("idle", !m);
    setText(app, m?.app ?? "");
    setText(title, m ? m.title || "Unknown title" : "Nothing playing");
    setText(artist, m ? m.artist : "Play something on your PC");
    setIcon(play.svg, playing ? "pause" : "play");
    play.btn.setAttribute("aria-label", playing ? "Pause" : "Play");
  });
  return root;
}

export function volumeWidget(def: Def<"volume">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "volume");
  const mic = el("button", "key key-mic", icon("mic"), el("span", "lbl", "Mic"));
  mic.type = "button";
  const svg = mic.querySelector("svg")!;
  pressable(mic, { onPress: () => flip(ctx, "audio", "mic.toggle", { micMuted: !ctx.store.get("audio")?.micMuted }) });
  root.append(el("div", "label", def.title ?? "PC volume"), volumeFader(ctx), mic);
  ctx.sub("audio", (a) => {
    const muted = a?.micMuted === true;
    mic.disabled = a?.micMuted === null || !a;
    mic.classList.toggle("muted", muted);
    mic.setAttribute("aria-pressed", String(muted));
    setIcon(svg, muted ? "micOff" : "mic");
    setText(mic.querySelector(".lbl")!, muted ? "PC mic is off" : "PC mic is on");
  });
  return root;
}
