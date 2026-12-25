// The song: what the slot shows when there is nothing better.

import { mediaWidget } from "../widgets/media.ts";
import type { SlotViewFactory } from "./view.ts";

export const songView: SlotViewFactory = (ctx) => ({
  root: mediaWidget({ type: "media", x: 1, y: 1 }, ctx, { progress: true }),
  wants: () => true,
});
