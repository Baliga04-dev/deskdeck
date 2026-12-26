// The screen while nobody touches the phone. It nudges the picture against burn-in, dims if you want that, and after a
// while rests: only a dim clock on real black, until you touch it or something needs you.

import type { PanelSettings } from "../../shared/deck.ts";
import type { MediaState, Topic } from "../../shared/protocol.ts";
import { callers } from "./agents.ts";
import { el, setText } from "./dom.ts";
import type { Store } from "./store.ts";
import { timeParts } from "./widgets/stats.ts";

const MINUTE = 60_000;

// ---------------------------------------------------------------- may it rest, must it wake

/** The topics needsYou reads. */
const TELLING: readonly Topic[] = ["obs", "show", "focus", "missed", "agents", "power"];

/** Something is going on that you should see: the screen stays on for it, and a resting one wakes. */
export function needsYou(store: Pick<Store, "get">): boolean {
  const obs = store.get("obs");
  const focus = store.get("focus");
  return (
    (obs?.connected === true && (obs.streaming || obs.recording)) ||
    store.get("show")?.cs2.status === "match" ||
    // A paused timer has no hurry.
    (!!focus && (focus.endsAt !== null || focus.over)) ||
    !!store.get("missed")?.messages.length ||
    callers(store.get("agents")).length > 0 ||
    !!store.get("power")?.pending
  );
}

/** Whether rest may begin. While the PC can't be reached, what it said last is old news: a phone must not stay lit all night for it. */
export function mayRest(store: Pick<Store, "get">, online: boolean): boolean {
  return !online || !needsYou(store);
}

// ---------------------------------------------------------------- what it shows

/** "Wednesday 23 December", in that order whatever the phone's language makes of it. */
export function dateWords(now: Date, locale?: string): string {
  const parts = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).formatToParts(now);
  return (["weekday", "day", "month"] as const).map((type) => parts.find((p) => p.type === type)?.value).join(" ");
}

/** What is playing, or null when nothing is. */
export function songWords(media: MediaState | null | undefined): { title: string; by: string } | null {
  if (media?.status !== "playing" || !media.title) return null;
  return { title: media.title, by: media.artist && `by ${media.artist}` };
}

/** Back and forth between -reach and reach at a steady pace, so that no spot is favoured. */
function sway(at: number, period: number, reach: number): number {
  const phase = (at % period) / period;
  return Math.round((Math.abs(phase * 4 - 2) - 1) * reach);
}

/**
 * Where the clock stands in this minute, in px from the middle: up to 3 px a minute each way. Within the hour the big
 * digits move by more than their own strokes, and it takes 18 hours to come by the same places again.
 */
export function wander(now: number): { x: number; y: number } {
  const minute = Math.floor(now / MINUTE);
  return { x: sway(minute, 40, 28), y: sway(minute, 27, 16) };
}

// ---------------------------------------------------------------- the page's own timers

interface Beat {
  ms: number;
  fn: () => void;
  id?: number;
}

/** Timers that stand still together while nobody can see what they draw. */
export class Beats {
  #beats = new Set<Beat>();
  #still = false;

