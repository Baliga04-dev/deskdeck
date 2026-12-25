// Widget registry: the "type" in deck.jsonc → the function that builds it.
// To add a widget: write a factory, add it here, add the type to WIDGET_TYPES in shared/deck.ts.

import type { WidgetDef, WidgetType } from "../../../shared/deck.ts";
import { agentsWidget } from "./agents.ts";
import { buttonWidget, spacerWidget } from "./button.ts";
import { streamChatWidget } from "./chat.ts";
import type { WidgetContext, WidgetFactory } from "./context.ts";
import { doorWidget } from "./door.ts";
import { streamKitWidget } from "./kit.ts";
import { mediaWidget, volumeWidget } from "./media.ts";
import { appMixerWidget } from "./mixer.ts";
import { nowWidget } from "./now.ts";
import { obsMuteWidget, obsScenesWidget, obsStatusWidget } from "./obs.ts";
import { powerWidget } from "./power.ts";
import { streamRecapWidget } from "./recap.ts";
import { showCameraWidget, showKeysWidget, showPreviewWidget, showQuickWidget } from "./show.ts";
import { obsLiveWidget, obsMixerWidget, obsMomentsWidget } from "./stream.ts";
import { batteryWidget, clockWidget, cpuWidget, diskWidget, gpuWidget, networkWidget, ramWidget } from "./stats.ts";
import { usageWidget } from "./usage.ts";

const registry: { [T in WidgetType]: WidgetFactory<T> } = {
  clock: clockWidget,
  cpu: cpuWidget,
  ram: ramWidget,
  gpu: gpuWidget,
  network: networkWidget,
  disk: diskWidget,
  battery: batteryWidget,
  media: mediaWidget,
  volume: volumeWidget,
  button: buttonWidget,
  "obs-status": obsStatusWidget,
  "obs-scenes": obsScenesWidget,
  "obs-mute": obsMuteWidget,
  "obs-live": obsLiveWidget,
  "obs-moments": obsMomentsWidget,
  "obs-mixer": obsMixerWidget,
  "stream-chat": streamChatWidget,
  power: powerWidget,
  now: nowWidget,
  door: doorWidget,
  "show-preview": showPreviewWidget,
  "show-keys": showKeysWidget,
  "show-quick": showQuickWidget,
  "show-camera": showCameraWidget,
  "stream-kit": streamKitWidget,
  agents: agentsWidget,
  usage: usageWidget,
  "app-mixer": appMixerWidget,
  "stream-recap": streamRecapWidget,
  spacer: spacerWidget,
};

export function createWidget(def: WidgetDef, ctx: WidgetContext): HTMLElement {
  const factory = registry[def.type] as WidgetFactory<WidgetType> | undefined;
  if (!factory) {
    const node = document.createElement("div");
    node.className = "tile";
    node.textContent = `Unknown widget "${def.type}"`;
    return node;
  }
  return factory(def as never, ctx);
}
