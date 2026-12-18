// The stream's own screens, drawn inside OBS by its browser source: overlay.html?screen=starting | frame |
// camera | brb | ending. The agent pushes what they show (shared OverlayData) over server-sent events.

import type { OverlayData } from "../../shared/protocol.ts";
import { el, setText } from "./dom.ts";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const root = document.getElementById("screen")!;
const screen = new URLSearchParams(location.search).get("screen") ?? "";
document.body.dataset.screen = screen;

const SLIDE_MS = 9000;

/** "🔴 CS2 LIVE | Premier" → "CS2 LIVE, Premier": made for a title bar, not for a big screen. */
export function spokenTitle(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s*\|\s*/g, ", ");
}

export function countdown(msLeft: number): string {
  const s = Math.ceil(Math.max(0, msLeft) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const smoke = () => el("div", "smoke", el("i"), el("i"), el("i"));

function links(d: OverlayData): HTMLElement {
  const node = el("div", "links");
  if (d.twitch) node.append(el("div", "", "twitch.tv/", el("b", "", sameName(d) ?? d.twitch)));
  if (d.youtube) node.append(el("div", "", "youtube.com/", el("b", "", d.youtube)));
  return node;
}

/** Twitch names ignore capitals, so show the one you write yourself when it is the same name. */
function sameName(d: OverlayData): string | null {
  return d.name.toLowerCase() === d.twitch.toLowerCase() ? d.name : null;
}

type Draw = (d: OverlayData) => void;

function starting(): Draw {
  const clock = el("div", "clock");
  const tonight = el("p", "tonight");
  let shownLinks: HTMLElement = el("div");
  const foot = el("div", "foot", tonight, shownLinks);
  root.append(smoke(), el("div", "words", el("h1", "", "Warmup"), el("p", "plain", "The stream starts in a moment"), clock, foot));
  let endsAt = 0;
  const tick = () => {
    const left = endsAt - Date.now();
    clock.classList.toggle("done", left <= 0);
    setText(clock, left > 0 ? countdown(left) : "Any second now");
  };
  setInterval(tick, 250);
  return (d) => {
    // Only counts from when this screen went up; before that (OBS preview) it shows the full time.
    endsAt = (d.view === "starting" ? d.since : Date.now()) + d.startMinutes * 60_000;
    setText(tonight, spokenTitle(d.title));
    const next = links(d);
    shownLinks.replaceWith(next);
    shownLinks = next;
    tick();
  };
}

function brb(): Draw {
  const slides = el("div", "slides");
  root.append(smoke(), el("div", "words", el("h1", "", "Tactical timeout"), el("p", "plain", "Back soon")), slides);
  let nodes: HTMLElement[] = [];
  let at = 0;
  let key = "";

  const card = (title: string, ...body: HTMLElement[]) => el("div", "slide", el("h2", "", title), ...body);
  const build = (d: OverlayData): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const { status, score, stats, map } = d.cs2;
    if (status === "match" && score) {
      const line = [map ?? "", stats ? [count(stats.kills, "kill"), count(stats.deaths, "death"), count(stats.assists, "assist")].join(", ") : ""]
        .filter(Boolean)
        .join(": ");
      out.push(card("This match", el("div", "score", `${score.us} : ${score.them}`), el("p", "small", line)));
    }
    if (d.title) out.push(card("On tonight", el("p", "", spokenTitle(d.title))));
    if (d.twitch || d.youtube) {
      const p = el("p");
      if (d.twitch) p.append(`twitch.tv/${sameName(d) ?? d.twitch}`);
      if (d.twitch && d.youtube) p.append(el("br"));
      if (d.youtube) p.append(`youtube.com/${d.youtube}`);
      out.push(card("Find me", p));
    }
    // Your pictures take turns with the cards.
    const pictures = d.pictures.map((name) => {
      const img = el("img");
      img.src = `/overlay/pictures/${encodeURIComponent(name)}`;
      img.alt = "";
      return el("div", "slide picture", img);
    });
    const mixed: HTMLElement[] = [];
    for (let i = 0; i < Math.max(out.length, pictures.length); i++) mixed.push(...[out[i], pictures[i]].filter((n) => n !== undefined));
    return mixed;
  };
  const show = (i: number) => {
    at = nodes.length ? i % nodes.length : 0;
    nodes.forEach((n, j) => n.classList.toggle("on", j === at));
    document.body.classList.toggle("on-picture", nodes[at]?.classList.contains("picture") === true);
  };
  setInterval(() => show(at + 1), SLIDE_MS);
  return (d) => {
    const next = JSON.stringify([d.cs2, d.title, d.twitch, d.youtube, d.pictures]);
    if (next === key) return;
    key = next;
    nodes = build(d);
    slides.replaceChildren(...nodes);
    show(Math.min(at, Math.max(0, nodes.length - 1)));
  };
}

function ending(): Draw {
  const foot = el("div", "foot");
  root.append(smoke(), el("div", "words", el("h1", "", "Thanks for watching"), el("p", "plain", "Follow or subscribe and you'll know when the next one starts"), el("div", "gg", "GG"), foot));
  return (d) => foot.replaceChildren(el("p", "tonight", d.name), links(d));
}

function frame(): Draw {
  const name = el("span");
  const kd = el("span", "kd");
  const box = el("div", "frame", el("div", "bar", name, kd));
  root.append(box);
  return (d) => {
    box.hidden = !d.camera;
    if (!d.camera) return;
    const pct = (n: number) => `${n * 100}%`;
    Object.assign(box.style, { left: pct(d.camera.x), top: pct(d.camera.y), width: pct(d.camera.w), height: pct(d.camera.h) });
    setText(name, d.name);
    setText(kd, d.cs2.stats ? `${d.cs2.stats.kills} / ${d.cs2.stats.deaths}` : "");
  };
}

function nameTag(): Draw {
  const name = el("h1");
  const title = el("p");
  root.append(el("div", "tag", name, title));
  return (d) => {
    setText(name, d.name);
    setText(title, spokenTitle(d.title));
  };
}

const SCREENS: Record<string, () => Draw> = { starting, brb, ending, frame, camera: nameTag };
const draw = SCREENS[screen]?.();

// EventSource reconnects by itself, so a restarted agent picks the screens back up.
if (draw) {
  const events = new EventSource("/overlay/events");
  events.addEventListener("message", (e) => draw(JSON.parse(e.data as string) as OverlayData));
}
