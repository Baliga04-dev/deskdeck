// OBS stream deck tiles: on-air status with go-live / record, scene switcher, input mute.

import { el, setText } from "../dom.ts";
import { bitrate } from "../format.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

export function obsStatusWidget(def: Def<"obs-status">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "obs-status");
  const livePill = el("span", "pill", "Offline");
  const liveTc = el("span", "tc");
  const stats = el("div", "stats");
  const recPill = el("span", "pill", "Not recording");
  const recTc = el("span", "tc small");
  const err = el("div", "err");

  const goLabel = el("span", "lbl", "Hold to go live");
  const goBtn = el("button", "big-btn go", el("span", "hold-fill"), goLabel);
  goBtn.type = "button";
  const recLabel = el("span", "lbl", "Record");
  const recBtn = el("button", "big-btn rec", icon("record"), recLabel);
  recBtn.type = "button";
  const openBtn = el("button", "big-btn open", icon("openApp"), el("span", "lbl", "Open OBS"));
  openBtn.type = "button";
  openBtn.hidden = true;
  const actions = el("div", "actions", goBtn, recBtn);

  root.append(
    el("div", "label", def.title ?? "Stream"),
    el("div", "onair", livePill, liveTc),
    stats,
    el("div", "onair", recPill, recTc),
    err,
    actions,
    openBtn,
  );

  // Going live and ending a stream both need a deliberate press-and-hold.
  const letGo = pressable(goBtn, { hold: true, onPress: () => ctx.run("obs.toggleStream") });
  pressable(recBtn, { onPress: () => ctx.run("obs.toggleRecord") });
  pressable(openBtn, { onPress: () => ctx.run("obs.launch") });

  let wasLive = false;
  ctx.sub("obs", (o) => {
    const connected = o?.connected === true;
    goBtn.disabled = !connected;
    recBtn.disabled = !connected;
    err.hidden = connected;
    setText(err, connected ? "" : o?.error ?? "Waiting for OBS…");
    openBtn.hidden = connected || !o?.canLaunch;
    actions.hidden = !openBtn.hidden;

    const live = connected && o.streaming;
    // One switch for both: see obsLiveWidget.
    if (live !== wasLive) letGo();
    wasLive = live;
    livePill.classList.toggle("live", live);
    setText(livePill, !connected ? "OBS off" : live ? (o.stream?.reconnecting ? "Reconnecting" : "Live") : "Offline");
    setText(liveTc, live ? o.stream?.timecode ?? "00:00:00" : "");
    stats.hidden = !live;
    if (live && o.stream) {
      stats.replaceChildren(
        bitrate(o.stream.kbps),
        ", ",
        el("span", o.stream.droppedPct >= 1 ? "bad" : "", `${o.stream.droppedPct}% dropped`),
      );
    }

    const recording = connected && o.recording;
    recPill.classList.toggle("rec", recording);
    recPill.classList.toggle("paused", recording && o.recordPaused);
    setText(recPill, recording ? (o.recordPaused ? "Paused" : "Recording") : "Not recording");
    setText(recTc, recording ? o.record?.timecode ?? "00:00:00" : "");

    goBtn.classList.toggle("go", !live);
    setText(goLabel, live ? "Hold to end" : "Hold to go live");
    goBtn.setAttribute("aria-label", live ? "End the stream (press and hold)" : "Go live (press and hold)");
    recBtn.classList.toggle("rec-on", recording);
    setText(recLabel, recording ? "Stop" : "Record");
  });
  return root;
}

function sceneColumns(count: number): number {
  if (count <= 3) return Math.max(1, count);
  if (count <= 4) return 2;
  if (count <= 6) return 3;
  return 4;
}

export function obsScenesWidget(def: Def<"obs-scenes">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "obs-scenes");
  const grid = el("div", "scenes");
  const placeholder = el("div", "placeholder");
  root.append(el("div", "label", def.title ?? "Scenes"), grid, placeholder);
  let shown = "";

  ctx.sub("obs", (o) => {
    const connected = o?.connected === true;
    root.classList.toggle("on-air", connected && o.streaming);
    placeholder.hidden = connected && o.scenes.length > 0;
    grid.hidden = !placeholder.hidden;
    if (!connected) {
      setText(placeholder, "Open OBS and turn on its WebSocket server. Your scenes show here.");
      return;
    }
    if (o.scenes.length === 0) {
      setText(placeholder, "No scenes in OBS yet.");
      return;
    }
    const key = o.scenes.join("\u0000");
    if (key !== shown) {
      shown = key;
      grid.style.gridTemplateColumns = `repeat(${sceneColumns(o.scenes.length)}, minmax(0, 1fr))`;
      grid.replaceChildren(
        ...o.scenes.map((name) => {
          const btn = el("button", "scene", name);
          btn.type = "button";
          btn.dataset.scene = name;
          pressable(btn, { onPress: () => ctx.run("obs.setScene", { scene: name }) });
          return btn;
        }),
      );
    }
    for (const btn of grid.children) {
      (btn as HTMLElement).classList.toggle("current", (btn as HTMLElement).dataset.scene === o.scene);
    }
  });
  return root;
}

export function obsMuteWidget(def: Def<"obs-mute">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "mute", "button");
  const svg = icon("mic");
  const state = el("span", "state", "—");
  root.append(svg, el("span", "name", def.label ?? def.input), state);
  root.setAttribute("aria-label", `Mute ${def.label ?? def.input} in OBS`);

  pressable(root, { onPress: () => ctx.run("obs.toggleMute", { input: def.input }) });

  ctx.sub("obs", (o) => {
    const input = o?.connected ? o.inputs.find((i) => i.name === def.input) : undefined;
    (root as HTMLButtonElement).disabled = !input;
    root.classList.toggle("missing", !input);
    root.classList.toggle("is-muted", input?.muted === true);
    setIcon(svg, input?.muted ? "micOff" : "mic");
    setText(state, !o?.connected ? "OBS off" : !input ? "Not in OBS" : input.muted ? "Muted" : "On");
  });
  return root;
}
