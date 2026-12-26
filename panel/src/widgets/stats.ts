// PC stat tiles: clock, cpu, ram, gpu, disk, battery, network.

import { el, setText } from "../dom.ts";
import { bytes, level, percentOf, rate } from "../format.ts";
import { svgEl } from "../icons.ts";
import type { Store } from "../store.ts";
import { isShown, tile, type Def, type WidgetContext } from "./context.ts";
import { dateRow } from "./focus.ts";

interface Meter {
  root: HTMLElement;
  /** The digits. They keep room for the usual number of them, so the unit stays where it is. */
  num: HTMLElement;
  unit: HTMLElement;
  sub: HTMLElement;
  bar: HTMLElement | null;
}

type MeterType = "cpu" | "ram" | "gpu" | "disk" | "battery" | "network";

function meter(def: Def<MeterType>, label: string, withBar = false): Meter {
  const root = tile(def, `meter ${def.type}`);
  const num = el("span", "num", "—");
  const unit = el("span", "unit");
  const sub = el("div", "sub");
  const bar = withBar ? el("i") : null;
  root.append(el("div", "label", def.title ?? label), el("div", "value", num, unit), sub);
  if (bar) root.append(el("div", "bar", bar));
  return { root, num, unit, sub, bar };
}

function show(m: Meter, value: number | null, unitText: string, sub: string, lvl: string, fill?: number): void {
  m.root.classList.toggle("empty", value === null);
  setText(m.num, value === null ? "—" : String(Math.round(value)));
  setText(m.unit, value === null ? "" : unitText);
  setText(m.sub, sub);
  m.root.dataset.level = lvl;
  if (m.bar) m.bar.style.width = `${Math.max(0, Math.min(100, fill ?? value ?? 0))}%`;
}

// ---------------------------------------------------------------- the last minute

const WINDOW_MS = 60_000;
type Graph = "cpu" | "gpu" | "ram" | "network";
const history: Record<Graph, { at: number; v: number }[]> = { cpu: [], gpu: [], ram: [], network: [] };

/** Keeps the last minute from the moment the panel opens, so a graph isn't empty when you get to its page. */
export function recordNumbers(store: Store): void {
  const keep = (graph: Graph, v: number) => {
    const list = history[graph];
    const now = Date.now();
    list.push({ at: now, v });
    // One point from before the window stays, so the line starts at the left edge.
    while (list.length > 1 && now - list[1]!.at >= WINDOW_MS) list.shift();
  };
  store.subscribe("system", (s) => {
    if (!s) return;
    keep("cpu", s.cpu);
    keep("ram", percentOf(s.ramUsed, s.ramTotal));
  });
  store.subscribe("gpu", (g) => g && keep("gpu", g.util));
  store.subscribe("net", (n) => n && keep("network", n.rx));
}

/** The last minute as a line along the bottom of a tile, by the clock: numbers don't all arrive every second.
 *  `floor` is the smallest full-height value. */
function sparkline(root: HTMLElement, graph: Graph, floor: number, ctx: WidgetContext): void {
  const svg = svgEl("svg", { class: "spark", viewBox: "0 0 60 100", preserveAspectRatio: "none" });
  const area = svgEl("polygon");
  const line = svgEl("polyline");
  svg.append(area, line);
  root.append(svg);
  const draw = () => {
    const list = history[graph];
    const last = list.at(-1);
    if (!last || !isShown(root)) return;
    const now = Date.now();
    const top = Math.max(floor, ...list.map((p) => p.v));
    const height = (v: number) => (v / top) * 100;
    const pts = [...list, { at: now, v: last.v }].map((p) => [Math.max(0, 60 - (now - p.at) / 1000).toFixed(2), (100 - height(p.v)).toFixed(1)]);
    const path = pts.map((p) => p.join(",")).join(" ");
    line.setAttribute("points", path);
    area.setAttribute("points", `${pts[0]![0]},100 ${path} 60,100`);
  };
  requestAnimationFrame(draw);
  ctx.every(1000, draw);
}

/** Time parts that don't jump about: "8", ":", "41", "07", "PM". */
export function timeParts(now: Date, clock24h: boolean): { hour: string; colon: string; minute: string; seconds: string; ampm: string } {
  const parts = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: !clock24h }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const minuteAt = parts.findIndex((p) => p.type === "minute");
  return {
    hour: part("hour"),
    colon: parts[minuteAt - 1]?.value ?? ":",
    minute: part("minute"),
    seconds: String(now.getSeconds()).padStart(2, "0"),
    ampm: part("dayPeriod").toUpperCase(),
  };
}

