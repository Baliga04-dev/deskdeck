// What viewers see, from the phone:
//   show-preview  a live picture of the stream, or the button that builds the scenes
//   show-keys     Auto, and one key per view
//   show-quick    BRB / I'm back and the mic, for the chat page
//   show-camera   where the camera sits over the game, its size, camera on or off, how the game fills the picture

import { cameraRect } from "../../../shared/camera.ts";
import { CAMERA_SPOTS, DEFAULT_MIC_INPUT, type CameraSize, type CameraSpot, type GameFit, type ShowView } from "../../../shared/deck.ts";
import type { ObsState, ShowState } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon, type IconName } from "../icons.ts";
import { isShown, pressable, tile, type Def, type WidgetContext } from "./context.ts";
import { lastStreamKey } from "./recap.ts";

const VIEWS: Record<ShowView, { label: string; icon: IconName; says: string }> = {
  game: { label: "Game + cam", icon: "gameCam", says: "Show the game with your camera over it" },
  clean: { label: "Game only", icon: "crosshair", says: "Show the game without your camera" },
  camera: { label: "Camera", icon: "camera", says: "Show your camera full screen" },
  starting: { label: "Starting", icon: "timer", says: "Show the countdown, with camera and mic off" },
  brb: { label: "BRB", icon: "coffee", says: "Take a break: camera and mic go off and the slideshow runs" },
  ending: { label: "Ending", icon: "flag", says: "Show the goodbye screen, with camera and mic off" },
};

/** Keeps asking the PC for preview pictures while this tile is being looked at. */
function keepWatching(root: HTMLElement, ctx: WidgetContext): void {
  const ask = () => {
    if (isShown(root) && ctx.store.get("obs")?.connected) ctx.quiet("show.watch");
  };
  // The moment the tile slides into view, so the picture is there when the page settles.
  new IntersectionObserver(([seen]) => {
    if (seen?.isIntersecting && ctx.store.get("obs")?.connected) ctx.quiet("show.watch");
  }).observe(root);
  ctx.every(2500, ask);
  // Nor to go dark again when the recap over it was just put away.
  ctx.sub("recap", () => requestAnimationFrame(ask));
}

function textButton(className: string, name: IconName | null, label: string): HTMLButtonElement {
  const b = el("button", className, name ? icon(name) : null, el("span", "lbl", label));
  b.type = "button";
  return b;
}

// ---------------------------------------------------------------- preview

export function showPreviewWidget(def: Def<"show-preview">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "preview");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "What viewers see");
  const img = el("img", "pv-img");
  img.alt = "What viewers see right now";
  const words = el("p", "pv-words");
  const setup = textButton("pill-btn go", "auto", "Set up my scenes");
  pressable(setup, { onPress: () => ctx.run("show.setup") });
  const card = el("div", "pv-card", words, setup);
  const caption = el("span", "pv-caption");
  root.append(img, caption, card, lastStreamKey(ctx) ?? "");

  let dismissed = "";
  card.addEventListener("click", (e) => {
    // Tapping the "done" note puts it away; the button has its own job.
    if (setup.contains(e.target as Node)) return;
    dismissed = words.textContent ?? "";
    update();
  });

  const update = () => {
    const o = ctx.store.get("obs");
    const s = ctx.store.get("show");
    const picture = ctx.store.get("preview")?.image;
    const missing = s?.missing.length ?? 0;
    let text = "";
    if (!o?.connected) text = o?.error ?? "Waiting for OBS…";
    else if (s?.busy) text = "Building your scenes in OBS…";
    else if (s?.note && s.note.text !== dismissed) text = s.note.text;
    else if (missing) text = "Your OBS scenes are empty, so viewers would see a black screen. DeskDeck can build them for you.";
    setup.hidden = !o?.connected || s?.busy === true || !(missing || s?.note?.ok === false);
    card.hidden = text === "";
    setText(words, text);
    if (picture) img.src = picture;
    img.hidden = !picture;
    setText(caption, s?.view ? VIEWS[s.view].label : (o?.scene ?? ""));
    caption.hidden = !o?.connected || !card.hidden;
  };
  ctx.sub("obs", update);
  ctx.sub("show", update);
  ctx.sub("preview", update);
  keepWatching(root, ctx);
  return root;
}

