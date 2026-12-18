// PC stat tiles: clock, cpu, ram, gpu, disk, battery, network.

import { el, setText } from "../dom.ts";
import { bytes, level, percentOf, rate } from "../format.ts";
import { svgEl } from "../icons.ts";
import { tile, type Def, type WidgetContext } from "./context.ts";

interface Meter {
  root: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
  sub: HTMLElement;
  bar: HTMLElement | null;
}

type MeterType = "cpu" | "ram" | "gpu" | "disk" | "battery" | "network";

function meter(def: Def<MeterType>, label: string, withBar = false): Meter {
  const root = tile(def, `meter ${def.type}`);
  const unit = el("span", "unit");
  const value = el("div", "value", "—", unit);
  const sub = el("div", "sub");
  const bar = withBar ? el("i") : null;
  root.append(el("div", "label", def.title ?? label), value, sub);
  if (bar) root.append(el("div", "bar", bar));
  return { root, value, unit, sub, bar };
}

function show(m: Meter, value: number | null, unitText: string, sub: string, lvl: string, fill?: number): void {
  m.root.classList.toggle("empty", value === null);
  m.value.firstChild!.textContent = value === null ? "—" : String(Math.round(value));
  setText(m.unit, value === null ? "" : unitText);
  setText(m.sub, sub);
  m.root.dataset.level = lvl;
  if (m.bar) m.bar.style.width = `${Math.max(0, Math.min(100, fill ?? value ?? 0))}%`;
}

const SPARK_POINTS = 60;

/** The last minute as a line along the bottom of a tile. `floor` is the smallest full-height value. */
function sparkline(root: HTMLElement, floor: number): (value: number) => void {
  const svg = svgEl("svg", { class: "spark", viewBox: `0 0 ${SPARK_POINTS - 1} 100`, preserveAspectRatio: "none" });
  const area = svgEl("polygon");
  const line = svgEl("polyline");
  svg.append(area, line);
  root.prepend(svg);
  const history: number[] = [];
  return (value) => {
    history.push(value);
    if (history.length > SPARK_POINTS) history.shift();
    const top = Math.max(floor, ...history);
    const offset = SPARK_POINTS - history.length;
    const pts = history.map((v, i) => `${i + offset},${100 - Math.max(2, (v / top) * 96)}`).join(" ");
    line.setAttribute("points", pts);
    area.setAttribute("points", `${offset},100 ${pts} ${SPARK_POINTS - 1},100`);
  };
}

/** Time parts that don't jump about: "8:41", "07", "PM". */
function timeParts(now: Date, clock24h: boolean): { main: string; seconds: string; ampm: string } {
  const parts = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: !clock24h }).formatToParts(now);
  return {
    main: parts.filter((p) => p.type !== "dayPeriod").map((p) => p.value).join("").trim(),
    seconds: String(now.getSeconds()).padStart(2, "0"),
    ampm: parts.find((p) => p.type === "dayPeriod")?.value.toUpperCase() ?? "",
  };
}

export function clockWidget(def: Def<"clock">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "clock bare");
  const time = el("span", "time-main");
  const seconds = el("span", "time-sec");
  const ampm = el("span", "time-ampm");
  const date = el("div", "date");
  const pc = el("div", "clock-pc", el("i", "conn-dot"), el("span", "", ctx.host));
  root.append(pc, el("div", "time", time, el("span", "time-side", def.seconds ? seconds : null, ampm)), date);

  const tick = () => {
    const now = new Date();
    const t = timeParts(now, ctx.settings.clock24h);
    setText(time, t.main);
    setText(seconds, t.seconds);
    setText(ampm, t.ampm);
    setText(date, now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }));
  };
  tick();
  ctx.every(1000, tick);
  return root;
}

export function cpuWidget(def: Def<"cpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "CPU");
  const spark = sparkline(m.root, 100);
  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data", "ok");
    spark(s.cpu);
    show(m, s.cpu, "%", `${s.cores.length} threads`, level(s.cpu, 80, 95));
  });
  return m.root;
}

export function ramWidget(def: Def<"ram">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Memory");
  const spark = sparkline(m.root, 100);
  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data", "ok");
    const pct = percentOf(s.ramUsed, s.ramTotal);
    spark(pct);
    show(m, pct, "%", `${bytes(s.ramUsed)} of ${bytes(s.ramTotal, 0)}`, level(pct, 80, 92));
  });
  return m.root;
}

export function gpuWidget(def: Def<"gpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "GPU");
  const spark = sparkline(m.root, 100);
  ctx.sub("gpu", (g) => {
    if (!g) return show(m, null, "%", "No GPU data", "ok");
    spark(g.util);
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
    if (!disk) return show(m, null, "%", "No data", "ok");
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
  const spark = sparkline(m.root, 100_000);
  ctx.sub("net", (n) => {
    m.root.classList.toggle("empty", !n);
    if (n) spark(n.rx + n.tx);
    const [num = "—", unit = ""] = n ? rate(n.rx).split(" ") : [];
    m.value.firstChild!.textContent = num;
    setText(m.unit, unit);
    setText(m.sub, n ? `Sending ${rate(n.tx)}` : "No data");
  });
  return m.root;
}
