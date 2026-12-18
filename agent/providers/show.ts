// What viewers see: builds the OBS scenes, switches between them, places the camera, and lets Auto follow CS2.
// Owns the "show" and "preview" topics.

import { mkdirSync } from "node:fs";
import { AWAY_VIEWS, type ActionDef, type CameraSize, type CameraSpot, type Deck, type GameFit, type ShowView } from "../../shared/deck.ts";
import type { OverlayData, ShowState } from "../../shared/protocol.ts";
import { createLogger, errorMessage } from "../log.ts";
import type { ObsCall } from "../obs/client.ts";
import { Cs2Link } from "../show/cs2.ts";
import { Director, autoReason, wantedView } from "../show/director.ts";
import { DEFAULT_CAMERA, cameraRect, cameraTransform, describeRect, gameTransform, rectOf, type Canvas, type Rect } from "../show/geometry.ts";
import type { LocalStore } from "../show/local.ts";
import { listPictures } from "../show/overlay.ts";
import {
  CAMERA_SOURCE,
  GAME_SOURCE,
  SCENES,
  buildScenes,
  canvasSize,
  missingViews,
  refreshOverlays,
  sceneItems,
  viewOfScene,
  type OverlayPage,
  type SetupResult,
} from "../show/scenes.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("show");
const TICK_MS = 500;
const PREVIEW_EVERY_MS = 1000;
/** A phone looking at the preview says so every few seconds; after this long without word it stops. */
const PREVIEW_HOLD_MS = 7000;

export type ShowAction = Extract<ActionDef, { type: "show" }>;
export interface ShowControl {
  run(def: ShowAction): Promise<void>;
}

/** OBS as the show sees it: requests, plus what happens there. */
export interface ObsLink {
  readonly connected: boolean;
  readonly call: ObsCall;
  listen(listener: ObsListener): void;
}
export interface ObsListener {
  /** Connected, and the first state is in. */
  ready(): void;
  event(type: string, data: Record<string, unknown>): void;
  gone(): void;
}

export interface ShowOptions {
  store: StateStore;
  obs: ObsLink;
  local: LocalStore;
  deck: () => Pick<Deck, "show" | "chat">;
  overlayUrl: (page: OverlayPage) => string;
  /** Your own BRB pictures. */
  picturesDir: string;
  openFolder: (path: string) => Promise<void>;
  /** CS2 on this PC: whether it is linked, and linking it. Null where CS2 can't be. */
  cs2: { linked(): boolean; link(): { linked: boolean; changed: boolean }; token: string } | null;
  title: () => string;
  now?: () => number;
}

export class ShowProvider implements Provider, ShowControl {
  readonly name = "show";
  #o: ShowOptions;
  #now: () => number;
  #timer: NodeJS.Timeout | null = null;
  #director = new Director();
  #cs2: Cs2Link;
  #linked = false;

  #view: ShowView | null = null;
  #since = 0;
  #missing: ShowView[] = [];
  #canvas: Canvas = { width: 1920, height: 1080 };
  #camera: { on: boolean; rect: Rect; itemId: number } | null = null;
  #fit: GameFit | null = null;
  #busy = false;
  #note: ShowState["note"] = null;
  #switching = false;
  #lastAutoError = "";

  #previewUntil = 0;
  #previewTimer: NodeJS.Timeout | null = null;
  #previewBusy = false;
  #refreshTimer: NodeJS.Timeout | null = null;
  #onOverlay: () => void = () => {};

  constructor(opts: ShowOptions) {
    this.#o = opts;
    this.#now = opts.now ?? Date.now;
    this.#cs2 = new Cs2Link(this.#now);
    opts.obs.listen({
      ready: () => void this.#onReady(),
      event: (type, data) => this.#onEvent(type, data),
      gone: () => {
        this.#stopPreview();
        this.#publish();
      },
    });
  }

