// One tall strip for the PC's sound, for each program that makes some, and for the mic: drag anywhere on it to set, tap to mute.
// On an upright phone the strips lie down and you drag sideways. Everything and the mic never move; the programs are between them.

import { el, setText, vibrate } from "../dom.ts";
import { icon, setIcon, type IconName } from "../icons.ts";
import { appKind, dragLevel, gesture, settled, stripSizes, TAP_MAX_MS, type AppKind, type Asked, type Sound } from "../mixer.ts";
import { isShown, tile, type Def, type WidgetContext } from "./context.ts";

const SEND_EVERY_MS = 120;
/** The PC reports its own volume once a second, so it gets a little longer than that to agree. */
const PC_HAS_MS = 2500;
const WATCH_EVERY_MS = 2500;
const FADE_MS = 200;
const GAP = 10;
/** Narrower than this and a strip can't hold its number and name, whether it stands or lies. */
const MIN_ACROSS = 84;

const APP_ICONS: Record<AppKind, IconName> = { shooter: "crosshair", game: "game", talk: "people", music: "music", web: "video", stream: "broadcast", app: "window" };
const STEPS: Record<string, number> = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5, PageUp: 10, PageDown: -10, Home: -100, End: 100 };

interface StripOptions {
  name: string;
  icon: IconName;
  /** Its icon while muted, when it has one of its own. */
  mutedIcon?: IconName;
  className?: string;
  /** Turning it up unmutes it. Not the mic: only a tap may open that. */
  unmutes: boolean;
  setLevel: (level: number) => Promise<boolean>;
  toggleMute: () => Promise<boolean>;
  /** A finger landed on it, or left. */
  onFinger: (down: boolean) => void;
}

interface Strip {
  node: HTMLElement;
  /** What the PC says. */
  receive(sound: Sound): void;
}

