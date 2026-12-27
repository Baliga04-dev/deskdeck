// What every widget gets: state subscriptions and timers that clean themselves up on re-render,
// a way to run actions, and the tap / press-and-hold helper.

import type { PanelSettings, WidgetDef, WidgetType } from "../../../shared/deck.ts";
import type { ActionArgs, StateMap, Topic } from "../../../shared/protocol.ts";
import { el, vibrate } from "../dom.ts";
import type { Store } from "../store.ts";

export type Def<T extends WidgetType> = Extract<WidgetDef, { type: T }>;

export interface WidgetContext {
  store: Store;
  settings: PanelSettings;
  /** Runs an action on the PC. Shows a toast and resolves false if it fails. */
  run(action: string, args?: ActionArgs): Promise<boolean>;
  /** Same, without a toast: for things nobody tapped, like asking for the next preview picture. */
  quiet(action: string, args?: ActionArgs): void;
  /** Answers what Claude Code asks. Shows a toast and resolves false if it didn't get there. */
  answer(ask: string, yes: boolean, picks?: number[][]): Promise<boolean>;
  toast(message: string): void;
  /** Saves a PNG in the PC's Pictures folder and returns the file's name. Fails with a sentence for the person. */
  savePicture(png: Blob): Promise<string>;
  /** Goes to another page. */
  open(page: string): void;
  /** The page that has this widget, if the deck has one. */
  pageWith(type: WidgetType): string | undefined;
  /** The PC's name. */
  host: string;
  sub<T extends Topic>(topic: T, fn: (data: StateMap[T] | undefined) => void): void;
  every(ms: number, fn: () => void): void;
}

export type WidgetFactory<T extends WidgetType> = (def: Def<T>, ctx: WidgetContext) => HTMLElement;

/** Owns everything one render created, so a layout change can tear it all down. */
export class Scope {
  #cleanups: (() => void)[] = [];

  add(cleanup: () => void): void {
    this.#cleanups.push(cleanup);
  }

  dispose(): void {
    for (const fn of this.#cleanups.splice(0)) fn();
  }
}

export function tile(def: WidgetDef, className: string, tag: "div" | "button" = "div"): HTMLElement {
  const node = el(tag, `tile ${className}`);
  if (tag === "button") (node as HTMLButtonElement).type = "button";
  if (def.color) node.style.setProperty("--accent", def.color);
  return node;
}

/** On the page being looked at, with the phone's screen on. */
export function isShown(node: HTMLElement): boolean {
  return document.visibilityState === "visible" && node.isConnected && !node.closest("[inert]");
}

export const HOLD_MS = 650;

/**
 * Wires a tap (or a press-and-hold when `hold` is true) to `onPress`. While `onPress` runs, the
 * element is marked busy and further taps are ignored, so a double tap cannot fire twice.
 * Returns a function that lets go of a hold, for when the key comes to mean something else under the finger.
 */
export function pressable(node: HTMLElement, opts: { hold?: boolean; onPress: () => Promise<unknown> | void }): () => void {
  let busy = false;
  const fire = async () => {
    if (busy || (node as HTMLButtonElement).disabled) return;
    busy = true;
    node.classList.add("busy");
    vibrate(opts.hold ? 30 : 8);
    try {
      await opts.onPress();
    } finally {
      busy = false;
      node.classList.remove("busy");
    }
  };

  if (!opts.hold) {
    node.addEventListener("click", () => void fire());
    return () => {};
  }

  // The browser must not turn a long press into a scroll, text selection or link menu.
  node.classList.add("hold-btn");
  let timer: number | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    node.classList.remove("holding");
  };
  const done = () => {
    cancel();
    // The full bar fades out, where letting go early pulls it back: two endings that look different.
    node.classList.add("held");
    window.setTimeout(() => node.classList.remove("held"), 340);
    void fire();
  };
  node.addEventListener("pointerdown", (e) => {
    // A second finger must not start a second countdown: lifting the first would only stop one of them.
    if (busy || (node as HTMLButtonElement).disabled || timer !== undefined) return;
    node.setPointerCapture(e.pointerId);
    node.classList.add("holding");
    vibrate(5);
    timer = window.setTimeout(done, HOLD_MS);
  });
  // The pointer is captured, so sliding off the key is the only sign of a change of mind.
  node.addEventListener("pointermove", (e) => {
    if (timer === undefined) return;
    const r = node.getBoundingClientRect();
    const slack = 16;
    if (e.clientX < r.left - slack || e.clientX > r.right + slack || e.clientY < r.top - slack || e.clientY > r.bottom + slack) cancel();
  });
  node.addEventListener("pointerup", cancel);
  node.addEventListener("pointercancel", cancel);
  node.addEventListener("lostpointercapture", cancel);
  node.addEventListener("contextmenu", (e) => e.preventDefault());

  // Keyboard: holding Enter or Space works like holding a finger on it.
  node.addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || e.repeat) return;
    e.preventDefault();
    if (busy || (node as HTMLButtonElement).disabled || timer !== undefined) return;
    node.classList.add("holding");
    timer = window.setTimeout(done, HOLD_MS);
  });
  node.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") cancel();
  });
  node.addEventListener("blur", cancel);
  return cancel;
}
