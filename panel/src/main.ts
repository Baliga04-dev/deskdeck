// DeskDeck panel entry: pairing, the home screen and the pages behind its doors, swiping, wake lock.

import { AWAY_VIEWS, type PageDef, type PanelLayout, type WidgetDef } from "../../shared/deck.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { Connection, type ConnStatus } from "./connection.ts";
import { callText, callers } from "./agents.ts";
import { ambientColor } from "./ambient.ts";
import { el, setText, vibrate } from "./dom.ts";
import { startEdge } from "./edge.ts";
import { icon, isIconName } from "./icons.ts";
import { homeOf, sectionOf } from "./nav.ts";
import { railKeys } from "./rail.ts";
import { Rest } from "./rest.ts";
import { Store } from "./store.ts";
import { Scope, type WidgetContext } from "./widgets/context.ts";
import { createWidget } from "./widgets/index.ts";
import { recordNumbers } from "./widgets/stats.ts";

const TOKEN_KEY = "deskdeck.token";
/** Lets this phone answer Claude Code. A browser keeps it for this https address only, and it never leaves over http. */
const SECRET_KEY = "deskdeck.secret";
const PAGE_KEY = "deskdeck.page";

const $ = (id: string) => document.getElementById(id)!;
const pagesEl = $("pages");
const barEl = $("bar");
const railEl = $("rail");
const statusEl = $("status");
const tabsEl = $("tabs");
const connEl = $("conn");
const homeEl = $("home");
const airEl = $("air");
const callEl = $("call");
const barTimeEl = $("bar-time");
const noticeEl = $("notice");
const toastEl = $("toast");

const store = new Store();
recordNumbers(store);
startEdge(store);
const rest = new Rest(store);
let layout: PanelLayout | null = null;
let host = "";
let scope = new Scope();
let connection: Connection | null = null;

// ---------------------------------------------------------------- pairing token

/** Arrived from another address of the same PC (see moveToFixedAddress). */
let justMoved = /&moved\b/.test(location.hash);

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

/** The PC's code can let this phone answer Claude Code (agent/approver.ts). */
function readAnswerKeys(): { secret?: string; code?: string } {
  if (location.protocol !== "https:") return {};
  const code = /[#&]a=([^&]+)/.exec(location.hash)?.[1];
  // A phone that scans a code again keeps the secret it has.
  if (code && !localStorage.getItem(SECRET_KEY)) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    localStorage.setItem(SECRET_KEY, btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace("=", ""));
  }
  return { secret: localStorage.getItem(SECRET_KEY) ?? undefined, code };
}
// The page may be open already when a code is scanned. Then only what comes after the # changes.
window.addEventListener("hashchange", () => /[#&]a=/.test(location.hash) && location.reload());

// ---------------------------------------------------------------- notices and toasts

function showNotice(title: string, ...lines: (string | Node)[]): void {
  noticeEl.replaceChildren(el("h1", "", title), ...lines.map((l) => (typeof l === "string" ? el("p", "", l) : l)));
  noticeEl.className = "";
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
function toast(message: string, kind: "error" | "info" = "error", ms = 3200): void {
  toastEl.textContent = message;
  toastEl.className = kind === "info" ? "info" : "";
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), ms);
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
    host,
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
    answer: async (ask, yes, picks) => {
      try {
        if (!connection) throw new Error("Not connected to the PC");
        await connection.answer(ask, yes, picks);
        return true;
      } catch (err) {
        toast((err as Error).message, "error", 6000);
        return false;
      }
    },
    quiet: (action, args) => void connection?.action(action, args).catch(() => {}),
    toast: (message) => toast(message, "info"),
    savePicture: (png) => (connection ? connection.savePicture(png) : Promise.reject(new Error("Not connected to the PC"))),
    open: (page) => openPage(page),
    pageWith: (type) => pageWith(type)?.id,
    sub: (topic, fn) => scope.add(store.subscribe(topic, fn)),
    every: (ms, fn) => scope.add(rest.every(ms, fn)),
  };
}

// ---------------------------------------------------------------- pages
// Only the section you are in is on screen: the home screen, or the pages behind one of its doors.

/** The page the user chose (door, tab or finished swipe). Not read from scrollLeft, which is
 *  mid-animation during a smooth scroll and would send a resize back to the old page. */
let pageId = sessionStorage.getItem(PAGE_KEY) ?? "";
let section: PageDef[] = [];
/** One for each page of the section, in the bar or on the rail. None when there is nothing to switch to. */
let tabs: HTMLElement[] = [];

