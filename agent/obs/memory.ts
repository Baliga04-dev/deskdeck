// An OBS that lives in memory: the demo's stream, and the tests' stand-in for the real thing.
// It answers the handful of requests DeskDeck's scene code makes, and sends the same events.

import { ObsRequestError, type ObsCall } from "./client.ts";

interface Item {
  sceneItemId: number;
  sourceName: string;
  sceneItemEnabled: boolean;
  transform: Record<string, unknown>;
}

type Data = Record<string, unknown>;
type Listener = (type: string, data: Data) => void;

export class MemoryObs {
  scenes = new Map<string, Item[]>();
  inputs = new Map<string, { kind: string; settings: Data; muted: boolean }>();
  program = "";
  cameras = [{ itemName: "Integrated Camera", itemValue: "cam-1", itemEnabled: true }];
  video = { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 };
  profile: Record<string, string> = {};
  /** Every request, for tests. */
  log: { type: string; data: Data }[] = [];
  screenshot: () => string = () => "data:image/jpeg;base64,";
  #nextId = 1;
  #listeners = new Set<Listener>();

  onEvent(listener: Listener): void {
    this.#listeners.add(listener);
  }

  #emit(type: string, data: Data): void {
    for (const l of this.#listeners) l(type, data);
  }

  #scene(type: string, name: unknown): Item[] {
    const items = this.scenes.get(name as string);
    if (!items) throw new ObsRequestError(type, 600, `No source was found by the name of \`${String(name)}\``);
    return items;
  }

  #input(type: string, name: unknown) {
    const input = this.inputs.get(name as string);
    if (!input) throw new ObsRequestError(type, 600, `No source was found by the name of \`${String(name)}\``);
    return input;
  }

  #add(sceneName: string, sourceName: string, enabled: boolean): { sceneItemId: number } {
    const item: Item = { sceneItemId: this.#nextId++, sourceName, sceneItemEnabled: enabled, transform: {} };
    this.#scene("CreateSceneItem", sceneName).push(item);
    return { sceneItemId: item.sceneItemId };
  }

  call: ObsCall = async <T>(type: string, d: Data = {}): Promise<T> => {
    this.log.push({ type, data: d });
    return this.#answer(type, d) as T;
  };

  #answer(type: string, d: Data): unknown {
    switch (type) {
      case "GetSceneList":
        return {
          currentProgramSceneName: this.program,
          scenes: [...this.scenes.keys()].map((sceneName, i, all) => ({ sceneName, sceneIndex: all.length - 1 - i })),
        };
      case "CreateScene":
        this.scenes.set(d.sceneName as string, []);
        this.#emit("SceneCreated", { sceneName: d.sceneName });
        return {};
      case "GetSceneItemList":
        return { sceneItems: this.#scene(type, d.sceneName).map(({ transform, ...i }) => ({ ...i, sceneItemTransform: transform })) };
      case "GetInputList":
        return { inputs: [...this.inputs].map(([inputName, i]) => ({ inputName, inputKind: i.kind, unversionedInputKind: i.kind.replace(/_v\d+$/, "") })) };
      case "CreateInput":
        if (this.inputs.has(d.inputName as string)) throw new ObsRequestError(type, 601, "already exists");
        this.inputs.set(d.inputName as string, { kind: d.inputKind as string, settings: { ...(d.inputSettings as Data) }, muted: false });
        return this.#add(d.sceneName as string, d.inputName as string, d.sceneItemEnabled !== false);
      case "CreateSceneItem":
        this.#input(type, d.sourceName);
        return this.#add(d.sceneName as string, d.sourceName as string, d.sceneItemEnabled !== false);
      case "GetSceneItemId": {
        const found = this.#scene(type, d.sceneName).find((i) => i.sourceName === d.sourceName);
        if (!found) throw new ObsRequestError(type, 600, "No scene items were found");
        return { sceneItemId: found.sceneItemId };
      }
      case "GetSceneItemTransform":
        return { sceneItemTransform: this.#scene(type, d.sceneName).find((i) => i.sceneItemId === d.sceneItemId)?.transform ?? {} };
      case "SetSceneItemTransform": {
        const item = this.#scene(type, d.sceneName).find((i) => i.sceneItemId === d.sceneItemId);
        if (item) Object.assign(item.transform, d.sceneItemTransform);
        this.#emit("SceneItemTransformChanged", { sceneName: d.sceneName, sceneItemId: d.sceneItemId, sceneItemTransform: item?.transform });
        return {};
      }
      case "SetSceneItemEnabled": {
        const item = this.#scene(type, d.sceneName).find((i) => i.sceneItemId === d.sceneItemId);
        if (item) item.sceneItemEnabled = d.sceneItemEnabled === true;
        this.#emit("SceneItemEnableStateChanged", { ...d });
        return {};
      }
      case "GetInputSettings":
        return { inputSettings: this.#input(type, d.inputName).settings, inputKind: this.#input(type, d.inputName).kind };
      case "SetInputSettings":
        Object.assign(this.#input(type, d.inputName).settings, d.inputSettings);
        return {};
      case "GetInputPropertiesListPropertyItems":
        return { propertyItems: this.cameras };
      case "GetInputMute":
        return { inputMuted: this.#input(type, d.inputName).muted };
      case "SetInputMute":
        this.#input(type, d.inputName).muted = d.inputMuted === true;
        this.#emit("InputMuteStateChanged", { ...d });
        return {};
      case "SetCurrentProgramScene":
        this.#scene(type, d.sceneName);
        this.program = d.sceneName as string;
        this.#emit("CurrentProgramSceneChanged", { sceneName: this.program });
        return {};
      case "GetVideoSettings":
        return { ...this.video };
      case "SetVideoSettings":
        Object.assign(this.video, d);
        return {};
      case "GetProfileParameter":
        return { parameterValue: this.profile[d.parameterName as string] ?? null };
      case "SetProfileParameter":
        this.profile[d.parameterName as string] = d.parameterValue as string;
        return {};
      case "GetRecordDirectory":
        return { recordDirectory: "C:/Users/Demo/Videos" };
      case "GetSourceScreenshot":
        return { imageData: this.screenshot() };
      case "PressInputPropertiesButton":
        return {};
      default:
        throw new ObsRequestError(type, 204, "not supported by the in-memory OBS");
    }
  }
}
