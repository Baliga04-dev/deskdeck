// The OBS scenes DeskDeck builds, and the builder. Building is safe to repeat: it only adds what is
// missing, and a scene that already holds your own sources is left exactly as it is.

import { SHOW_VIEWS, type CameraSize, type CameraSpot, type ShowView } from "../../shared/deck.ts";
import type { ObsCall } from "../obs/client.ts";
import {
  DEFAULT_CAMERA,
  cameraRect,
  cameraTransform,
  coverTransform,
  fullCameraTransform,
  gameTransform,
  type Canvas,
  type ItemTransform,
} from "./geometry.ts";

export const SCENES: Record<ShowView, string> = {
  starting: "Starting Soon",
  game: "Live",
  clean: "Game",
  camera: "Camera",
  brb: "BRB",
  ending: "Ending",
};

export const CAMERA_SOURCE = "Webcam";
export const GAME_SOURCE = "CS2";
const BACKGROUND = "DeskDeck background";

/** The stream's own screens: pages DeskDeck serves to OBS's browser source on this PC. */
export const OVERLAYS = {
  starting: "DeskDeck starting",
  frame: "DeskDeck camera frame",
  camera: "DeskDeck name tag",
  brb: "DeskDeck BRB",
  ending: "DeskDeck ending",
} as const;
export type OverlayPage = keyof typeof OVERLAYS;

export function viewOfScene(scene: string | null): ShowView | null {
  return SHOW_VIEWS.find((v) => SCENES[v] === scene) ?? null;
}

interface SourceSpec {
  name: string;
  kind: string;
  settings: Record<string, unknown>;
}

/**
 * CS2 is recorded by its window: OBS's game capture can't hook it. The exe decides the match, so a changed
 * window title doesn't matter, and nothing but the game's own window can ever end up on stream.
 */
const CS2_WINDOW = { window: "Counter-Strike 2:SDL_app:cs2.exe", method: 2, priority: 2, cursor: false, client_area: true };

export function sourceSpecs(canvas: Canvas, overlayUrl: (page: OverlayPage) => string): Record<string, SourceSpec> {
  const specs: SourceSpec[] = [
    // ABGR. Under every screen, so a page that can't load shows a plain background instead of a hole.
    { name: BACKGROUND, kind: "color_source_v3", settings: { color: 0xff0f0b08, width: canvas.width, height: canvas.height } },
    { name: GAME_SOURCE, kind: "window_capture", settings: CS2_WINDOW },
    // The camera lets go of the hardware whenever no scene on screen uses it: its light goes out on BRB.
    { name: CAMERA_SOURCE, kind: "dshow_input", settings: { deactivate_when_not_showing: true } },
    ...(Object.keys(OVERLAYS) as OverlayPage[]).map((page) => ({
      name: OVERLAYS[page],
      kind: "browser_source",
      settings: { url: overlayUrl(page), width: canvas.width, height: canvas.height, fps_custom: true, fps: 30, shutdown: true, restart_when_active: true },
    })),
  ];
  return Object.fromEntries(specs.map((s) => [s.name, s]));
}

interface ItemPlan {
  source: string;
  transform: ItemTransform;
}

/** What each scene holds, bottom layer first. */
export function scenePlan(canvas: Canvas, camera: { spot: CameraSpot; size: CameraSize } = DEFAULT_CAMERA): Record<ShowView, ItemPlan[]> {
  const cover = (source: string): ItemPlan => ({ source, transform: coverTransform(canvas) });
  const game: ItemPlan = { source: GAME_SOURCE, transform: gameTransform("fit", canvas) };
  return {
    starting: [cover(BACKGROUND), cover(OVERLAYS.starting)],
    game: [
      cover(BACKGROUND),
      game,
      { source: CAMERA_SOURCE, transform: cameraTransform(cameraRect(camera.spot, camera.size, canvas)) },
      cover(OVERLAYS.frame),
    ],
    clean: [cover(BACKGROUND), game],
    camera: [cover(BACKGROUND), { source: CAMERA_SOURCE, transform: fullCameraTransform(canvas) }, cover(OVERLAYS.camera)],
    brb: [cover(BACKGROUND), cover(OVERLAYS.brb)],
    ending: [cover(BACKGROUND), cover(OVERLAYS.ending)],
  };
}

export interface SceneItem {
  sceneItemId: number;
  sourceName: string;
  sceneItemEnabled: boolean;
}

export async function sceneNames(call: ObsCall): Promise<string[]> {
  const { scenes } = await call<{ scenes: { sceneName: string }[] }>("GetSceneList");
  return scenes.map((s) => s.sceneName);
}

export async function sceneItems(call: ObsCall, sceneName: string): Promise<SceneItem[]> {
  const { sceneItems } = await call<{ sceneItems: SceneItem[] }>("GetSceneItemList", { sceneName });
  return sceneItems;
}

/** Views that would stream black: their scene doesn't exist or has nothing in it. */
export async function missingViews(call: ObsCall): Promise<ShowView[]> {
  const names = new Set(await sceneNames(call));
  const missing: ShowView[] = [];
  for (const view of SHOW_VIEWS) {
    if (!names.has(SCENES[view]) || (await sceneItems(call, SCENES[view])).length === 0) missing.push(view);
  }
  return missing;
}