const pageWith = (type: WidgetDef["type"]) => layout?.pages.find((p) => p.widgets.some((w) => w.type === type));
const onRail = () => !railEl.hidden;
const pageIndex = () => Math.max(0, section.findIndex((p) => p.id === pageId));

function buildPage(page: PageDef, ctx: WidgetContext): HTMLElement {
  const portrait = isPortrait();
  const isHome = page === homeOf(layout!);
  const transpose = portrait && !isHome && page.columns > page.rows;
  const node = el("section", `page${isHome ? " home" : ""}`);
  node.id = `page-${page.id}`;
  node.setAttribute("role", "tabpanel");
  node.setAttribute("aria-label", page.title);
  if (page.accent) node.style.setProperty("--page-accent", page.accent);
  node.style.setProperty("--cols", String(transpose ? page.rows : page.columns));
  node.style.setProperty("--rows", String(transpose ? page.columns : page.rows));
  for (const def of page.widgets) {
    const tile = createWidget(def, ctx);
    // The home screen has its own upright layout in the stylesheet: wide things on top, doors two by two.
    if (!(isHome && portrait)) {
      const { col, row } = placement(def, transpose);
      tile.style.gridColumn = col;
      tile.style.gridRow = row;
    }
    node.append(tile);
  }
  return node;
}

/** Wires a key to a page of this section. */
function wireTab(tab: HTMLButtonElement, page: PageDef): void {
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-controls", `page-${page.id}`);
  if (page.accent) tab.style.setProperty("--page-accent", page.accent);
  // As the finger lands: the browser holds back clicks for half a second after a flick. The click is for keyboards.
  tab.addEventListener("pointerdown", () => openPage(page.id));
  tab.addEventListener("click", () => openPage(page.id));
}

function barTab(page: PageDef): HTMLElement {
  const tab = el("button", "tab", isIconName(page.icon) ? icon(page.icon) : null, el("span", "", page.title));
  tab.type = "button";
  wireTab(tab, page);
  return tab;
}

function render(): void {
  if (!layout) return;
  scope.dispose();
  scope = new Scope();
  const ctx = makeContext();
  const home = homeOf(layout);
  if (!layout.pages.some((p) => p.id === pageId)) pageId = (home ?? layout.pages[0]!).id;
  section = sectionOf(layout, pageId);
  const atHome = section[0] === home;

  pagesEl.replaceChildren(...section.map((page) => buildPage(page, ctx)));
  // The keys stand on the rail when the home page has one, and in the bar below otherwise. Until the deck is here
  // nobody knows which, so none of it has a place yet.
  pagesEl.hidden = false;
  railEl.hidden = !home?.rail;
  barEl.hidden = onRail();
  if (home?.rail) {
    const rail = railKeys(ctx, { home, section, portrait: isPortrait(), goHome, wireTab });
    tabs = rail.tabs;
    railEl.replaceChildren(...rail.keys, statusEl);
    railEl.classList.toggle("doors", !tabs.length);
    railEl.classList.toggle("many", home.rail.length > 4);
  } else {
    tabs = section.map(barTab);
    tabsEl.replaceChildren(...tabs);
    tabsEl.classList.toggle("only", section.length < 2);
    barEl.append(statusEl);
  }
  document.body.classList.toggle("railed", onRail());
  homeEl.hidden = !home;
  document.body.classList.toggle("at-home", atHome);
  document.body.style.setProperty("--page-accent", section[pageIndex()]?.accent ?? "");
  goToPage(pageIndex(), false);
  watchAir(ctx);
  ctx.sub("agents", updateCall);
}

/** Pages grow out of the door you tapped and go back into it. */
function growFrom(door: Element | null | undefined): void {
  const d = door?.getBoundingClientRect();
  const p = pagesEl.getBoundingClientRect();
  pagesEl.style.transformOrigin = d ? `${d.left + d.width / 2 - p.left}px ${d.top + d.height / 2 - p.top}px` : "";
}

const doorTo = (ids: string[]) => [...document.querySelectorAll<HTMLElement>(".door, .rail-door")].find((d) => ids.includes(d.dataset.page ?? ""));

