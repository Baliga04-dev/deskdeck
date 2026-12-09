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

function meter(def: Def<"cpu" | "ram" | "gpu" | "disk" | "battery">, label: string, withBar = true): Meter {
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

export function clockWidget(def: Def<"clock">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "clock");
  const ampm = el("span", "ampm");
  const time = el("div", "time", "", ampm);
  const date = el("div", "date");
  root.append(time, date);
  const timeText = document.createTextNode("");
  time.prepend(timeText);

  const tick = () => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      second: def.seconds ? "2-digit" : undefined,
      hour12: !ctx.settings.clock24h,
    }).formatToParts(now);
    const main = parts.filter((p) => p.type !== "dayPeriod").map((p) => p.value).join("").trim();
    timeText.textContent = main;
    setText(ampm, parts.find((p) => p.type === "dayPeriod")?.value ?? "");
    setText(date, now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }));
  };
  tick();
  ctx.every(1000, tick);
  return root;
}

const SPARK_POINTS = 60;

export function cpuWidget(def: Def<"cpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "CPU", false);
  const svg = svgEl("svg", { class: "spark", viewBox: `0 0 ${SPARK_POINTS - 1} 100`, preserveAspectRatio: "none" });
  const area = svgEl("polygon");
  const line = svgEl("polyline");
  svg.append(area, line);
  m.root.prepend(svg);
  const history: number[] = [];

  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data", "ok");
    history.push(s.cpu);
    if (history.length > SPARK_POINTS) history.shift();
    const offset = SPARK_POINTS - history.length;
    const pts = history.map((v, i) => `${i + offset},${100 - Math.max(2, v)}`).join(" ");
    line.setAttribute("points", pts);
    area.setAttribute("points", `${offset},100 ${pts} ${SPARK_POINTS - 1},100`);
    show(m, s.cpu, "%", `${s.cores.length} threads`, level(s.cpu, 70, 90));
  });
  return m.root;
}

export function ramWidget(def: Def<"ram">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Memory");
  ctx.sub("system", (s) => {
    if (!s) return show(m, null, "%", "No data", "ok");
    const pct = percentOf(s.ramUsed, s.ramTotal);
    show(m, pct, "%", `${bytes(s.ramUsed)} of ${bytes(s.ramTotal, 0)}`, level(pct, 75, 90));
  });
  return m.root;
}

export function gpuWidget(def: Def<"gpu">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "GPU");
  ctx.sub("gpu", (g) => {
    if (!g) return show(m, null, "%", "No GPU data", "ok");
    const parts = [g.temp === null ? null : `${Math.round(g.temp)}°C`, `${bytes(g.vramUsed)} / ${bytes(g.vramTotal, 0)}`];
    const lvl = g.temp !== null && g.temp >= 85 ? "hot" : g.temp !== null && g.temp >= 78 ? "warn" : level(g.util, 85, 97);
    show(m, g.util, "%", parts.filter(Boolean).join(" · "), lvl);
  });
  return m.root;
}

export function diskWidget(def: Def<"disk">, ctx: WidgetContext): HTMLElement {
  const m = meter(def, "Disk");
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
  const m = meter(def, "Battery");
  ctx.sub("battery", (b) => {
    if (!b) return show(m, null, "%", "No battery", "ok");
    const lvl = b.charging ? "ok" : b.percent <= 15 ? "hot" : b.percent <= 30 ? "warn" : "ok";
    show(m, b.percent, "%", b.charging ? "Charging" : "On battery", lvl);
  });
  return m.root;
}

export function networkWidget(def: Def<"network">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "network");
  const down = el("span", "num", "—");
  const up = el("span", "num", "—");
  root.append(
    el("div", "label", def.title ?? "Network"),
    el("div", "rows", el("div", "row down", el("span", "arrow", "↓"), down), el("div", "row up", el("span", "arrow", "↑"), up)),
  );
  ctx.sub("net", (n) => {
    setText(down, n ? rate(n.rx) : "—");
    setText(up, n ? rate(n.tx) : "—");
  });
  return root;
}