export function clockWidget(def: Def<"clock">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "clock bare");
  // In a tall tile the stylesheet puts the hour over the minutes, where a lone digit would look lost without its zero.
  const zero = el("span", "time-zero", "0");
  const hour = el("span");
  const colon = el("span", "time-colon");
  const minute = el("span", "time-min");
  const seconds = el("span", "time-sec");
  const ampm = el("span", "time-ampm");
  const date = el("div", "date");
  const pc = el("div", "clock-pc", el("i", "conn-dot"), el("span", "", ctx.host));
  root.append(pc, el("div", "time", el("span", "time-main", el("span", "time-hour", zero, hour), colon, minute), el("span", "time-side", def.seconds ? seconds : null, ampm)), dateRow(date, ctx));

  const tick = () => {
    const now = new Date();
    const t = timeParts(now, ctx.settings.clock24h);
    zero.hidden = t.hour.length > 1;
    setText(hour, t.hour);
    setText(colon, t.colon);
    setText(minute, t.minute);
    setText(seconds, t.seconds);
    setText(ampm, t.ampm);
    setText(date, now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }));
  };
  tick();
  ctx.every(1000, tick);
  return root;
}

export function cpuWidget(def: Def<"cpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "CPU");
  sparkline(m.root, "cpu", 100, ctx);
  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data yet", "ok");
    show(m, s.cpu, "%", `${s.cores.length} threads`, level(s.cpu, 80, 95));
  });
  return m.root;
}

export function ramWidget(def: Def<"ram">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Memory");
  sparkline(m.root, "ram", 100, ctx);
  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data yet", "ok");
    const pct = percentOf(s.ramUsed, s.ramTotal);
    show(m, pct, "%", `${bytes(s.ramUsed)} of ${bytes(s.ramTotal, 0)}`, level(pct, 80, 92));
  });
  return m.root;
}

export function gpuWidget(def: Def<"gpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "GPU");
  sparkline(m.root, "gpu", 100, ctx);
  ctx.sub("gpu", (g) => {
    if (!g) return show(m, null, "%", "No data from the GPU", "ok");
    const parts = [g.temp === null ? null : `${Math.round(g.temp)}°C`, `${bytes(g.vramUsed)} of ${bytes(g.vramTotal, 0)}`];
    // A busy GPU is normal in a game; a hot one isn't.
    const lvl = g.temp !== null && g.temp >= 87 ? "hot" : g.temp !== null && g.temp >= 80 ? "warn" : "ok";
    show(m, g.util, "%", parts.filter(Boolean).join(", "), lvl);
  });
  return m.root;
}

export function diskWidget(def: Def<"disk">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Disk", true);
  ctx.sub("system", (s) => {
    const disk = s?.disks.find((d) => !def.drive || d.mount.toLowerCase().startsWith(def.drive.toLowerCase())) ?? s?.disks[0];
    if (!disk) return show(m, null, "%", "No data yet", "ok");
    const pct = percentOf(disk.used, disk.total);
    const name = disk.mount.replace(/\\$/, "");
    if (!def.title) setText(m.root.querySelector(".label")!, `Disk ${name}`);
    show(m, pct, "%", `${bytes(disk.total - disk.used, 0)} free`, level(pct, 85, 95));
  });
  return m.root;
}

export function batteryWidget(def: Def<"battery">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Battery", true);
  ctx.sub("battery", (b) => {
    if (!b) return show(m, null, "%", "No battery", "ok");
    const lvl = b.charging ? "ok" : b.percent <= 15 ? "hot" : b.percent <= 30 ? "warn" : "ok";
    show(m, b.percent, "%", b.charging ? "Charging" : "On battery", lvl);
  });
  return m.root;
}

export function networkWidget(def: Def<"network">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Network");
  sparkline(m.root, "network", 100_000, ctx);
  ctx.sub("net", (n) => {
    m.root.classList.toggle("empty", !n);
    const [num = "—", unit = ""] = n ? rate(n.rx).split(" ") : [];
    setText(m.num, num);
    setText(m.unit, unit);
    setText(m.sub, n ? `Sending ${rate(n.tx)}` : "No data yet");
  });
  return m.root;
}
