// One tall strip for the PC's sound, for each program that makes some, and for the mic: drag to set, tap to mute.

import { tile, type Def, type WidgetContext } from "./context.ts";

export function appMixerWidget(def: Def<"app-mixer">, _ctx: WidgetContext): HTMLElement {
  return tile(def, "app-mixer bare");
}