/** Opens a page. From the home screen it goes on the history, so the phone's back gesture returns home. */
function openPage(id: string, opts: { fromHistory?: boolean } = {}): void {
  if (!layout?.pages.some((p) => p.id === id) || id === pageId) return;
  const home = homeOf(layout);
  const from = pageId;
  if (!opts.fromHistory) {
    if (from === home?.id) {
      history.pushState({ page: id }, "");
      cameFromHome = true;
    } else {
      history.replaceState({ page: id }, "");
    }
  }
  const sameSection = section.some((p) => p.id === id);
  pageId = id;
  if (sameSection) {
    goToPage(pageIndex(), true);
  } else {
    const left = section.map((p) => p.id);
    if (id !== home?.id) growFrom(doorTo([id]));
    render();
    if (id === home?.id) growFrom(doorTo(left));
    pagesEl.classList.remove("enter", "leave");
    void pagesEl.offsetWidth; // restarts the animation
    pagesEl.classList.add(id === home?.id ? "leave" : "enter");
  }
}

function goHome(): void {
  const home = layout && homeOf(layout);
  if (!home) return;
  vibrate(8);
  // Going back keeps the history tidy; after a reload there is nothing to go back to.
  if (cameFromHome) history.back();
  else if (pageId !== home.id) {
    history.replaceState(null, "");
    openPage(home.id, { fromHistory: true });
  }
}

/** The history entry before this one is the home screen. */
let cameFromHome = false;
window.addEventListener("popstate", (e) => {
  cameFromHome = false;
  const home = layout && homeOf(layout);
  const page = (e.state as { page?: string } | null)?.page ?? home?.id;
  if (rest.wake()) {
    // Going back only wakes a resting screen. The browser has left the page's entry already, so it is put back.
    if (page === pageId) return;
    history.pushState({ page: pageId }, "");
    cameFromHome = page === home?.id;
  } else if (page) openPage(page, { fromHistory: true });
});

homeEl.append(icon("home"), el("span", "", "Home"));
homeEl.addEventListener("click", goHome);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !isTyping()) goHome();
});

function currentPageIndex(): number {
  return Math.round(pagesEl.scrollLeft / Math.max(1, pagesEl.clientWidth));
}

const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
let entering: Animation | undefined;

/** Jumps to a page of this section. Sliding past the ones in between would only keep you waiting. */
function goToPage(index: number, animate: boolean): void {
  const dir = Math.sign(index - currentPageIndex());
  pagesEl.scrollTo({ left: index * pagesEl.clientWidth, behavior: "instant" });
  markTab(index);
  entering?.cancel();
  if (!animate || !dir) return;
  entering = pagesEl.children[index]?.animate([{ offset: 0, opacity: 0, transform: calm.matches ? "none" : `translateX(${dir * 24}px)` }], {
    duration: 180,
    easing: "cubic-bezier(0.23, 1, 0.32, 1)",
  });
}

function markTab(index: number): void {
  const page = section[index];
  if (!page) return;
  pageId = page.id;
  tabs.forEach((tab, i) => {
    tab.classList.toggle(onRail() ? "on" : "active", i === index);
    tab.setAttribute("aria-selected", String(i === index));
    tab.setAttribute("tabindex", i === index ? "0" : "-1");
  });
  [...pagesEl.children].forEach((node, i) => node.toggleAttribute("inert", i !== index));
  // Kept for this visit only: an updated page reloads where you were, a fresh start begins at home.
  sessionStorage.setItem(PAGE_KEY, page.id);
  updateCall();
}

// ---------------------------------------------------------------- an agent needs you
// Said in the bar of every page but the one that says it in full. On the rail its door says it, or Home.

const callWords = el("span");
callEl.append(icon("terminal"), callWords);
callEl.addEventListener("click", () => {
  const page = pageWith("agents");
  if (!page) return;
  vibrate(8);
  openPage(page.id);
});

function updateCall(): void {
  const page = pageWith("agents");
  const calling = callers(store.get("agents"));
  callEl.hidden = !calling.length || !page || page.id === pageId || onRail();
  if (!calling.length) return;
  setText(callWords, callText(calling));
  callEl.setAttribute("aria-label", callText(calling));
}

// ---------------------------------------------------------------- the tally light
// Like the red lamp on a studio camera: the edge of the phone says whether you are on air.

