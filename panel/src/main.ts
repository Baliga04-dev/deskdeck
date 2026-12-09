// DeskDeck panel entry: pairing, rendering pages, swiping, AMOLED care, wake lock.

import type { PanelLayout, WidgetDef } from "../../shared/deck.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { Connection, type ConnStatus } from "./connection.ts";
import { el, setText } from "./dom.ts";
import { icon, isIconName } from "./icons.ts";
import { Store } from "./store.ts";
import { Scope, type WidgetContext } from "./widgets/context.ts";
import { createWidget } from "./widgets/index.ts";

const TOKEN_KEY = "deskdeck.token";
const PAGE_KEY = "deskdeck.page";

const $ = (id: string) => document.getElementById(id)!;
const pagesEl = $("pages");
const tabsEl = $("tabs");
const connEl = $("conn");
const hostEl = $("host");
const noticeEl = $("notice");
const toastEl = $("toast");
const dimEl = $("dim");
const shiftEl = $("shift");

const store = new Store();
let layout: PanelLayout | null = null;
let scope = new Scope();
let connection: Connection | null = null;

// ---------------------------------------------------------------- pairing token

function readToken(): string | null {
  const match = /[#&]k=([^&]+)/.exec(location.hash);
  if (match?.[1]) {
    const token = decodeURIComponent(match[1]);
    localStorage.setItem(TOKEN_KEY, token);
    history.replaceState(null, "", location.pathname); // keep the code out of the address bar
    return token;
  }
  return localStorage.getItem(TOKEN_KEY);
}

// ---------------------------------------------------------------- notices and toasts

function showNotice(title: string, ...lines: (string | Node)[]): void {
  noticeEl.replaceChildren(el("h1", "", title), ...lines.map((l) => (typeof l === "string" ? el("p", "", l) : l)));
  noticeEl.hidden = false;
}

function hideNotice(): void {
  noticeEl.hidden = true;
}

function pairHelp(): HTMLElement {
  return el(
    "p",
    "",
    "On your PC, open ",
    el("code", "", "http://127.0.0.1:8765/pair"),
    " and scan the QR code with this phone's camera.",
  );
}

let toastTimer: number | undefined;
function toast(message: string, kind: "error" | "info" = "error"): void {
  toastEl.textContent = message;
  toastEl.className = kind === "info" ? "info" : "";
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3200);
}

// ---------------------------------------------------------------- rendering

/** From the screen, not the viewport: the keyboard opening must not count as turning the phone. */
function isPortrait(): boolean {
  const type = screen.orientation?.type;
  if (type) return type.startsWith("portrait");
  return window.matchMedia("(orientation: portrait)").matches;
}

function isTyping(): boolean {
  const active = document.activeElement;
  return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
}

/** In portrait, a wide grid is turned sideways so tiles keep a sensible shape. */
function placement(w: WidgetDef, transpose: boolean): { col: string; row: string } {
  const x = transpose ? w.y : w.x;
  const y = transpose ? w.x : w.y;
  const width = transpose ? (w.h ?? 1) : (w.w ?? 1);
  const height = transpose ? (w.w ?? 1) : (w.h ?? 1);
  return { col: `${x} / span ${width}`, row: `${y} / span ${height}` };
}

function makeContext(): WidgetContext {
  return {
    store,
    settings: layout!.panel,
    run: async (action, args) => {
      try {
        if (!connection) throw new Error("Not connected to the PC");
        await connection.action(action, args);
        return true;
      } catch (err) {
        toast((err as Error).message);
        return false;
      }
    },
    sub: (topic, fn) => scope.add(store.subscribe(topic, fn)),
    every: (ms, fn) => {
      const id = window.setInterval(fn, ms);
      scope.add(() => clearInterval(id));
    },
  };
}