export async function canvasSize(call: ObsCall): Promise<Canvas> {
  const v = await call<{ baseWidth: number; baseHeight: number }>("GetVideoSettings");
  return { width: v.baseWidth, height: v.baseHeight };
}

export interface SetupResult {
  built: ShowView[];
  /** Scenes left alone because they already hold the user's own sources. */
  kept: ShowView[];
  /** The camera in use, or null when none was found. */
  camera: string | null;
}

interface DeviceItem {
  itemName: string;
  itemValue: string;
  itemEnabled: boolean;
}

/** The wanted camera, else the first real one: OBS's own virtual camera would film itself. */
export function pickCamera(devices: DeviceItem[], wanted: string): DeviceItem | null {
  const real = devices.filter((d) => d.itemValue && !/virtual/i.test(d.itemName));
  if (wanted) {
    const named = devices.find((d) => d.itemName.toLowerCase().includes(wanted.toLowerCase()));
    if (named) return named;
  }
  return real[0] ?? null;
}

async function setupCamera(call: ObsCall, wanted: string): Promise<string | null> {
  const current = await call<{ inputSettings: Record<string, unknown> }>("GetInputSettings", { inputName: CAMERA_SOURCE });
  const { propertyItems } = await call<{ propertyItems: DeviceItem[] }>("GetInputPropertiesListPropertyItems", {
    inputName: CAMERA_SOURCE,
    propertyName: "video_device_id",
  }).catch(() => ({ propertyItems: [] as DeviceItem[] }));
  const chosen = propertyItems.find((d) => d.itemValue === current.inputSettings.video_device_id);
  if (chosen && !wanted) return chosen.itemName; // already set, maybe by hand
  const device = pickCamera(propertyItems, wanted);
  if (!device) return null;
  await call("SetInputSettings", { inputName: CAMERA_SOURCE, inputSettings: { video_device_id: device.itemValue }, overlay: true });
  return device.itemName;
}

export interface SetupOptions {
  overlayUrl: (page: OverlayPage) => string;
  /** Camera name to prefer, "" for the first one. */
  camera: string;
}

export async function buildScenes(call: ObsCall, opts: SetupOptions): Promise<SetupResult> {
  const canvas = await canvasSize(call);
  const specs = sourceSpecs(canvas, opts.overlayUrl);
  const plan = scenePlan(canvas);
  const existing = new Set(await sceneNames(call));
  const { inputs } = await call<{ inputs: { inputName: string; unversionedInputKind?: string; inputKind: string }[] }>("GetInputList");
  const kinds = new Map(inputs.map((i) => [i.inputName, i.unversionedInputKind ?? i.inputKind]));
  const result: SetupResult = { built: [], kept: [], camera: null };

  for (const view of SHOW_VIEWS) {
    const sceneName = SCENES[view];
    if (!existing.has(sceneName)) await call("CreateScene", { sceneName });
    const items = existing.has(sceneName) ? await sceneItems(call, sceneName) : [];
    const have = new Set(items.map((i) => i.sourceName));
    // Any source that isn't ours means the scene is the user's own work.
    if (items.some((i) => !specs[i.sourceName])) {
      result.kept.push(view);
      continue;
    }
    for (const { source, transform } of plan[view]) {
      if (have.has(source)) continue;
      const spec = specs[source]!;
      const kind = kinds.get(source);
      let sceneItemId: number;
      if (kind === undefined) {
        ({ sceneItemId } = await call<{ sceneItemId: number }>("CreateInput", {
          sceneName,
          inputName: source,
          inputKind: spec.kind,
          inputSettings: spec.settings,
          sceneItemEnabled: true,
        }));
        kinds.set(source, spec.kind);
      } else {
        // Versioned kinds (color_source_v3) list their plain name (color_source): compare loosely.
        if (!spec.kind.startsWith(kind.replace(/_v\d+$/, ""))) {
          throw new Error(`OBS already has a source named "${source}" of another kind: rename it in OBS, then try again`);
        }
        ({ sceneItemId } = await call<{ sceneItemId: number }>("CreateSceneItem", { sceneName, sourceName: source, sceneItemEnabled: true }));
      }
      await call("SetSceneItemTransform", { sceneName, sceneItemId, sceneItemTransform: transform });
    }
    result.built.push(view);
  }
  if (kinds.has(CAMERA_SOURCE)) result.camera = await setupCamera(call, opts.camera);
  return result;
}

/** Points our browser sources at this DeskDeck and reloads them: they go blank if OBS started first. */
export async function refreshOverlays(call: ObsCall, overlayUrl: (page: OverlayPage) => string): Promise<void> {
  for (const page of Object.keys(OVERLAYS) as OverlayPage[]) {
    const inputName = OVERLAYS[page];
    const current = await call<{ inputSettings: { url?: string } }>("GetInputSettings", { inputName }).catch(() => null);
    if (!current) continue;
    if (current.inputSettings.url !== overlayUrl(page)) {
      await call("SetInputSettings", { inputName, inputSettings: { url: overlayUrl(page) }, overlay: true });
    }
    await call("PressInputPropertiesButton", { inputName, propertyName: "refreshnocache" }).catch(() => {});
  }
}
