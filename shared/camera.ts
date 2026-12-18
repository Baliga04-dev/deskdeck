// Where the camera sits over the game, shared by the scene builder (OBS pixels) and the phone's camera screen.
// The four spots stay clear of CS2's radar (top left), kill feed (top right), health (bottom left) and
// weapons (bottom right).

import type { CameraSize, CameraSpot } from "./deck.ts";

export interface Canvas {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Width of the camera as a share of the stream's width. */
const SIZE_SHARE: Record<CameraSize, number> = { s: 0.17, m: 0.22, l: 0.28 };
const MARGIN = 0.0125;
const TOP = 0.34;
const LOW_BOTTOM = 0.86;

export function cameraRect(spot: CameraSpot, size: CameraSize, canvas: Canvas): Rect {
  const w = Math.round(canvas.width * SIZE_SHARE[size]);
  const h = Math.round((w * 9) / 16);
  const margin = Math.round(canvas.width * MARGIN);
  const x = spot === "left" || spot === "leftLow" ? margin : canvas.width - margin - w;
  const y = spot === "left" || spot === "right" ? Math.round(canvas.height * TOP) : Math.round(canvas.height * LOW_BOTTOM) - h;
  return { x, y, w, h };
}
