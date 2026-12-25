// How much of Claude's five-hour and weekly limits is gone, against how much of the time has.

import { tile, type Def, type WidgetContext } from "./context.ts";

export function usageWidget(def: Def<"usage">, _ctx: WidgetContext): HTMLElement {
  return tile(def, "usage bare");
}