  start(): void {
    if (this.#timer) return;
    this.#linked = this.#o.cs2?.linked() ?? false;
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#publish();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#stopPreview();
  }

  status(): string {
    if (!this.#timer) return "stopped";
    return `${this.#view ?? "no DeskDeck scene"}, auto ${this.#o.local.data.auto ? "on" : "off"}, CS2 ${this.#cs2.current.status}`;
  }

  onOverlay(listener: () => void): void {
    this.#onOverlay = listener;
  }

  overlay(): OverlayData {
    const { show, chat } = this.#o.deck();
    const r = this.#camera?.on ? this.#camera.rect : null;
    const { width, height } = this.#canvas;
    return {
      view: this.#view,
      since: this.#since,
      startMinutes: show.startMinutes,
      name: show.name || chat.twitch,
      title: this.#o.title(),
      twitch: chat.twitch,
      youtube: chat.youtube.startsWith("@") ? chat.youtube : "",
      camera: r ? { x: r.x / width, y: r.y / height, w: r.w / width, h: r.h / height } : null,
      cs2: { ...this.#cs2.current, linked: this.#linked },
      pictures: listPictures(this.#o.picturesDir),
    };
  }

  /** A message from CS2. False when it isn't ours. */
  receiveCs2(body: unknown): boolean {
    if (!this.#o.cs2 || !this.#cs2.receive(body, this.#o.cs2.token)) return false;
    if (this.#timer) this.#publish();
    return true;
  }

  /** Runs every half second: lets Auto act, and notices when CS2 goes quiet. */
  async tick(): Promise<void> {
    if (this.#o.obs.connected && !this.#busy && !this.#switching) {
      const next = this.#director.decide({
        now: this.#now(),
        auto: this.#o.local.data.auto,
        view: this.#view,
        cameraOn: this.#camera?.on ?? false,
        cs2: this.#cs2.current.status,
      });
      if (next && !this.#missing.includes(next)) {
        try {
          log.info(`auto: ${SCENES[next]} (${this.#reason()})`);
          await this.#go(next);
          this.#lastAutoError = "";
        } catch (err) {
          const message = errorMessage(err);
          if (message !== this.#lastAutoError) log.warn(`auto could not switch: ${message}`);
          this.#lastAutoError = message;
        }
      }
    }
    this.#publish();
  }

  async run(def: ShowAction): Promise<void> {
    if (def.command === "pictures") {
      mkdirSync(this.#o.picturesDir, { recursive: true });
      return this.#o.openFolder(this.#o.picturesDir);
    }
    if (!this.#o.obs.connected) throw new Error(this.#o.store.get("obs")?.error ?? "OBS is not connected");
    const { local } = this.#o;
    switch (def.command) {
      case "view": {
        const view = def.view!;
        await this.#go(view);
        // Picking a shot by hand takes over from Auto; stepping away leaves Auto as it was.
        if (!AWAY_VIEWS.includes(view)) local.set({ auto: false });
        break;
      }
      case "auto":
        local.set({ auto: true });
        await this.#go(this.#wanted());
        break;
      case "back":
        await this.#go(local.data.auto ? this.#wanted() : (local.data.previous ?? "game"));
        break;
      case "camera":
        await this.#setCamera(def);
        break;
      case "fit":
        await this.#setFit(def.fit!);
        break;
      case "setup":
        // Takes longer than a tap should wait: how it went arrives in the state.
        void this.#setup();
        return;
      case "watch":
        this.#watch();
        return;
    }
    this.#publish();
  }

  #wanted(): ShowView {
    return wantedView(this.#cs2.current.status, this.#camera?.on ?? false);
  }

  #reason(): string {
    return autoReason({ ...this.#cs2.current, linked: this.#linked }, this.#camera?.on ?? false);
  }

  // ---- switching ----

  /** Scene and mic together. Muting comes before the switch and unmuting after it, so nothing leaks. */
  async #go(view: ShowView): Promise<void> {
    if (this.#missing.includes(view)) throw new Error("Your stream scenes aren't set up yet: tap Set up my scenes first");
    const { call } = this.#o.obs;
    const { local } = this.#o;
    const from = this.#view;
    const away = AWAY_VIEWS.includes(view);
    const wasAway = from !== null && AWAY_VIEWS.includes(from);
    this.#switching = true;
    try {
      let micProblem: string | null = null;
      if (away) {
        if (!wasAway) {
          // BRB remembers a mic you had muted yourself; a fresh start always begins with it on.
          const muted = view === "brb" ? await this.#micMuted() : false;
          local.set({ micWasMuted: muted, previous: from ?? local.data.previous });
        }
        micProblem = await this.#mute(true);
      }
      await call("SetCurrentProgramScene", { sceneName: SCENES[view] });
      this.#setView(view);
      if (!away && wasAway && !local.data.micWasMuted) micProblem = await this.#mute(false);
      if (micProblem) throw new Error(micProblem);
    } finally {
      this.#switching = false;
    }
  }

  async #micMuted(): Promise<boolean> {
    const inputName = this.#o.deck().show.mic;
    return this.#o.obs
      .call<{ inputMuted: boolean }>("GetInputMute", { inputName })
      .then((r) => r.inputMuted)
      .catch(() => false);
  }

  /** Returns what went wrong, so the picture still switches when the mic can't. */
  async #mute(inputMuted: boolean): Promise<string | null> {
    const inputName = this.#o.deck().show.mic;
    try {
      await this.#o.obs.call("SetInputMute", { inputName, inputMuted });
      return null;
    } catch {
      return inputMuted
        ? `The screen changed, but your mic may still be on: OBS has no audio source called "${inputName}"`
        : `OBS has no audio source called "${inputName}"`;
    }
  }

  #setView(view: ShowView | null): void {
    if (view === this.#view) return;
    this.#view = view;
    this.#since = this.#now();
  }

  // ---- camera and game ----

  async #itemId(view: ShowView, sourceName: string): Promise<number | null> {
    return this.#o.obs
      .call<{ sceneItemId: number }>("GetSceneItemId", { sceneName: SCENES[view], sourceName })
      .then((r) => r.sceneItemId)
      .catch(() => null);
  }

  async #setCamera({ on, spot, size }: { on?: boolean; spot?: CameraSpot; size?: CameraSize }): Promise<void> {
    const { call } = this.#o.obs;
    if (!this.#camera) throw new Error("There is no camera in the Live scene yet: tap Set up my scenes first");
    if (on !== undefined) {
      // Both scenes that use it, so "off" means the camera itself is off.
      for (const view of ["game", "camera"] as const) {
        const sceneItemId = await this.#itemId(view, CAMERA_SOURCE);
        if (sceneItemId !== null) await call("SetSceneItemEnabled", { sceneName: SCENES[view], sceneItemId, sceneItemEnabled: on });
      }
      this.#camera = { ...this.#camera, on };
      if (!on && this.#view === "camera") await this.#go("game");
    }
    if (spot || size) {
      const now = describeRect(this.#camera.rect, this.#canvas);
      const rect = cameraRect(spot ?? now.spot ?? DEFAULT_CAMERA.spot, size ?? now.size ?? DEFAULT_CAMERA.size, this.#canvas);
      await call("SetSceneItemTransform", {
        sceneName: SCENES.game,
        sceneItemId: this.#camera.itemId,
        sceneItemTransform: cameraTransform(rect),
      });
      this.#camera = { ...this.#camera, rect };
    }
  }

  async #setFit(fit: GameFit): Promise<void> {
    let found = false;
    for (const view of ["game", "clean"] as const) {
      const sceneItemId = await this.#itemId(view, GAME_SOURCE);
      if (sceneItemId === null) continue;
      found = true;
      await this.#o.obs.call("SetSceneItemTransform", {
        sceneName: SCENES[view],
        sceneItemId,
        sceneItemTransform: gameTransform(fit, this.#canvas),
      });
    }
    if (!found) throw new Error("The game isn't in your scenes yet: tap Set up my scenes first");
    this.#fit = fit;
  }

  // ---- setting up ----

  async #setup(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    this.#note = null;
    this.#publish();
    try {
      const { camera, kept } = await this.build();
      const words = [
        camera ? `Scenes are ready, with ${camera}.` : "Scenes are ready, but OBS found no camera: plug one in and set up again.",
        kept.length ? `${kept.map((v) => SCENES[v]).join(" and ")} had your own sources, so I left ${kept.length > 1 ? "them" : "it"} alone.` : "",
        this.#linked && this.#cs2.current.status === "off" ? "If CS2 is open, restart it once so Auto can follow your matches." : "",
      ];
      this.#note = { ok: camera !== null, text: words.filter(Boolean).join(" ") };
    } catch (err) {
      log.warn(`setup stopped: ${errorMessage(err)}`);
      this.#note = { ok: false, text: `Setup stopped: ${errorMessage(err)}` };
    } finally {
      this.#busy = false;
      this.#publish();
    }
  }

  /** Builds what is missing in OBS and links CS2. Safe to repeat. */
  async build(): Promise<SetupResult> {
    const { call } = this.#o.obs;
    const result = await buildScenes(call, { overlayUrl: this.#o.overlayUrl, camera: this.#o.deck().show.camera });
    log.info(`scenes ready: built ${result.built.length}, left ${result.kept.length} of yours alone, camera: ${result.camera ?? "none"}`);
    const obs = this.#o.store.get("obs");
    if (!obs?.streaming && !obs?.recording) {
      const video = await call<{ fpsNumerator: number; fpsDenominator: number }>("GetVideoSettings");
      // A shooter at 30 frames a second looks like a slideshow.
      if (video.fpsNumerator / video.fpsDenominator <= 30) {
        await call("SetVideoSettings", { fpsNumerator: 60, fpsDenominator: 1 }).then(
          () => log.info("OBS now runs at 60 fps (was 30)"),
          (err) => log.warn(`could not switch OBS to 60 fps: ${errorMessage(err)}`),
        );
      }
    }
    // Lets "Clip it" work. OBS reads this when it starts, so it counts from the next time OBS is opened.
    await call("SetProfileParameter", { parameterCategory: "SimpleOutput", parameterName: "RecRB", parameterValue: "true" }).catch(() => {});
    if (this.#o.cs2) {
      try {
        const { linked, changed } = this.#o.cs2.link();
        this.#linked = linked;
        if (changed) log.info("linked CS2: it starts reporting the next time CS2 is opened");
      } catch (err) {
        log.warn(`could not write CS2's settings file: ${errorMessage(err)}`);
      }
    }
    await this.#refresh();
    return result;
  }

  // ---- keeping up with OBS ----

  async #onReady(): Promise<void> {
    try {
      await this.#refresh();
      await refreshOverlays(this.#o.obs.call, this.#o.overlayUrl);
    } catch (err) {
      log.warn(`could not read the scenes: ${errorMessage(err)}`);
    }
  }

  async #refresh(): Promise<void> {
    const { call } = this.#o.obs;
    const { currentProgramSceneName } = await call<{ currentProgramSceneName: string }>("GetSceneList");
    this.#setView(viewOfScene(currentProgramSceneName));
    this.#canvas = await canvasSize(call);
    this.#missing = await missingViews(call);
    const items = this.#missing.includes("game") ? [] : await sceneItems(call, SCENES.game);
    const transform = async (sceneItemId: number) =>
      (await call<{ sceneItemTransform: Record<string, unknown> }>("GetSceneItemTransform", { sceneName: SCENES.game, sceneItemId })).sceneItemTransform;
    const cam = items.find((i) => i.sourceName === CAMERA_SOURCE);
    this.#camera = cam ? { on: cam.sceneItemEnabled, rect: rectOf(await transform(cam.sceneItemId)), itemId: cam.sceneItemId } : null;
    const game = items.find((i) => i.sourceName === GAME_SOURCE);
    this.#fit = game ? ((await transform(game.sceneItemId)).boundsType === "OBS_BOUNDS_STRETCH" ? "stretch" : "fit") : null;
    this.#publish();
  }

  #onEvent(type: string, data: Record<string, unknown>): void {
    switch (type) {
      case "CurrentProgramSceneChanged":
        this.#setView(viewOfScene(data.sceneName as string));
        this.#publish();
        break;
      case "SceneItemTransformChanged":
        if (data.sceneName === SCENES.game && this.#camera?.itemId === data.sceneItemId) {
          this.#camera = { ...this.#camera!, rect: rectOf(data.sceneItemTransform as Record<string, unknown>) };
          this.#publish();
        }
        break;
      case "SceneItemEnableStateChanged":
        if (data.sceneName === SCENES.game && this.#camera?.itemId === data.sceneItemId) {
          this.#camera = { ...this.#camera!, on: data.sceneItemEnabled === true };
          this.#publish();
        }
        break;
      case "SceneCreated":
      case "SceneRemoved":
      case "SceneNameChanged":
      case "SceneItemCreated":
      case "SceneItemRemoved":
        if (this.#busy || this.#refreshTimer) break;
        this.#refreshTimer = setTimeout(() => {
          this.#refreshTimer = null;
          if (this.#o.obs.connected) void this.#refresh().catch(() => {});
        }, 400);
        this.#refreshTimer.unref?.();
        break;
    }
  }

  // ---- preview ----

  #watch(): void {
    this.#previewUntil = this.#now() + PREVIEW_HOLD_MS;
    if (this.#previewTimer) return;
    this.#previewTimer = setInterval(() => void this.#snap(), PREVIEW_EVERY_MS);
    void this.#snap();
  }

  async #snap(): Promise<void> {
    if (this.#now() > this.#previewUntil || !this.#o.obs.connected) return this.#stopPreview();
    if (this.#previewBusy) return;
    this.#previewBusy = true;
    try {
      const { currentProgramSceneName } = await this.#o.obs.call<{ currentProgramSceneName: string }>("GetSceneList");
      const { imageData } = await this.#o.obs.call<{ imageData: string }>("GetSourceScreenshot", {
        sourceName: currentProgramSceneName,
        imageFormat: "jpg",
        imageWidth: 640,
        imageHeight: 360,
        imageCompressionQuality: 55,
      });
      if (this.#previewTimer) this.#o.store.set("preview", { image: imageData });
    } catch {
      // the next one will do
    } finally {
      this.#previewBusy = false;
    }
  }

  #stopPreview(): void {
    if (this.#previewTimer) clearInterval(this.#previewTimer);
    this.#previewTimer = null;
    this.#o.store.set("preview", null);
  }

  #publish(): void {
    const connected = this.#o.obs.connected;
    const state: ShowState = {
      view: connected ? this.#view : null,
      since: this.#since,
      auto: this.#o.local.data.auto,
      reason: this.#reason(),
      missing: connected ? this.#missing : [],
      busy: this.#busy,
      note: this.#note,
      camera: connected && this.#camera ? { on: this.#camera.on, ...describeRect(this.#camera.rect, this.#canvas) } : null,
      fit: connected ? this.#fit : null,
      cs2: { ...this.#cs2.current, linked: this.#linked },
    };
    this.#o.store.set("show", state);
    this.#onOverlay();
  }
}