function watchAir(ctx: WidgetContext): void {
  const update = () => {
    const o = store.get("obs");
    const view = store.get("show")?.view ?? null;
    const live = o?.connected === true && o.streaming;
    const away = live && view !== null && AWAY_VIEWS.includes(view);
    document.body.dataset.air = !live ? "" : away ? "away" : "live";
    airEl.hidden = !live;
    const time = o?.stream?.timecode ?? "";
    // The rail is too slim for the word; the colour says it.
    setText(airEl, !live ? "" : onRail() ? time : `${away ? "Away" : "Live"} ${time}`.trim());
  };
  ctx.sub("obs", update);
  ctx.sub("show", update);

  const time = () =>
    setText(barTimeEl, new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: !ctx.settings.clock24h }));
  time();
  ctx.every(5000, time);

  // The home screen's glow takes its colour from the cover of what is playing.
  ctx.sub("art", (art) => {
    if (!art) document.body.style.removeProperty("--glow");
    else void ambientColor(art).then((c) => c && document.body.style.setProperty("--glow", c));
  });
}

let scrollTimer: number | undefined;
let swiping = false;
pagesEl.addEventListener("pointerdown", () => (swiping = true));
pagesEl.addEventListener("scroll", () => {
  // The page you are swiping to takes taps as soon as it is the one mostly in view.
  if (swiping && currentPageIndex() !== pageIndex()) markTab(currentPageIndex());
  clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    swiping = false;
    markTab(currentPageIndex());
  }, 120);
});

// The chat log fills its page and scrolls up and down, so the browser gives it no sideways swipes; these do.
let flick: { id: number; x: number; y: number; t: number } | null = null;
pagesEl.addEventListener("pointerdown", (e) => {
  if (!flick && (e.target as Element).closest(".c-log")) flick = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
});
pagesEl.addEventListener("pointercancel", (e) => {
  if (flick?.id === e.pointerId) flick = null;
});
pagesEl.addEventListener("pointerup", (e) => {
  if (flick?.id !== e.pointerId) return;
  const dx = e.clientX - flick.x;
  const dy = e.clientY - flick.y;
  const speed = Math.abs(dx) / Math.max(1, e.timeStamp - flick.t);
  flick = null;
  const sideways = Math.abs(dx) >= 24 && Math.abs(dx) > 1.5 * Math.abs(dy);
  if (!sideways || (Math.abs(dx) < 90 && speed < 0.11)) return;
  const next = section[pageIndex() - Math.sign(dx)];
  if (next) openPage(next.id);
});

// ---------------------------------------------------------------- touch
// A key answers the finger, not the browser's guess whether this is a tap or a scroll: that can come too late to see.

let downKey: HTMLElement | undefined;
let downAt = 0;
document.addEventListener("pointerdown", (e) => {
  downKey?.classList.remove("down");
  downKey = (e.target as Element).closest<HTMLElement>("button:not(:disabled)") ?? undefined;
  downAt = e.timeStamp;
  downKey?.classList.add("down");
});
const liftKey = (e: PointerEvent) => {
  const key = downKey;
  downKey = undefined;
  if (!key) return;
  // The shortest tap still shows.
  const wait = e.type === "pointerup" ? Math.max(0, 90 - (e.timeStamp - downAt)) : 0;
  window.setTimeout(() => key !== downKey && key.classList.remove("down"), wait);
};
document.addEventListener("pointerup", liftKey);
document.addEventListener("pointercancel", liftKey);

// What is under a finger can change before it lifts: the timer ends, a round begins, an agent asks. The browser gives the
// tap to whatever is there by then, so "End" could set the volume. A tap that began on a key is for that key or nothing.
const keyOf = (e: Event) => (e.target as Element).closest("button, input, [role=slider]");
let landedOn: Element | null = null;
document.addEventListener("pointerdown", (e) => (landedOn = keyOf(e)), { capture: true });
for (const type of ["mousedown", "click"] as const) {
  document.addEventListener(
    type,
    (e) => {
      // A keyboard or a screen reader presses without a finger, and counts no clicks.
      if (!landedOn || e.detail === 0 || keyOf(e) === landedOn) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}

// Entering full screen, rotating the phone or the address bar hiding all resize the panel.
let lastPortrait = isPortrait();
window.addEventListener("resize", () => {
  // The keyboard opening resizes the page too; rebuilding then would close the keyboard.
  if (isTyping()) return;
  if (isPortrait() !== lastPortrait) {
    lastPortrait = isPortrait();
    render();
  }
  goToPage(pageIndex(), false);
});

// Arrow keys move between tabs, as in any tab list.
document.addEventListener("keydown", (e) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!step || !tabs.includes(e.target as HTMLElement)) return;
  const next = (pageIndex() + step + tabs.length) % tabs.length;
  goToPage(next, false);
  tabs[next]?.focus();
});
// Entering full screen (first tap) cancels a smooth scroll that is under way, sometimes without
// any resize event; put the chosen page back in view.
document.addEventListener("fullscreenchange", () => goToPage(pageIndex(), false));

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

