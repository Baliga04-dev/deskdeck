// Press-and-hold is what stands between a stray finger and going live, ending a stream or shutting the PC down.

import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import { HOLD_MS, pressable } from "../panel/src/widgets/context.ts";

class FakeKey extends EventTarget {
  disabled = false;
  classList = new Set<string>() as unknown as DOMTokenList;
  constructor() {
    super();
    (this.classList as unknown as { remove(c: string): void }).remove = (c) => void (this.classList as unknown as Set<string>).delete(c);
  }
  setPointerCapture(): void {}
  getBoundingClientRect(): DOMRect {
    return { left: 100, right: 200, top: 100, bottom: 160 } as DOMRect;
  }
  finger(type: string, x = 150, y = 130, pointerId = 1): void {
    this.dispatchEvent(Object.assign(new Event(type), { clientX: x, clientY: y, pointerId }));
  }
}

describe("press and hold", () => {
  let key: FakeKey;
  let fired: number;

  beforeEach(() => {
    (globalThis as { window?: unknown }).window = globalThis;
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
    key = new FakeKey();
    fired = 0;
    pressable(key as unknown as HTMLElement, { hold: true, onPress: () => void fired++ });
  });

  it("runs after the full hold, a little drift included, and only once", () => {
    key.finger("pointerdown");
    key.finger("pointermove", 170, 140);
    mock.timers.tick(HOLD_MS - 1);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1);
    mock.timers.tick(HOLD_MS * 3);
    assert.equal(fired, 1);
  });

  it("does nothing when the finger lifts early", () => {
    key.finger("pointerdown");
    mock.timers.tick(HOLD_MS - 50);
    key.finger("pointerup");
    mock.timers.tick(HOLD_MS * 2);
    assert.equal(fired, 0);
  });

  it("does nothing once the finger slides off the key, even if it stays down or comes back", () => {
    key.finger("pointerdown");
    mock.timers.tick(200);
    key.finger("pointermove", 400, 130);
    key.finger("pointermove", 150, 130);
    mock.timers.tick(HOLD_MS * 2);
    assert.equal(fired, 0);
  });

  it("does nothing when two fingers tap it and both lift early", () => {
    key.finger("pointerdown", 140, 130, 1);
    mock.timers.tick(50);
    key.finger("pointerdown", 160, 130, 2);
    mock.timers.tick(100);
    key.finger("pointerup", 140, 130, 1);
    key.finger("pointerup", 160, 130, 2);
    mock.timers.tick(HOLD_MS * 2);
    assert.equal(fired, 0);
  });
});
