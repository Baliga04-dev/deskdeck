// Stream page tiles built to be read at arm's length mid-game:
//   obs-live     go live / end (hold), live timer, stream health, a mic key you can't miss, record
//   obs-moments  Starting / Live / BRB / Ending: scene + mic in one tap
//   obs-mixer    volume faders with mute for OBS audio sources

import { DEFAULT_MIC_INPUT, DEFAULT_MIXER, DEFAULT_MOMENTS, type MomentDef } from "../../../shared/deck.ts";
import type { ObsState } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { bitrate } from "../format.ts";
import { icon, isIconName, setIcon, type IconName } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

type Input = ObsState["inputs"][number];

function findInput(o: ObsState | null | undefined, name: string): Input | undefined {
  return o?.connected ? o.inputs.find((i) => i.name === name) : undefined;
}

// ---------------------------------------------------------------- go live strip

export function obsLiveWidget(def: Def<"obs-live">, ctx: WidgetContext): HTMLElement {
  const micInput = def.mic ?? DEFAULT_MIC_INPUT;
  const root = tile(def, "obs-live");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", def.title ?? "Stream");

  const goText = el("span", "lbl", "Go live");
  const go = el("button", "live-go", el("span", "hold-fill"), icon("broadcast"), goText, el("span", "hold-hint", "Hold"));
  go.type = "button";

  const pill = el("span", "pill", "Offline");
  const tc = el("span", "live-tc");
  const health = el("p", "live-health");
  const announce = el("span", "sr-only");
  announce.setAttribute("aria-live", "assertive");
  const status = el("div", "live-status", el("div", "live-top", pill, tc), health, announce);

  const micSvg = icon("mic");
  const micText = el("span", "lbl", "Mic");
  const mic = el("button", "live-mic", micSvg, micText);
  mic.type = "button";
  const recText = el("span", "lbl", "Record");
  const rec = el("button", "live-rec", icon("record"), recText);
  rec.type = "button";
  const open = el("button", "live-open", icon("openApp"), el("span", "lbl", "Open OBS"));
  open.type = "button";

  // Layout lives on an inner row: a container query can restyle it (portrait), not the tile itself.
  root.append(el("div", "live-row", go, status, mic, rec, open));
  // Starting and ending a stream both need a deliberate press-and-hold.
  const letGo = pressable(go, { hold: true, onPress: () => ctx.run("obs.toggleStream") });
  pressable(mic, { onPress: () => ctx.run("obs.toggleMute", { input: micInput }) });
  pressable(rec, { onPress: () => ctx.run("obs.toggleRecord") });
  pressable(open, { onPress: () => ctx.run("obs.launch") });

  let lastIssue: string | null = null;
  let wasLive = false;
  ctx.sub("obs", (o) => {
    const connected = o?.connected === true;
    const live = connected && o.streaming;
    const stream = live ? o.stream : null;

    // It is one switch for both: held to end a stream that has just ended by itself, it would start another.
    if (live !== wasLive) letGo();
    wasLive = live;

    go.disabled = !connected;
    go.classList.toggle("is-live", live);
    setText(goText, live ? "End" : "Go live");
    go.setAttribute("aria-label", live ? "End the stream (press and hold)" : "Go live (press and hold)");

    pill.classList.toggle("live", live);
    pill.classList.toggle("reconnecting", stream?.reconnecting === true);
    setText(pill, !connected ? "OBS off" : !live ? "Offline" : stream?.reconnecting ? "Reconnecting" : "Live");
    setText(tc, live ? stream?.timecode ?? "00:00:00" : "");

    // A failed go-live stays on the tile until the next try, so a glance shows you're not on air.
    const failed = connected && !live ? o.streamError ?? null : null;
    const tone = !connected ? "off" : live ? stream?.health ?? "good" : failed ? "bad" : "idle";
    root.dataset.health = tone;
    health.classList.toggle("is-error", failed !== null);
    if (!connected) {
      setText(health, o?.canLaunch ? "Open OBS to go live" : (o?.error ?? "Waiting for OBS…"));
    } else if (failed) {
      setText(health, `Not live: ${failed}`);
    } else if (!live) {
      setText(health, "Ready to go live");
    } else if (stream) {
      setText(health, stream.issue ?? `Stable\n${bitrate(stream.kbps)}, ${stream.droppedPct}% dropped`);
    }
    const issue = live && stream?.issue ? `Stream problem: ${stream.issue}` : failed ? `Couldn't go live: ${failed}` : null;
    if (issue !== lastIssue) {
      lastIssue = issue;
      setText(announce, issue ?? "");
    }

    const input = findInput(o, micInput);
    mic.disabled = !input;
    mic.classList.toggle("is-muted", input?.muted === true);
    setIcon(micSvg, input?.muted ? "micOff" : "mic");
    setText(micText, !input ? (connected ? "No mic" : "Mic") : input.muted ? "Mic off" : "Mic on");
    mic.setAttribute("aria-label", !input ? `No "${micInput}" source in OBS` : input.muted ? "Mic is off: tap to turn it on" : "Mic is on: tap to turn it off");
    mic.setAttribute("aria-pressed", String(input?.muted === true));

    const recording = connected && o.recording;
    rec.disabled = !connected;
    rec.classList.toggle("is-rec", recording);
    setText(recText, recording ? o.record?.timecode ?? "00:00:00" : "Record");
    rec.setAttribute("aria-label", recording ? "Stop recording" : "Start recording");

    open.hidden = connected || !o?.canLaunch;
    mic.hidden = rec.hidden = !open.hidden;
  });
  return root;
}