function render(): void {
  if (!layout) return;
  scope.dispose();
  scope = new Scope();
  const ctx = makeContext();
  const portrait = isPortrait();

  const pages = layout.pages.map((page, i) => {
    const transpose = portrait && page.columns > page.rows;
    const section = el("section", "page");
    section.dataset.page = page.id;
    section.id = `page-${i}`;
    section.setAttribute("role", "tabpanel");
    section.setAttribute("aria-label", page.title);
    if (page.accent) section.style.setProperty("--page-accent", page.accent);
    section.style.setProperty("--cols", String(transpose ? page.rows : page.columns));
    section.style.setProperty("--rows", String(transpose ? page.columns : page.rows));
    for (const def of page.widgets) {
      const node = createWidget(def, ctx);
      const { col, row } = placement(def, transpose);
      node.style.gridColumn = col;
      node.style.gridRow = row;
      section.append(node);
    }
    return section;
  });
  pagesEl.replaceChildren(...pages);

  tabsEl.replaceChildren(
    ...layout.pages.map((page, i) => {
      const tab = el("button", "tab", isIconName(page.icon) ? icon(page.icon) : null, el("span", "", page.title));
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", `page-${i}`);
      if (page.accent) tab.style.setProperty("--page-accent", page.accent);
      tab.addEventListener("click", () => goToPage(i, true));
      return tab;
    }),
  );
  tabsEl.hidden = layout.pages.length < 2;

  const saved = layout.pages.findIndex((p) => p.id === localStorage.getItem(PAGE_KEY));
  goToPage(Math.max(0, saved), false);
  setupAmoledCare();
}

/** The page the user chose (tab tap or finished swipe). Not read from scrollLeft, which is
 *  mid-animation during a smooth scroll and would send a resize back to the old page. */
let pageIndex = 0;

function currentPageIndex(): number {
  return Math.round(pagesEl.scrollLeft / Math.max(1, pagesEl.clientWidth));
}

function goToPage(index: number, smooth: boolean): void {
  pagesEl.scrollTo({ left: index * pagesEl.clientWidth, behavior: smooth ? "smooth" : "instant" });
  markTab(index);
}

function markTab(index: number): void {
  pageIndex = index;
  [...tabsEl.children].forEach((tab, i) => {
    tab.classList.toggle("active", i === index);
    tab.setAttribute("aria-selected", String(i === index));
    tab.setAttribute("tabindex", i === index ? "0" : "-1");
  });
  [...pagesEl.children].forEach((page, i) => page.toggleAttribute("inert", i !== index));
  const page = layout?.pages[index];
  if (page) localStorage.setItem(PAGE_KEY, page.id);
}

let scrollTimer: number | undefined;
pagesEl.addEventListener("scroll", () => {
  clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => markTab(currentPageIndex()), 120);
});

// Entering full screen, rotating the phone or the address bar hiding all resize the panel.
let lastPortrait = isPortrait();
window.addEventListener("resize", () => {
  // The keyboard opening resizes the page too; rebuilding then would close the keyboard.
  if (isTyping()) return;
  if (isPortrait() !== lastPortrait) {
    lastPortrait = isPortrait();
    render();
  }
  goToPage(pageIndex, false);
});

// Arrow keys move between tabs, as in any tab list.
tabsEl.addEventListener("keydown", (e) => {
  const count = layout?.pages.length ?? 0;
  if (!count || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  const next = (pageIndex + (e.key === "ArrowRight" ? 1 : count - 1)) % count;
  goToPage(next, true);
  (tabsEl.children[next] as HTMLElement | undefined)?.focus();
});
// Entering full screen (first tap) cancels a smooth scroll that is under way, sometimes without
// any resize event; put the chosen page back in view.
document.addEventListener("fullscreenchange", () => goToPage(pageIndex, false));

// ---------------------------------------------------------------- AMOLED care: pixel shift and dimming

let shiftTimer: number | undefined;
let dimTimer: number | undefined;

function setupAmoledCare(): void {
  clearInterval(shiftTimer);
  shiftEl.style.transform = "";
  if (layout?.panel.pixelShift) {
    shiftTimer = window.setInterval(() => {
      const dx = Math.round(Math.random() * 4 - 2);
      const dy = Math.round(Math.random() * 4 - 2);
      shiftEl.style.transform = `translate(${dx}px, ${dy}px)`;
    }, 3 * 60_000);
  }
  resetDim();
}

function resetDim(): void {
  clearTimeout(dimTimer);
  dimEl.hidden = true;
  const minutes = layout?.panel.dimAfterMinutes ?? 0;
  if (minutes > 0) dimTimer = window.setTimeout(() => (dimEl.hidden = false), minutes * 60_000);
}

// The first touch on a dimmed panel only wakes it, so nothing gets pressed by accident.
let wokeAt = 0;
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!dimEl.hidden) {
      wokeAt = Date.now();
      e.preventDefault();
      e.stopPropagation();
    }
    resetDim();
  },
  { capture: true },
);
document.addEventListener(
  "click",
  (e) => {
    if (Date.now() - wokeAt < 600) e.stopPropagation();
  },
  { capture: true },
);

