// The home screen's one slot shows one view at a time (panel/src/widgets/now.ts picks which).

import type { WidgetContext } from "../widgets/context.ts";

export interface SlotView {
  root: HTMLElement;
  /** Something to show right now. */
  wants(): boolean;
  /** Called when it is put in the slot: sizes are known only then. */
  shown?(): void;
}

/** `changed` asks the slot to look again at who wants it. */
export type SlotViewFactory = (ctx: WidgetContext, changed: () => void) => SlotView;