// ---------------------------------------------------------------- moments

function momentArgs(m: MomentDef, micInput: string): Record<string, string | boolean> {
  if (!m.mic || m.mic === "keep") return { scene: m.scene };
  return { scene: m.scene, input: micInput, mute: m.mic === "mute" };
}

function momentLabel(m: MomentDef): string {
  const mic = m.mic === "mute" ? " and mute the mic" : m.mic === "unmute" ? " and turn the mic on" : "";
  return `${m.label}: switch to ${m.scene}${mic}`;
}

export function obsMomentsWidget(def: Def<"obs-moments">, ctx: WidgetContext): HTMLElement {
  const micInput = def.mic ?? DEFAULT_MIC_INPUT;
  const moments = def.moments ?? DEFAULT_MOMENTS;
  const root = tile(def, "obs-moments");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", def.title ?? "Scenes");
  root.style.setProperty("--count", String(moments.length));

  const keys = moments.map((m) => {
    const sub = el("span", "m-sub");
    const key = el("button", "moment", isIconName(m.icon) ? icon(m.icon) : null, el("span", "m-label", m.label), sub);
    key.type = "button";
    key.setAttribute("aria-label", momentLabel(m));
    pressable(key, { onPress: () => ctx.run("obs.moment", momentArgs(m, micInput)) });
    return { m, key, sub };
  });
  root.append(el("div", "m-grid", ...keys.map((k) => k.key)));

  ctx.sub("obs", (o) => {
    const connected = o?.connected === true;
    for (const { m, key, sub } of keys) {
      const exists = connected && o.scenes.includes(m.scene);
      const current = exists && o.scene === m.scene;
      key.disabled = !exists;
      key.classList.toggle("current", current);
      key.classList.toggle("on-air", current && o.streaming);
      key.setAttribute("aria-pressed", String(current));
      const mic = m.mic === "mute" ? "mic off" : m.mic === "unmute" ? "mic on" : "";
      setText(sub, !connected ? "" : !exists ? "no scene" : current ? (o.streaming ? "on air" : "showing") : mic);
    }
  });
  return root;
}

// ---------------------------------------------------------------- mixer

const SEND_EVERY_MS = 120;

function channelIcon(input: string, label: string): IconName {
  const name = `${input} ${label}`.toLowerCase();
  if (name.includes("mic")) return "mic";
  if (name.includes("music") || name.includes("spotify")) return "music";
  return "volume";
}

export function obsMixerWidget(def: Def<"obs-mixer">, ctx: WidgetContext): HTMLElement {
  const channels = def.inputs ?? DEFAULT_MIXER;
  const root = tile(def, "obs-mixer");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", def.title ?? "Mixer");

  const rows = channels.map((ch) => {
    const label = ch.label ?? ch.input;
    const kind = channelIcon(ch.input, label);
    const muteSvg = icon(kind);
    const mute = el("button", "mx-mute", muteSvg);
    mute.type = "button";
    const range = el("input", "mx-range");
    range.type = "range";
    range.min = "0";
    range.max = "100";
    range.step = "1";
    range.setAttribute("aria-label", `${label} volume`);
    const value = el("span", "mx-value");
    const row = el("div", "mx-row", mute, el("span", "mx-name", label), range, value);
    pressable(mute, { onPress: () => ctx.run("obs.toggleMute", { input: ch.input }) });

    // While a finger is on the fader, the phone's value wins; OBS's echo would make it jump.
    let dragging = false;
    let holdUntil = 0; // OBS is still catching up just after a drag
    let timer: number | undefined;
    let sent = -1;
    const show = (v: number) => {
      range.style.setProperty("--fill", `${v}%`);
      setText(value, `${v}%`);
    };
    const send = () => {
      const v = Number(range.value);
      if (v === sent) return;
      sent = v;
      void ctx.run("obs.setVolume", { input: ch.input, value: v });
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
    range.addEventListener("change", release);

    return { ch, label, kind, row, mute, muteSvg, range, value, show, isDragging: () => dragging || Date.now() < holdUntil, resetSent: (v: number) => (sent = v) };
  });
  // No visible title: every row names itself, and the space goes to the faders.
  root.append(el("div", "mx-rows", ...rows.map((r) => r.row)));

  ctx.sub("obs", (o) => {
    for (const r of rows) {
      const input = findInput(o, r.ch.input);
      const missing = !input;
      r.row.classList.toggle("missing", missing);
      r.row.classList.toggle("muted", input?.muted === true);
      r.mute.disabled = missing;
      r.range.disabled = missing || input.volume === null;
      setIcon(r.muteSvg, input?.muted ? (r.kind === "mic" ? "micOff" : "volumeOff") : r.kind);
      r.mute.setAttribute("aria-label", missing ? `No "${r.ch.input}" source in OBS` : input.muted ? `Unmute ${r.label}` : `Mute ${r.label}`);
      r.mute.setAttribute("aria-pressed", String(input?.muted === true));
      if (missing) {
        setText(r.value, o?.connected ? "Not in OBS" : "OBS off");
        r.range.style.setProperty("--fill", "0%");
      } else if (!r.isDragging() && input.volume !== null) {
        r.range.value = String(input.volume);
        r.resetSent(input.volume);
        r.show(input.volume);
      }
    }
  });
  return root;
}
