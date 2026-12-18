// The camera and game layout as OBS scene item transforms.

import { cameraRect, type Canvas, type Rect } from "../../shared/camera.ts";
import { CAMERA_SIZES, CAMERA_SPOTS, type CameraSize, type CameraSpot, type GameFit } from "../../shared/deck.ts";

export { cameraRect, type Canvas, type Rect };

export const DEFAULT_CAMERA: { spot: CameraSpot; size: CameraSize } = { spot: "left", size: "m" };

/** Which spot and size a rectangle is, or nulls when someone dragged the camera by hand in OBS. */
export function describeRect(rect: Rect, canvas: Canvas): { spot: CameraSpot | null; size: CameraSize | null } {
  const near = (a: number, b: number) => Math.abs(a - b) <= 3;
  const size = CAMERA_SIZES.find((s) => near(cameraRect("left", s, canvas).w, rect.w)) ?? null;
  if (!size) return { spot: null, size: null };
  const spot = CAMERA_SPOTS.find((p) => {
    const r = cameraRect(p, size, canvas);
    return near(r.x, rect.x) && near(r.y, rect.y);
  });
  return { spot: spot ?? null, size };
}

const TOP_LEFT = 5; // OBS_ALIGN_LEFT | OBS_ALIGN_TOP
const CENTER = 0;

export interface ItemTransform {
  positionX: number;
  positionY: number;
  alignment: number;
  rotation: number;
  boundsType: string;
  boundsAlignment: number;
  boundsWidth: number;
  boundsHeight: number;
  cropToBounds?: boolean;
}

function boxed(rect: Rect, boundsType: string, crop = false): ItemTransform {
  return {
    positionX: rect.x,
    positionY: rect.y,
    alignment: TOP_LEFT,
    rotation: 0,
    boundsType,
    boundsAlignment: CENTER,
    boundsWidth: rect.w,
    boundsHeight: rect.h,
    cropToBounds: crop,
  };
}

const full = (canvas: Canvas): Rect => ({ x: 0, y: 0, w: canvas.width, h: canvas.height });

/** Fills its box and trims what sticks out, so a 4:3 webcam doesn't leave bars. */
export const cameraTransform = (rect: Rect) => boxed(rect, "OBS_BOUNDS_SCALE_OUTER", true);
export const fullCameraTransform = (canvas: Canvas) => cameraTransform(full(canvas));
export const coverTransform = (canvas: Canvas) => boxed(full(canvas), "OBS_BOUNDS_STRETCH");
export const gameTransform = (fit: GameFit, canvas: Canvas) =>
  boxed(full(canvas), fit === "stretch" ? "OBS_BOUNDS_STRETCH" : "OBS_BOUNDS_SCALE_INNER");

/** Reads a transform back, whatever way the item was sized. */
export function rectOf(t: Record<string, unknown>): Rect {
  const num = (key: string) => (typeof t[key] === "number" ? (t[key] as number) : 0);
  const bounded = typeof t.boundsType === "string" && t.boundsType !== "OBS_BOUNDS_NONE";
  return {
    x: Math.round(num("positionX")),
    y: Math.round(num("positionY")),
    w: Math.round(bounded ? num("boundsWidth") : num("width")),
    h: Math.round(bounded ? num("boundsHeight") : num("height")),
  };
}
