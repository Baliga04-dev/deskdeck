// The border is the timer: a white line round the whole phone that gets shorter as the focus time passes, on every page.
// On air the red or amber frame is there instead (focus.css), because that says more.
//
// Drawn once a second at most, and only when it has moved. An animation would look the same, since it moves less than
// 2 px a second in 25 minutes, but the phone would draw 60 times a second all that time: measured, 40 times the work.

import { inFocus } from "../../shared/focus.ts";
import { eachSecond, edgeDash } from "./focus.ts";
import { svgEl } from "./icons.ts";
import type { Store } from "./store.ts";

/** Round the same corners as the frame of the tally light (styles.css). */
const WIDTH = 4;
const RADIUS = 20;

export function startEdge(store: Store): void {
  const shape = { x: String(WIDTH / 2), y: String(WIDTH / 2), rx: String(RADIUS) };
  const track = svgEl("rect", { ...shape, class: "edge-track" });
  const line = svgEl("rect", { ...shape, class: "edge-line" });
  const root = svgEl("svg", { id: "edge", "aria-hidden": "true" });
  root.append(track, line);
  document.getElementById("tally")!.after(root);

  let size = { w: 0, h: 0 };
  let drawn = "";
  const draw = eachSecond(store, root, (f, left) => {
    root.dataset.state = !inFocus(f) ? "" : f!.endsAt === null ? "paused" : "running";
    if (!inFocus(f) || !size.w) return;
    const dash = edgeDash(size.w, size.h, RADIUS, left / f!.total);
    const next = `${dash.around} ${dash.line} ${size.w} ${size.h}`;
    if (next === drawn) return;
    drawn = next;
    line.setAttribute("stroke-dasharray", `${dash.line} ${dash.around - dash.line}`);
    line.setAttribute("stroke-dashoffset", String(dash.offset));
  });
  new ResizeObserver(([e]) => {
    // Nothing while the tally light is there instead: then there is nothing to draw either.
    size = { w: Math.max(0, e!.contentRect.width - WIDTH), h: Math.max(0, e!.contentRect.height - WIDTH) };
    for (const r of [track, line]) {
      r.setAttribute("width", String(size.w));
      r.setAttribute("height", String(size.h));
    }
    draw();
  }).observe(root);
  store.subscribe("focus", draw);
}
