// The recap as a picture to post: 1600 × 900, drawn on the phone with the same shapes as the page.

import type { RecapState } from "../../shared/protocol.ts";
import { headline, recapLine } from "../../shared/recap.ts";
import { chart, type ChartOptions, type Style, type Tone } from "./recap-chart.ts";

const WIDTH = 1600;
const HEIGHT = 900;
const MARGIN = 104;
const SCALE = 1.9;

/** The same colours as in styles.css and recap.css; a canvas can't read those. */
const COLOURS: Record<Tone, string> = {
  won: "#f1f2f4",
  lost: "#6d727b",
  open: "#3c4047",
  break: "#ffb224",
  chat: "#6d727b",
  quiet: "#a8acb4",
  track: "#2a2d32",
};
const WEIGHTS: Record<Style, number> = { map: 600, score: 400, time: 500 };
const FAMILY = "Saira, system-ui, sans-serif";

const pen = document.createElement("canvas").getContext("2d")!;

/** Widths in the panel's own font. Right once that font is there: see document.fonts. */
export const measure: ChartOptions["measure"] = (text, style, size) => {
  pen.font = `${WEIGHTS[style]} ${size}px ${FAMILY}`;
  return pen.measureText(text).width;
};

/** The largest size up to `size` at which the words fit. */
function fitted(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, width: number): void {
  ctx.font = `${weight} ${size}px ${FAMILY}`;
  const wide = ctx.measureText(text).width;
  if (wide > width) ctx.font = `${weight} ${Math.floor((size * width) / wide)}px ${FAMILY}`;
}

export async function recapPicture(r: RecapState, clock: ChartOptions["clock"], mark: string): Promise<Blob> {
  // A canvas doesn't wait for a font, it draws with another one.
  await Promise.all([300, 400, 500, 600].map((w) => document.fonts.load(`${w} 40px Saira`)));
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d")!;
  const inner = WIDTH - 2 * MARGIN;

  // The deck's dark with its one light from the upper left.
  ctx.fillStyle = "#07080a";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.translate(WIDTH * 0.12, -HEIGHT * 0.18);
  ctx.scale(WIDTH * 0.95, HEIGHT * 1.3);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.72);
  light.addColorStop(0, "rgba(174, 182, 196, 0.17)");
  light.addColorStop(1, "rgba(174, 182, 196, 0)");
  ctx.fillStyle = light;
  ctx.fillRect(-2, -2, 4, 4);
  ctx.restore();

  const day = new Date(r.startedAt).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = COLOURS.quiet;
  ctx.font = `500 32px ${FAMILY}`;
  ctx.textAlign = r.name ? "right" : "left";
  ctx.fillText(day.replace(",", ""), r.name ? WIDTH - MARGIN : MARGIN, 128);
  if (r.name) {
    const left = inner - ctx.measureText(day).width - 40;
    ctx.textAlign = "left";
    ctx.fillStyle = COLOURS.won;
    fitted(ctx, r.name, 600, 36, left);
    ctx.fillText(r.name, MARGIN, 128);
  }

  ctx.textAlign = "left";
  ctx.fillStyle = COLOURS.won;
  fitted(ctx, headline(r), 300, 148, inner);
  ctx.fillText(headline(r), MARGIN - 6, 300);
  ctx.fillStyle = COLOURS.quiet;
  fitted(ctx, recapLine(r), 500, 38, inner);
  ctx.fillText(recapLine(r), MARGIN, 368);

  const top = 440;
  ctx.translate(MARGIN, top);
  for (const s of chart(r, { width: inner, height: HEIGHT - top - 88, scale: SCALE, measure, clock })) {
    if (s.kind === "text") {
      ctx.fillStyle = COLOURS[s.tone];
      ctx.font = `${WEIGHTS[s.style]} ${s.size}px ${FAMILY}`;
      ctx.textAlign = s.anchor === "middle" ? "center" : s.anchor === "end" ? "right" : "left";
      ctx.fillText(s.text, s.x, s.y);
    } else if (s.kind === "box") {
      ctx.fillStyle = COLOURS[s.tone];
      ctx.beginPath();
      // Older browsers have square corners.
      if (ctx.roundRect) ctx.roundRect(s.x, s.y, s.w, s.h, s.r);
      else ctx.rect(s.x, s.y, s.w, s.h);
      ctx.fill();
    } else {
      ctx.save();
      ctx.fillStyle = COLOURS.won;
      ctx.translate(s.x - s.size / 2, s.y - s.size / 2);
      ctx.scale(s.size / 24, s.size / 24);
      ctx.fill(new Path2D(mark));
      ctx.restore();
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("This phone couldn't draw the picture"))), "image/png"));
}
