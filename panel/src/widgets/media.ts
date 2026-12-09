// Now playing + transport controls, and the master volume tile.

import { el, setText } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

function iconButton(name: Parameters<typeof icon>[0], label: string, className = ""): { btn: HTMLButtonElement; svg: SVGSVGElement } {
  const svg = icon(name);
  const btn = el("button", `icon-btn ${className}`.trim(), svg);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  return { btn, svg };
}

export function mediaWidget(def: Def<"media">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "media");
  const label = el("div", "label", def.title ?? "Now playing");
  const title = el("div", "title", "Nothing playing");
  const artist = el("div", "artist");
  const prev = iconButton("previous", "Previous");
  const play = iconButton("play", "Play or pause", "play");
  const next = iconButton("next", "Next");
  root.append(label, el("div", "main", el("div", "track", title, artist), el("div", "controls", prev.btn, play.btn, next.btn)));

  pressable(prev.btn, { onPress: () => ctx.run("media.previous") });
  pressable(play.btn, { onPress: () => ctx.run("media.playpause") });
  pressable(next.btn, { onPress: () => ctx.run("media.next") });

  ctx.sub("media", (m) => {
    if (!m) {
      setText(label, def.title ?? "Now playing");
      setText(title, "Nothing playing");
      setText(artist, "");
      setIcon(play.svg, "play");
      return;
    }
    setText(label, [m.app, m.status === "playing" ? "Playing" : m.status === "paused" ? "Paused" : ""].filter(Boolean).join(" · "));
    setText(title, m.title || "Unknown title");
    setText(artist, m.artist);
    setIcon(play.svg, m.status === "playing" ? "pause" : "play");
  });
  return root;
}

const SEND_EVERY_MS = 120;

export function volumeWidget(def: Def<"volume">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "volume");
  const mute = iconButton("volume", "Mute speakers");
  const mic = iconButton("mic", "Mute microphone");
  const down = iconButton("minus", "Volume down");
  const up = iconButton("plus", "Volume up");
  const fill = el("div", "fill");
  const pct = el("div", "pct", "—");
  const slider = el("div", "slider", fill, pct);
  root.append(
    el("div", "head", el("div", "label", def.title ?? "Volume"), mute.btn, mic.btn),
    el("div", "main", down.btn, slider, up.btn),
  );

  pressable(mute.btn, { onPress: () => ctx.run("volume.toggleMute") });
  pressable(mic.btn, { onPress: () => ctx.run("mic.toggle") });
  pressable(down.btn, { onPress: () => ctx.run("volume.down") });
  pressable(up.btn, { onPress: () => ctx.run("volume.up") });

  let dragging = false;
  let holdUntil = 0; // ignore echoes from the PC just after a drag
  let lastSent = 0;
  let pendingLevel: number | null = null;
  let sendTimer: number | undefined;

  const render = (level: number | null) => {
    fill.style.width = `${level ?? 0}%`;
    setText(pct, level === null ? "—" : `${level}%`);
  };

  const send = (level: number) => {
    pendingLevel = level;
    const wait = Math.max(0, lastSent + SEND_EVERY_MS - Date.now());
    clearTimeout(sendTimer);
    sendTimer = window.setTimeout(() => {
      if (pendingLevel === null) return;
      lastSent = Date.now();
      void ctx.run("volume.set", { level: pendingLevel });
      pendingLevel = null;
    }, wait);
  };

  const levelAt = (e: PointerEvent) => {
    const rect = slider.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * 100);
  };

  slider.addEventListener("pointerdown", (e) => {
    dragging = true;
    slider.classList.add("dragging");
    slider.setPointerCapture(e.pointerId);
    const level = levelAt(e);
    render(level);
    send(level);
  });
  slider.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const level = levelAt(e);
    render(level);
    send(level);
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    slider.classList.remove("dragging");
    holdUntil = Date.now() + 900;
  };
  slider.addEventListener("pointerup", stop);
  slider.addEventListener("pointercancel", stop);

  ctx.sub("audio", (a) => {
    root.classList.toggle("muted", a?.muted === true);
    mute.btn.classList.toggle("on", a?.muted === true);
    setIcon(mute.svg, a?.muted ? "volumeOff" : "volume");
    mic.btn.classList.toggle("on", a?.micMuted === true);
    setIcon(mic.svg, a?.micMuted ? "micOff" : "mic");
    mic.btn.disabled = a?.micMuted === null || a === undefined || a === null;
    if (!dragging && Date.now() > holdUntil) render(a?.volume ?? null);
  });
  return root;
}