function makeStrip(o: StripOptions): Strip {
  const svg = icon(o.icon);
  const value = el("span", "strip-value");
  const node = el(
    "div",
    `strip ${o.className ?? ""}`.trim(),
    el("span", "strip-fill"),
    el("span", "strip-line", el("i")),
    el("div", "strip-words", svg, value, el("span", "strip-name", o.name)),
  );
  node.tabIndex = 0;
  node.setAttribute("role", "slider");
  node.setAttribute("aria-label", o.name);
  node.setAttribute("aria-valuemin", "0");
  node.setAttribute("aria-valuemax", "100");
  node.setAttribute("aria-description", "Enter mutes or unmutes");

  let pc: Sound = { level: null, muted: false };
  let asked: Asked | null = null;
  const shown = (): Sound => ({ level: asked?.level ?? pc.level, muted: asked?.muted ?? pc.muted });

  let touch: { id: number; x: number; y: number; at: number; along: number; length: number; mode: "none" | "drag" } | null = null;
  /** Where the finger is, with fractions. */
  let fine = 0;
  let touchedAt = -Infinity;

  const draw = () => {
    const { level, muted } = shown();
    const dragging = touch?.mode === "drag";
    const quiet = muted && !dragging;
    node.classList.toggle("muted", quiet);
    node.classList.toggle("dragging", dragging);
    node.style.setProperty("--level", String(dragging ? fine : (level ?? 0)));
    setIcon(svg, quiet ? (o.mutedIcon ?? o.icon) : o.icon);
    setText(value, quiet ? "Muted" : level === null ? "On" : String(level));
    node.setAttribute("aria-valuenow", String(level ?? 0));
    node.setAttribute("aria-valuetext", quiet ? "Muted" : level === null ? "On" : `${level} percent`);
  };

  const recheck = () => {
    if (!asked || touch || !settled(pc, asked, Date.now())) return;
    asked = null;
    draw();
  };
  const ask = (change: Partial<Sound>) => {
    asked = { ...asked, ...change, until: Date.now() + PC_HAS_MS };
    window.setTimeout(recheck, PC_HAS_MS + 20);
    draw();
  };
  const takeBack = () => {
    asked = null;
    draw();
  };

  // ---- setting the level ----
  let sent: number | null = null;
  let timer: number | undefined;
  /** The PC said no, and has told you why: this drag has nothing more to send. */
  let refused = false;
  const send = async () => {
    const level = asked?.level;
    if (refused || level === undefined || level === null || level === sent) return;
    sent = level;
    if (await o.setLevel(level)) return;
    refused = true;
    if (!touch) takeBack();
  };
  const sendPaced = () => {
    if (timer !== undefined) return;
    void send();
    timer = window.setTimeout(() => {
      timer = undefined;
      void send();
    }, SEND_EVERY_MS);
  };
  const moveTo = (level: number) => {
    const rounded = Math.round(level);
    ask(o.unmutes && rounded > 0 ? { level: rounded, muted: false } : { level: rounded });
    sendPaced();
  };

  const toggle = async () => {
    vibrate(8);
    ask({ muted: !shown().muted });
    if (!(await o.toggleMute())) takeBack();
  };

  // ---- the finger ----
  const lying = () => node.clientWidth > node.clientHeight;
  const letGo = () => {
    if (!touch) return;
    const dragged = touch.mode === "drag";
    touch = null;
    touchedAt = Date.now();
    node.classList.remove("down");
    if (dragged) {
      if (refused) takeBack();
      else {
        ask({});
        void send();
      }
    }
    draw();
    o.onFinger(false);
  };
  node.addEventListener("pointerdown", (e) => {
    if (touch || e.button !== 0) return;
    node.setPointerCapture(e.pointerId);
    touch = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, along: 0, length: lying() ? node.clientWidth : node.clientHeight, mode: "none" };
    refused = false;
    sent = null;
    node.classList.add("down");
    o.onFinger(true);
  });
  node.addEventListener("pointermove", (e) => {
    if (touch?.id !== e.pointerId) return;
    const right = e.clientX - touch.x;
    const up = touch.y - e.clientY;
    const [along, across] = lying() ? [right, up] : [up, right];
    if (touch.mode === "none") {
      const kind = gesture(along, across);
      if (kind === "none") return;
      const { level } = shown();
      // Sideways is for the page or the list, and the browser takes it from here.
      if (kind === "swipe" || level === null) return letGo();
      touch.mode = "drag";
      fine = level;
    } else {
      // From where the finger is, not where it landed: turning back at either end answers at once.
      fine = dragLevel(fine, along - touch.along, touch.length);
      moveTo(fine);
    }
    touch.along = along;
  });
  node.addEventListener("pointerup", (e) => {
    if (touch?.id !== e.pointerId) return;
    const tapped = touch.mode === "none" && e.timeStamp - touch.at <= TAP_MAX_MS;
    letGo();
    if (tapped) void toggle();
  });
  // Only the finger that has it: a second one on the same strip comes and goes without a say.
  const lost = (e: PointerEvent) => touch?.id === e.pointerId && letGo();
  node.addEventListener("pointercancel", lost);
  node.addEventListener("lostpointercapture", lost);
  node.addEventListener("contextmenu", (e) => e.preventDefault());

  // ---- keyboard and screen reader ----
  node.addEventListener("keydown", (e) => {
    const step = STEPS[e.key];
    if (step !== undefined) {
      e.preventDefault();
      const { level } = shown();
      if (level === null) return;
      refused = false;
      moveTo(Math.min(100, Math.max(0, level + step)));
    } else if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      void toggle();
    }
  });
  // A screen reader's tap comes as a click alone; a finger's was dealt with as it lifted.
  node.addEventListener("click", () => {
    if (Date.now() - touchedAt > 700) void toggle();
  });

  draw();
  return {
    node,
    receive(sound) {
      pc = sound;
      if (asked && !touch && settled(pc, asked, Date.now())) asked = null;
      if (!asked) sent = null;
      draw();
    },
  };
}

