import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { panelFingerprint, watchPanel } from "../agent/build.ts";

describe("panel build fingerprint", () => {
  it("changes when a panel file changes and notes missing files", () => {
    const files: Record<string, { size: number; mtimeMs: number }> = { "/p/a.js": { size: 10, mtimeMs: 1 } };
    const stat = (path: string) => {
      const s = files[path.replaceAll("\\", "/")];
      if (!s) throw new Error("ENOENT");
      return s;
    };
    const first = panelFingerprint("/p", ["a.js", "b.css"], stat);
    assert.equal(panelFingerprint("/p", ["a.js", "b.css"], stat), first);
    files["/p/a.js"] = { size: 11, mtimeMs: 2 };
    assert.notEqual(panelFingerprint("/p", ["a.js", "b.css"], stat), first);
  });

  it("announces a new build only once it has held still for a check", () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      let build = "a";
      const seen: string[] = [];
      const stop = watchPanel(() => build, (b) => seen.push(b), 100);
      mock.timers.tick(100);
      build = "b"; // mid-write
      mock.timers.tick(100);
      build = "c"; // still changing
      mock.timers.tick(100);
      assert.deepEqual(seen, []);
      mock.timers.tick(100); // "c" held still
      assert.deepEqual(seen, ["c"]);
      mock.timers.tick(300);
      assert.deepEqual(seen, ["c"]);
      stop();
    } finally {
      mock.timers.reset();
    }
  });
});