// ---------------------------------------------------------------- keys

interface Key {
  node: HTMLButtonElement;
  update(s: ShowState | null | undefined, o: ObsState | null | undefined): void;
}

function viewKey(view: ShowView, ctx: WidgetContext): Key {
  const v = VIEWS[view];
  const label = el("span", "lbl", v.label);
  const svg = icon(v.icon);
  const node = el("button", `key key-${view}`, svg, label);
  node.type = "button";
  pressable(node, {
    onPress: () => (view === "brb" && ctx.store.get("show")?.view === "brb" ? ctx.run("show.back") : ctx.run("show.view", { view })),
  });
  return {
    node,
    update: (s, o) => {
      const on = s?.view === view;
      const back = on && view === "brb";
      node.disabled = !o?.connected || s?.missing.includes(view) === true;
      node.classList.toggle("on", on);
      node.classList.toggle("on-air", on && o?.streaming === true);
      node.setAttribute("aria-pressed", String(on));
      node.setAttribute("aria-label", back ? "I'm back: return to the stream and turn the mic on" : `${v.label}. ${v.says}`);
      setText(label, back ? "I'm back" : v.label);
      setIcon(svg, back ? "replay" : v.icon);
    },
  };
}

export function showKeysWidget(def: Def<"show-keys">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "show-keys bare");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "What viewers see");

  const why = el("span", "auto-why");
  const name = el("span", "auto-name", "Auto");
  const auto = el("button", "auto", icon("auto"), el("span", "auto-words", name, why));
  auto.type = "button";
  pressable(auto, { onPress: () => ctx.run("show.auto") });

  const keys = (["game", "clean", "camera", "starting", "brb", "ending"] as const).map((v) => viewKey(v, ctx));
  root.append(auto, el("div", "key-grid", ...keys.map((k) => k.node)));

  const update = () => {
    const s = ctx.store.get("show");
    const o = ctx.store.get("obs");
    const on = s?.auto === true;
    auto.disabled = !o?.connected || (s?.missing.length ?? 0) > 0;
    auto.classList.toggle("on", on);
    auto.setAttribute("aria-pressed", String(on));
    const away = s?.view === "starting" || s?.view === "brb" || s?.view === "ending";
    setText(name, on ? "Auto" : "Auto is off");
    setText(why, !on ? "Tap and your CS2 match decides" : away ? "Waits until you go back to the game" : (s?.reason ?? ""));
    for (const k of keys) k.update(s, o);
  };
  ctx.sub("show", update);
  ctx.sub("obs", update);
  return root;
}

export function showQuickWidget(def: Def<"show-quick">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "show-quick bare");
  const brb = viewKey("brb", ctx);
  const micSvg = icon("mic");
  const micText = el("span", "lbl", "Mic");
  const mic = el("button", "key key-mic", micSvg, micText);
  mic.type = "button";
  pressable(mic, { onPress: () => ctx.run("obs.toggleMute", { input: DEFAULT_MIC_INPUT }) });
  root.append(brb.node, mic);
  const update = () => {
    const o = ctx.store.get("obs");
    brb.update(ctx.store.get("show"), o);
    const input = o?.connected ? o.inputs.find((i) => i.name === DEFAULT_MIC_INPUT) : undefined;
    mic.disabled = !input;
    mic.classList.toggle("muted", input?.muted === true);
    setIcon(micSvg, input?.muted ? "micOff" : "mic");
    setText(micText, input?.muted ? "Mic is off" : "Mic is on");
    mic.setAttribute("aria-pressed", String(input?.muted === true));
  };
  ctx.sub("obs", update);
  ctx.sub("show", update);
  return root;
}

// ---------------------------------------------------------------- camera

const SPOT_NAME: Record<CameraSpot, string> = { left: "left, under the radar", leftLow: "left, above your health", right: "right, under the kill feed", rightLow: "right, above your weapons" };

/** A row of choices where one is on. */
function choices<T extends string>(label: string, options: [T, string][], pick: (v: T) => Promise<unknown>) {
  const buttons = options.map(([value, text]) => {
    const b = el("button", "seg", text);
    b.type = "button";
    b.setAttribute("role", "radio");
    pressable(b, { onPress: () => pick(value) });
    return { value, b };
  });
  const group = el("div", "segs", ...buttons.map((x) => x.b));
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);
  return {
    node: el("div", "field", el("span", "field-name", label), group),
    show(value: T | null | undefined, enabled: boolean) {
      for (const { value: v, b } of buttons) {
        b.classList.toggle("on", v === value);
        b.setAttribute("aria-checked", String(v === value));
        b.disabled = !enabled;
      }
    },
  };
}

