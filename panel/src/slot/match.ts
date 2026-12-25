// The match you are in: the score, every round so far, and your numbers.

import { el } from "../dom.ts";
import type { SlotViewFactory } from "./view.ts";

export const matchView: SlotViewFactory = (_ctx, _changed) => {
  return { root: el("div", "slot-match"), wants: () => false };
};