  /** Calls `fn` every `ms`. Returns a function that ends it. */
  every(ms: number, fn: () => void): () => void {
    const beat: Beat = { ms, fn };
    this.#beats.add(beat);
    if (!this.#still) this.#start(beat);
    return () => {
      clearInterval(beat.id);
      this.#beats.delete(beat);
    };
  }

  stop(): void {
    this.#still = true;
    for (const beat of this.#beats) clearInterval(beat.id);
  }

  /** Each runs at once, so nothing old is seen. */
  go(): void {
    if (!this.#still) return;
    this.#still = false;
    for (const beat of this.#beats) {
      this.#start(beat);
      beat.fn();
    }
  }

  #start(beat: Beat): void {
    beat.id = window.setInterval(beat.fn, beat.ms);
  }
}

// ---------------------------------------------------------------- the screen

const FADE_IN_MS = 400;
const FADE_OUT_MS = 150;
/** Someone about to touch the dim clock as it wakes by itself hasn't seen the keys that are under the finger now. */
const UNSEEN_MS = 500;

/** Android's back gesture closes whatever has one of these open. Not in every browser. */
declare const CloseWatcher: undefined | (new () => EventTarget & { destroy(): void });

export class Rest {
  #store: Store;
  #beats = new Beats();
  #panel: PanelSettings | undefined;
  #online = false;
  #resting = false;
  #dimTimer: number | undefined;
  #restTimer: number | undefined;
  #shiftTimer: number | undefined;
  #minuteTimer: number | undefined;
  /** The touch that woke the screen, until the next one: it is for nothing else. */
  #waking: "down" | "up" | undefined;
  #wokeItself = 0;
  #back: { destroy(): void } | undefined;
  #fade: Animation | undefined;
  #calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  #dimEl = document.getElementById("dim")!;
  #shiftEl = document.getElementById("shift")!;
  #zero = el("span", "rest-zero", "0");
  #hour = el("span");
  #colon = el("span", "rest-colon");
  #minute = el("span");
  #date = el("div", "rest-date");
  #title = el("span");
  #by = el("span");
  #song = el("div", "rest-song", this.#title, this.#by);
  #clock = el("div", "rest-clock", el("div", "rest-time", el("span", "", this.#zero, this.#hour), this.#colon, this.#minute), this.#date, this.#song);
  #root = el("div", "", this.#clock);

  constructor(store: Store) {
    this.#store = store;
    this.#root.id = "rest";
    this.#root.hidden = true;
    document.getElementById("app")!.append(this.#root);
    for (const topic of TELLING) store.subscribe(topic, () => this.#look());
    store.subscribe("media", () => this.#showSong());

    document.addEventListener("pointerdown", (e) => this.#touch(e), { capture: true });
    document.addEventListener("pointerup", (e) => e.isPrimary && this.#lift(), { capture: true });
    document.addEventListener("pointercancel", (e) => e.isPrimary && this.#lift(), { capture: true });
    document.addEventListener("click", (e) => this.#waking && this.#endWaking(e), { capture: true });
    document.addEventListener(
      "keydown",
      (e) => {
        this.#waking = undefined;
        if (this.#touched()) swallow(e);
      },
      { capture: true },
    );
    // In full screen the back gesture leaves that first.
    document.addEventListener("fullscreenchange", () => this.wake());
    // Whoever turns the phone's screen on wants to see the deck.
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && this.#touched());
  }

  /** The panel's settings came in, or changed. */
  setup(panel: PanelSettings): void {
    this.#panel = panel;
    this.#shiftEl.style.transform = "";
    this.wake();
    this.#startShift();
    this.#startOver();
  }

  connected(online: boolean): void {
    this.#online = online;
    this.#look();
    this.#showSong();
  }

  /** Like setInterval, for what is drawn on the pages: it stands still while the screen rests. Returns a function that ends it. */
  every(ms: number, fn: () => void): () => void {
    return this.#beats.every(ms, fn);
  }

  /** Shows the page again. False when it was showing already. */
  wake(): boolean {
    if (!this.#resting) return false;
    this.#resting = false;
    clearTimeout(this.#minuteTimer);
    this.#back?.destroy();
    this.#back = undefined;
    document.body.classList.remove("resting");
    this.#shiftEl.removeAttribute("inert");
    this.#beats.go();
    this.#startShift();
    this.#fadeTo(0, FADE_OUT_MS, () => (this.#root.hidden = true));
    this.#startOver();
    return true;
  }

  #rest(): void {
    // A dialog is waiting for an answer: ask again later.
    const dialog = document.querySelector('dialog[open], [aria-modal="true"]');
    if (dialog?.getClientRects().length) return this.#startOver();
    this.#resting = true;
    clearTimeout(this.#dimTimer);
    clearInterval(this.#shiftTimer);
    if (typeof CloseWatcher !== "undefined") {
      const back = new CloseWatcher();
      back.addEventListener("close", () => this.wake());
      this.#back = back;
    }
    this.#root.hidden = false;
    this.#showSong();
    this.#tick();
    this.#beats.stop();
    this.#fadeTo(1, FADE_IN_MS, () => {
      // Out of sight, so that what keeps arriving for the page costs next to nothing. It keeps its size and its place.
      document.body.classList.add("resting");
      this.#shiftEl.setAttribute("inert", "");
    });
  }

  /** Something it depends on changed: wakes, holds rest off, or lets the quiet minutes begin. */
  #look(): void {
    if (this.#resting) {
      if (!needsYou(this.#store)) return;
      this.#wokeItself = Date.now();
      this.wake();
    } else if (!mayRest(this.#store, this.#online)) {
      clearTimeout(this.#restTimer);
      this.#restTimer = undefined;
    } else if (this.#restTimer === undefined) {
      this.#startRest();
    }
  }

  #startRest(): void {
    clearTimeout(this.#restTimer);
    this.#restTimer = undefined;
    const minutes = this.#panel?.restAfterMinutes ?? 0;
    if (!minutes || !mayRest(this.#store, this.#online)) return;
    this.#restTimer = window.setTimeout(() => {
      this.#restTimer = undefined;
      this.#rest();
    }, minutes * MINUTE);
  }

  /** Nothing has been touched from now on. */
  #startOver(): void {
    clearTimeout(this.#dimTimer);
    this.#dimEl.hidden = true;
    const dim = this.#panel?.dimAfterMinutes ?? 0;
    if (dim > 0) this.#dimTimer = window.setTimeout(() => (this.#dimEl.hidden = false), dim * MINUTE);
    this.#startRest();
  }

  /** Moves everything by a pixel or two every few minutes. */
  #startShift(): void {
    clearInterval(this.#shiftTimer);
    if (!this.#panel?.pixelShift) return;
    const px = () => Math.round(Math.random() * 4 - 2);
    this.#shiftTimer = window.setInterval(() => (this.#shiftEl.style.transform = `translate(${px()}px, ${px()}px)`), 3 * MINUTE);
  }

  // ---- what woke it does nothing else, so nothing gets pressed by accident

  /** Somebody is there. True when the screen was dark. */
  #touched(): boolean {
    const dark = this.#resting || !this.#dimEl.hidden || Date.now() - this.#wokeItself < UNSEEN_MS;
    if (!this.wake()) this.#startOver();
    return dark;
  }

  #touch(e: PointerEvent): void {
    // More fingers of the same hand are part of the same touch.
    const sameHand = this.#waking === "down" && !e.isPrimary;
    if (!this.#touched() && !sameHand) {
      this.#waking = undefined;
      return;
    }
    this.#waking = "down";
    swallow(e);
  }

  #lift(): void {
    if (this.#waking) this.#waking = "up";
  }

  /** However long it was held, its click comes last. */
  #endWaking(click: Event): void {
    this.#waking = undefined;
    swallow(click);
  }

  // ---- drawing

  /** Once a minute, on the minute. */
  #tick(): void {
    const now = new Date();
    const t = timeParts(now, this.#panel?.clock24h ?? false);
    this.#zero.hidden = t.hour.length > 1;
    setText(this.#hour, t.hour);
    setText(this.#colon, t.colon);
    setText(this.#minute, t.minute);
    setText(this.#date, dateWords(now));
    const { x, y } = wander(now.getTime());
    this.#clock.style.transform = `translate(${x}px, ${y}px)`;
    this.#minuteTimer = window.setTimeout(() => this.#tick(), MINUTE - (now.getTime() % MINUTE));
  }

  #showSong(): void {
    if (!this.#resting) return;
    // What a PC was playing when it went away says nothing about now.
    const song = this.#online ? songWords(this.#store.get("media")) : null;
    this.#song.hidden = !song;
    setText(this.#title, song?.title ?? "");
    setText(this.#by, song?.by ?? "");
  }

  /** From wherever the last one got to, as a touch can come halfway. */
  #fadeTo(opacity: number, ms: number, then: () => void): void {
    const from = getComputedStyle(this.#root).opacity;
    this.#fade?.cancel();
    this.#root.style.opacity = String(opacity);
    this.#root.classList.toggle("leaving", opacity === 0);
    if (this.#calm.matches) return then();
    this.#fade = this.#root.animate([{ opacity: from }, { opacity }], { duration: ms, easing: "ease-out" });
    this.#fade.onfinish = then;
  }
}

function swallow(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}
