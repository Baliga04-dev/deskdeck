// The focus timer: how long is left, and its keys.

import { el } from "../dom.ts";
import type { SlotViewFactory } from "./view.ts";

export const focusView: SlotViewFactory = (_ctx, _changed) => {
  return { root: el("div", "slot-focus"), wants: () => false };
};