/**
 * The PC keeps one address for good. A phone that came in on another one (an old bookmark, or whatever the router
 * handed out that day) moves there and takes its pairing along, once that address really answers.
 */
async function moveToFixedAddress(address: string | undefined): Promise<void> {
  // The phone that answers Claude Code can only do that where it was let in.
  if (location.protocol === "https:") return;
  const here = location.hostname;
  const token = localStorage.getItem(TOKEN_KEY);
  if (!address || !token || here === address || !/^\d+(\.\d+){3}$/.test(here) || here.startsWith("127.")) return;
  const there = `${location.protocol}//${address}${location.port ? `:${location.port}` : ""}/`;
  const giveUp = new AbortController();
  const timer = window.setTimeout(() => giveUp.abort(), 4000);
  try {
    await fetch(there, { mode: "no-cors", cache: "no-store", signal: giveUp.signal });
  } catch {
    return; // Not reachable from this phone: stay on the address that works.
  } finally {
    clearTimeout(timer);
  }
  if (!isTyping()) location.replace(`${there}#k=${encodeURIComponent(token)}&moved`);
}

function checkBuild(build: string | undefined): void {
  if (!build) return;
  if (knownBuild === undefined) knownBuild = build;
  else if (build !== knownBuild) reloadForUpdate();
}

function setStatus(status: ConnStatus, detail?: string): void {
  document.body.dataset.conn = status;
  rest.connected(status === "online");
  connEl.title = STATUS_TEXT[status];
  connEl.setAttribute("aria-label", `Connection: ${STATUS_TEXT[status]}`);
  document.body.classList.toggle("offline", status === "offline" || status === "connecting");
  if (status === "outdated") {
    reloadForUpdate();
  } else if (status === "unpaired") {
    localStorage.removeItem(TOKEN_KEY);
    showNotice("This phone isn't paired", detail ? `The PC said: ${detail}.` : "", pairHelp());
  } else if (status === "offline" && !layout) {
    showNotice("Can't reach your PC", "Check that DeskDeck is running and that this phone is on the same Wi-Fi. It connects by itself.");
  }
}

function onMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case "welcome":
      hideNotice();
      store.ahead = Date.now() - msg.agent.now;
      store.replace(msg.state);
      {
        // Back after a blip: the widgets are still there and have their new numbers. Building them again would flash.
        const name = msg.agent.demo ? `${msg.agent.hostname} (demo)` : msg.agent.hostname;
        const same = layout !== null && name === host && JSON.stringify(layout) === JSON.stringify(msg.layout);
        host = name;
        layout = msg.layout;
        if (!same) {
          render();
          rest.setup(layout.panel);
        }
      }
      document.title = `DeskDeck on ${msg.agent.hostname}`;
      if (!msg.agent.answers) localStorage.removeItem(SECRET_KEY);
      if (justAllowed && msg.agent.answers) toast("This phone can now answer Claude Code. Add this page to its home screen, and use it from now on.", "info", 6000);
      if (justAllowed && !msg.agent.answers) toast("That code has run out. Make a new one on the PC.", "error", 6000);
      justAllowed = false;
      if (msg.agent.demo) toast("Demo mode. Everything here is made up.", "info");
      checkBuild(msg.agent.build);
      void moveToFixedAddress(msg.agent.address);
      if (justMoved) {
        justMoved = false;
        toast("This address won't change again. Add it to your home screen once more.", "info", 9000);
      }
      break;
    case "build":
      checkBuild(msg.build);
      break;
    case "layout":
      layout = msg.layout;
      if (isTyping()) (document.activeElement as HTMLElement).blur();
      render();
      rest.setup(layout.panel);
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

/** The code came with this visit, so say that it worked. */
let justAllowed = false;

function boot(): void {
  const keys = readAnswerKeys();
  justAllowed = keys.code !== undefined;
  const token = readToken();
  if (!token) {
    showNotice("Pair this phone with your PC", pairHelp());
    document.body.dataset.conn = "unpaired";
    return;
  }
  showNotice("Connecting to your PC…");
  noticeEl.className = "soon"; // usually there before anyone could read it
  connection = new Connection({ token, ...keys, onMessage, onStatus: setStatus });
  connection.start();
}

boot();
