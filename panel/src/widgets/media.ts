// Now playing (cover, controls, volume) and the PC's sound: speakers and mic.

import { el, setText } from "../dom.ts";
import { icon, setIcon, type IconName } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

function iconButton(name: IconName, label: string, className = ""): { btn: HTMLButtonElement; svg: SVGSVGElement } {
  const svg = icon(name);
  const btn = el("button", `icon-btn ${className}`.trim(), svg);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  return { btn, svg };
}

const SEND_EVERY_MS = 120;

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
  pressable(mute.btn, { onPress: () => ctx.run("volume.toggleMute") });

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

export function mediaWidget(def: Def<"media">, ctx: WidgetContext): HTMLElement {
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
    el("div", "controls", prev.btn, play.btn, next.btn, volumeFader(ctx)),
  );

  pressable(prev.btn, { onPress: () => ctx.run("media.previous") });
  pressable(play.btn, { onPress: () => ctx.run("media.playpause") });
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
  pressable(mic, { onPress: () => ctx.run("mic.toggle") });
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