export function appMixerWidget(def: Def<"app-mixer">, ctx: WidgetContext): HTMLElement {
  // `waiting` holds the first look back for a moment, so the strips don't come in two by two.
  const root = tile(def, "app-mixer bare waiting");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", def.title ?? "Sound");

  let fingers = 0;
  const onFinger = (down: boolean) => {
    fingers += down ? 1 : -1;
    if (fingers === 0) update();
  };

  const everything = makeStrip({
    name: "Everything",
    icon: "volume",
    mutedIcon: "volumeOff",
    unmutes: true,
    setLevel: (level) => ctx.run("volume.set", { level }),
    toggleMute: () => ctx.run("volume.toggleMute"),
    onFinger,
  });
  const mic = makeStrip({
    name: "Mic",
    icon: "mic",
    mutedIcon: "micOff",
    className: "strip-mic",
    unmutes: false,
    setLevel: (level) => ctx.run("mic.set", { level }),
    toggleMute: () => ctx.run("mic.toggle"),
    onFinger,
  });
  const note = el("p", "mixer-note");
  const list = el("div", "mixer-apps", note);
  root.append(everything.node, list, mic.node);

  const apps = new Map<string, Strip & { goneAt: number | null }>();

  const layout = () => {
    const lying = root.clientHeight > root.clientWidth;
    const fixed = Number(!everything.node.hidden) + Number(!mic.node.hidden);
    const sizes = stripSizes(lying ? root.clientHeight : root.clientWidth, apps.size, fixed, GAP, MIN_ACROSS);
    root.classList.toggle("lying", lying);
    root.classList.toggle("scrolls", sizes.scrolls);
    root.style.setProperty("--strip", `${sizes.fixed}px`);
    root.style.setProperty("--app", `${sizes.app}px`);
  };

  const update = () => {
    const audio = ctx.store.get("audio");
    const mixer = ctx.store.get("mixer");
    if (mixer) root.classList.remove("waiting");
    const now = mixer?.apps ?? [];
    if (audio) {
      everything.receive({ level: audio.volume, muted: audio.muted === true });
      mic.receive({ level: audio.micVolume, muted: audio.micMuted === true });
    }
    for (const app of now) apps.get(app.id)?.receive({ level: app.volume, muted: app.muted });
    // Nothing comes, goes or moves while a finger is on a strip. This runs again once it lifts.
    if (fingers > 0) return;

    everything.node.hidden = audio?.volume == null;
    mic.node.hidden = audio?.micMuted == null;
    let leaving = false;
    for (const [id, strip] of apps) {
      const here = now.some((a) => a.id === id);
      strip.node.classList.toggle("gone", !here);
      if (here) strip.goneAt = null;
      else if (strip.goneAt === null) {
        strip.goneAt = Date.now();
        window.setTimeout(update, FADE_MS + 20);
      } else if (Date.now() - strip.goneAt >= FADE_MS) {
        strip.node.remove();
        apps.delete(id);
      }
      leaving ||= apps.has(id) && !here;
    }
    // New ones go where the PC lists them, which is at the end. The others stay put. They wait until the ones that went
    // away are out, so the strips change their width once and not twice.
    for (const [i, app] of (leaving ? [] : now).entries()) {
      if (apps.has(app.id)) continue;
      const strip = makeStrip({
        name: app.name,
        icon: APP_ICONS[appKind(app.id)],
        // "OBS Studio" doesn't fit on one line once the strips get narrow.
        className: app.name.length > 9 ? "long" : "",
        unmutes: true,
        setLevel: (level) => ctx.run("mixer.set", { app: app.id, level }),
        toggleMute: () => ctx.run("mixer.toggleMute", { app: app.id }),
        onFinger,
      });
      strip.receive({ level: app.volume, muted: app.muted });
      apps.set(app.id, { ...strip, goneAt: null });
      (i === 0 ? note : apps.get(now[i - 1]!.id)!.node).after(strip.node);
    }

    const unread = !audio && !mixer;
    note.classList.toggle("late", unread);
    note.hidden = apps.size > 0;
    setText(
      note,
      unread
        ? "DeskDeck can't read this PC's sound. Try restarting DeskDeck."
        : audio && audio.volume === null
          ? "This PC has no speakers or headphones connected"
          : mixer
            ? "Apps show up here when they make sound"
            : "",
    );
    layout();
  };

  ctx.sub("audio", update);
  ctx.sub("mixer", update);
  new ResizeObserver(layout).observe(root);

  // The PC reads its mixer only while this page is being looked at.
  const watch = () => ctx.quiet("mixer.watch");
  new IntersectionObserver(([seen]) => seen?.isIntersecting && watch()).observe(root);
  ctx.every(WATCH_EVERY_MS, () => isShown(root) && watch());
  return root;
}
