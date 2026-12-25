// What happened in the last stream. Covers the tiles under it once a stream ends, and is not there otherwise.

import { tile, type Def, type WidgetContext } from "./context.ts";

export function streamRecapWidget(def: Def<"stream-recap">, _ctx: WidgetContext): HTMLElement {
  const root = tile(def, "recap bare");
  root.hidden = true;
  return root;
}