export function showCameraWidget(def: Def<"show-camera">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "show-camera bare");
  const img = el("img", "pv-img");
  img.alt = "";
  // A sketch of CS2's own screen furniture, so it is clear why the camera only fits in four places.
  const hud = el("div", "hud", el("i", "hud-radar"), el("i", "hud-feed"), el("i", "hud-health"), el("i", "hud-ammo"));
  hud.setAttribute("aria-hidden", "true");
  const spots = CAMERA_SPOTS.map((spot) => {
    const b = el("button", "spot", icon("camera"));
    b.type = "button";
    b.setAttribute("aria-label", `Put the camera on the ${SPOT_NAME[spot]}`);
    pressable(b, { onPress: () => ctx.run("show.camera", { spot }) });
    return { spot, b };
  });
  const stage = el("div", "stage", img, hud, ...spots.map((s) => s.b));

  const on = choices<"on" | "off">("Camera", [["on", "On"], ["off", "Off"]], (v) => ctx.run("show.camera", { on: v === "on" }));
  const size = choices<CameraSize>("Size", [["s", "Small"], ["m", "Medium"], ["l", "Large"]], (v) => ctx.run("show.camera", { size: v }));
  const fit = choices<GameFit>("If CS2 runs in 4:3", [["fit", "Keep its shape"], ["stretch", "Stretch"]], (v) => ctx.run("show.fit", { fit: v }));
  const note = el("p", "cam-note");
  const pictures = textButton("text-btn", "image", "Add BRB pictures");
  pressable(pictures, {
    onPress: async () => {
      if (await ctx.run("show.pictures")) ctx.toast("The folder is open on your PC. Put pictures in it and BRB shows them");
    },
  });
  const again = textButton("text-btn", "auto", "Set up scenes again");
  pressable(again, { onPress: () => ctx.run("show.setup") });
  root.append(el("div", "cam-stage", stage), el("div", "cam-side", on.node, size.node, fit.node, note, el("div", "cam-more", pictures, again)));

  const update = () => {
    const o = ctx.store.get("obs");
    const s = ctx.store.get("show");
    const cam = s?.camera ?? null;
    const picture = ctx.store.get("preview")?.image;
    const showGame = s?.view === "game" && picture !== undefined;
    if (showGame) img.src = picture;
    img.hidden = !showGame;
    hud.hidden = showGame;
    const canvas = { width: 1600, height: 900 };
    for (const { spot, b } of spots) {
      const r = cameraRect(spot, cam?.size ?? "m", canvas);
      Object.assign(b.style, {
        left: `${(r.x / canvas.width) * 100}%`,
        top: `${(r.y / canvas.height) * 100}%`,
        width: `${(r.w / canvas.width) * 100}%`,
        height: `${(r.h / canvas.height) * 100}%`,
      });
      const here = cam?.on === true && cam.spot === spot;
      b.classList.toggle("on", here);
      b.setAttribute("aria-pressed", String(here));
      b.disabled = !cam?.on;
    }
    on.show(cam ? (cam.on ? "on" : "off") : null, cam !== null);
    size.show(cam?.size, cam?.on === true);
    fit.show(s?.fit, s?.fit !== null && s?.fit !== undefined);
    // Out of use rather than gone, so the rest keeps its place when OBS opens or closes.
    again.disabled = !o?.connected;
    setText(
      note,
      !o?.connected
        ? (o?.error ?? "Waiting for OBS…")
        : !cam
          ? "Your Live scene has no camera yet. Set up your scenes to add one."
          : !cam.on
            ? "The camera is off everywhere, so Auto keeps the game on screen."
            : cam.spot
              ? "Tap another spot to move the camera. Viewers see it at once."
              : "You placed the camera by hand in OBS. Tap a spot to move it there.",
    );
  };
  ctx.sub("obs", update);
  ctx.sub("show", update);
  ctx.sub("preview", update);
  keepWatching(root, ctx);
  return root;
}