// ---------------------------------------------------------------- full screen and keep awake

let wakeLock: WakeLockSentinel | null = null;

async function keepAwake(): Promise<void> {
  if (!("wakeLock" in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => (wakeLock = null));
  } catch {
    // not allowed right now (battery saver, or not a secure context)
  }
}

document.addEventListener(
  "pointerup",
  () => {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    }
    void keepAwake();
  },
  { once: false, passive: true },
);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void keepAwake();
});

// ---------------------------------------------------------------- connection

const STATUS_TEXT: Record<ConnStatus, string> = {
  online: "Connected",
  connecting: "Connecting",
  offline: "Offline",
  unpaired: "Not paired",
  outdated: "Updating",
};

// ---------------------------------------------------------------- self-update

const RELOADED_KEY = "deskdeck.reloadedAt";
let knownBuild: string | undefined;

/**
 * The PC has a newer panel: reload to get it. The pairing token stays in localStorage, so nothing to scan.
 * Waits while you type, and gives up (with a notice) if the last reload was moments ago, so it can't loop.
 */
function reloadForUpdate(): void {
  if (isTyping()) {
    window.setTimeout(reloadForUpdate, 2000);
    return;
  }
  const last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
  if (Date.now() - last < 20_000) {
    showNotice("DeskDeck was updated", "Reload this page to get the new version.");
    return;
  }
  sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
  location.reload();
}

function checkBuild(build: string | undefined): void {
  if (!build) return;
  if (knownBuild === undefined) knownBuild = build;
  else if (build !== knownBuild) reloadForUpdate();
}

function setStatus(status: ConnStatus, detail?: string): void {
  connEl.className = status;
  connEl.title = STATUS_TEXT[status];
  connEl.setAttribute("aria-label", `Connection: ${STATUS_TEXT[status]}`);
  document.body.classList.toggle("offline", status === "offline" || status === "connecting");
  if (status === "outdated") {
    reloadForUpdate();
  } else if (status === "unpaired") {
    localStorage.removeItem(TOKEN_KEY);
    showNotice("This phone isn't paired", detail ? `The PC said: ${detail}.` : "", pairHelp());
  } else if (status === "offline" && !layout) {
    showNotice("Can't reach your PC", "Is DeskDeck running, and is this phone on the same Wi-Fi?", "Retrying…");
  }
}

function onMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case "welcome":
      hideNotice();
      store.replace(msg.state);
      layout = msg.layout;
      render();
      document.title = `DeskDeck · ${msg.agent.hostname}`;
      setText(hostEl, msg.agent.demo ? `${msg.agent.hostname} · demo` : msg.agent.hostname);
      if (msg.agent.demo) toast("Demo mode: everything here is pretend data", "info");
      checkBuild(msg.agent.build);
      break;
    case "build":
      checkBuild(msg.build);
      break;
    case "layout":
      layout = msg.layout;
      if (isTyping()) (document.activeElement as HTMLElement).blur();
      render();
      toast("Layout updated", "info");
      break;
    case "state":
      store.set(msg.topic, msg.data as never);
      break;
    case "error":
      // auth_failed shows the pairing notice; protocol reloads the page by itself.
      if (msg.code !== "auth_failed" && msg.code !== "protocol") toast(msg.message);
      break;
  }
}

function boot(): void {
  const token = readToken();
  if (!token) {
    showNotice("Pair this phone with your PC", pairHelp());
    connEl.className = "unpaired";
    return;
  }
  showNotice("Connecting to your PC…");
  connection = new Connection({ token, onMessage, onStatus: setStatus });
  connection.start();
}

boot();
