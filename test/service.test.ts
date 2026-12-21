// The background service: starting the agent again, stopping it tidily, its log; and the Windows copy.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { prepareDeskDeck, refuseWhileLive, runtimePackages, setupGaps, switchDeskDeck } from "../agent/install.ts";
import { LogFile, Supervisor, hold, isHeld, isRunning, listenForStop, release, nextWait, requestStop } from "../agent/service.ts";

const dir = mkdtempSync(join(tmpdir(), "deskdeck-service-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function recorder() {
  const text: string[] = [];
  const waiters: (() => void)[] = [];
  const add = (s: string) => {
    text.push(s);
    waiters.splice(0).forEach((w) => w());
  };
  return {
    write: add,
    line: add,
    all: () => text.join("\n"),
    async until(wanted: (all: string) => boolean): Promise<void> {
      const deadline = Date.now() + 5000;
      while (!wanted(text.join("\n"))) {
        if (Date.now() > deadline) throw new Error(`never saw it in:\n${text.join("\n")}`);
        await new Promise<void>((next) => {
          waiters.push(next);
          setTimeout(next, 100);
        });
      }
    },
  };
}

const node = (script: string) => spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe", "ipc"] });

describe("background service", () => {
  it("waits longer while the agent keeps failing, and starts over after a healthy run", () => {
    const waits: number[] = [];
    let wait = 0;
    for (let i = 0; i < 8; i++) waits.push((wait = nextWait(wait, 500)));
    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    assert.equal(nextWait(30_000, 61_000), 1000);
  });

  it("starts the agent again when it stops, and logs what it printed", async () => {
    const log = recorder();
    let starts = 0;
    const supervisor = new Supervisor({
      log,
      wait: () => 1,
      start: () => {
        starts++;
        return node(starts < 3 ? `console.log("run ${starts}"); process.exitCode = 7; process.disconnect()` : `console.log("run 3"); process.on("disconnect", () => process.exit())`);
      },
    });
    supervisor.start();
    await log.until((all) => all.includes("run 3"));
    await supervisor.stop();
    assert.equal(starts, 3);
    assert.match(log.all(), /run 1[\s\S]*stopped \(code 7\)[\s\S]*run 2/);
  });

  it("keeps trying when the agent can't even start", async () => {
    const log = recorder();
    let starts = 0;
    const supervisor = new Supervisor({ log, wait: () => 1, start: () => (starts++, spawn(join(dir, "no-such-program"))) });
    supervisor.start();
    await log.until(() => starts >= 3);
    await supervisor.stop();
    assert.match(log.all(), /ENOENT/);
  });

  it("stops the agent tidily and leaves it stopped", async () => {
    const log = recorder();
    let starts = 0;
    const supervisor = new Supervisor({
      log,
      wait: () => 1,
      start: () => (starts++, node(`console.log("up"); process.on("disconnect", () => { console.log("bye"); process.exit(0); })`)),
    });
    supervisor.start();
    await log.until((all) => all.includes("up"));
    await supervisor.stop();
    await log.until((all) => all.includes("bye"));
    await new Promise((next) => setTimeout(next, 50));
    assert.equal(starts, 1);
  });

  it("ends an agent that ignores the request", async () => {
    const log = recorder();
    const supervisor = new Supervisor({
      log,
      stopGraceMs: 50,
      start: () => node(`console.log("up"); process.on("disconnect", () => {}); setInterval(() => {}, 1000)`),
    });
    supervisor.start();
    await log.until((all) => all.includes("up"));
    await supervisor.stop();
  });

  it("lets only one service run, and stops it on request", async () => {
    const pipe = join(dir, "control.sock");
    let stopped = 0;
    const first = await listenForStop(pipe, async () => void stopped++);
    assert.ok(first);
    assert.equal(await listenForStop(pipe, async () => {}), null);
    assert.equal(await requestStop(pipe), true);
    assert.equal(stopped, 1);
    await new Promise((done) => first.close(done));
    assert.equal(await requestStop(pipe), false);
  });

  it("tells whether a service runs without disturbing it", async () => {
    const pipe = join(dir, "look.sock");
    assert.equal(await isRunning(pipe), false);
    let stopped = 0;
    const service = await listenForStop(pipe, async () => void stopped++);
    assert.ok(service);
    assert.equal(await isRunning(pipe), true);
    assert.equal(await isRunning(pipe), true);
    assert.equal(stopped, 0);
    await new Promise((done) => service.close(done));
    assert.equal(await isRunning(pipe), false);
  });

  it("stays down during an update, but not after one that died", () => {
    const root = join(dir, "held");
    assert.equal(isHeld(root), false);
    hold(root);
    assert.equal(isHeld(root), true);
    release(root);
    assert.equal(isHeld(root), false);
    hold(root);
    const old = new Date(Date.now() - 6 * 60_000);
    utimesSync(join(root, "logs", "updating"), old, old);
    assert.equal(isHeld(root), false);
  });

  it("starts a new log when the old one is big", () => {
    const path = join(dir, "logs", "deck.log");
    const log = new LogFile(path, 10);
    log.write("first, long enough\n");
    log.write("second\n");
    assert.equal(readFileSync(path, "utf8"), "second\n");
    assert.equal(readFileSync(`${path}.old`, "utf8"), "first, long enough\n");
  });
});

describe("page before sign-in", () => {
  it("says the PC is on, and gives nothing else away", async () => {
    const port = 20_000 + (process.pid % 20_000);
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "agent", "waiting.ts"), String(port)], { stdio: "ignore" });
    try {
      const get = async (path: string) => {
        for (let i = 0; ; i++) {
          try {
            return await fetch(`http://127.0.0.1:${port}${path}`);
          } catch (err) {
            if (i > 100) throw err;
            await new Promise((next) => setTimeout(next, 50));
          }
        }
      };
      const page = await get("/");
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Your PC is on/);
      for (const path of ["/app.js", "/pair", "/health", "/ws"]) assert.equal((await get(path)).status, 503);
    } finally {
      child.kill();
    }
  });
});

describe("Windows copy", () => {
  const put = (root: string, path: string, text = path) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
  const lock = JSON.stringify({
    packages: { "": {}, "node_modules/ws": {}, "node_modules/a/node_modules/b": {}, "node_modules/esbuild": { dev: true } },
  });

  function repo(name: string): string {
    const root = join(dir, name);
    for (const path of ["agent/main.ts", "shared/deck.ts", "panel/static/app.js", "package.json", "media/brb/README.md"]) put(root, path);
    for (const path of ["node_modules/ws/index.js", "node_modules/a/node_modules/b/index.js", "node_modules/esbuild/index.js"]) put(root, path);
    for (const path of ["deck.jsonc", "stream.jsonc", "secrets.json"]) put(root, `config/${path}`);
    put(root, "package-lock.json", lock);
    return root;
  }

  const install = (from: string, to: string) => {
    prepareDeskDeck(from, to);
    return switchDeskDeck(from, to);
  };

  it("asks Windows only for what is missing", () => {
    const want = { tasks: { DeskDeck: 'C:\\node.exe "C:\\deck\\service.ts" --background' }, addresses: ["192.168.0.50"], waitingPage: "v2" };
    const have = { tasks: { DeskDeck: want.tasks.DeskDeck.toUpperCase() }, addresses: ["192.168.0.50", "192.168.0.109"], waitingPage: "v2" };
    assert.deepEqual(setupGaps(have, want), []);
    assert.deepEqual(setupGaps({ ...have, addresses: ["192.168.0.109"] }, want), ["address 192.168.0.50"]);
    assert.deepEqual(setupGaps({ ...have, tasks: {}, waitingPage: "v1" }, want), ['task "DeskDeck"', "page before sign-in"]);
  });

  it("won't update while you're live", () => {
    assert.throws(() => refuseWhileLive({ version: "0.4.0", live: true }), /live or recording/);
    refuseWhileLive({ version: "0.4.0", live: false });
    refuseWhileLive(null);
  });

  it("leaves the running copy alone until it is time to switch", () => {
    const from = repo("swap");
    const to = join(dir, "swap-installed");
    install(from, to);
    put(from, "agent/main.ts", "newer");
    prepareDeskDeck(from, to);
    assert.equal(read(to, "agent/main.ts"), "agent/main.ts");
    switchDeskDeck(from, to);
    assert.equal(read(to, "agent/main.ts"), "newer");
    assert.equal(existsSync(join(to, ".next")), false);
  });

  it("lists only the packages the agent runs with", () => {
    assert.deepEqual(runtimePackages(lock), ["node_modules/ws", "node_modules/a/node_modules/b"]);
  });

  it("copies what the agent needs and nothing else", () => {
    const from = repo("new");
    const to = join(dir, "new-installed");
    assert.deepEqual(install(from, to), { kept: [] });
    assert.equal(read(to, "node_modules/a/node_modules/b/index.js"), "node_modules/a/node_modules/b/index.js");
    assert.equal(existsSync(join(to, "node_modules/esbuild")), false);
    assert.equal(read(to, "config/secrets.json"), "config/secrets.json");
  });

  it("updates code but keeps the pairing code, your pictures and settings you changed there", () => {
    const from = repo("update");
    const to = join(dir, "update-installed");
    install(from, to);
    put(to, "agent/gone.ts");
    put(to, "config/secrets.json", "the PC's own");
    put(to, "config/deck.jsonc", "edited there");
    put(to, "media/brb/me.jpg");
    put(from, "agent/main.ts", "newer");

    const { kept } = install(from, to);
    assert.equal(read(to, "agent/main.ts"), "newer");
    assert.equal(existsSync(join(to, "agent/gone.ts")), false);
    assert.equal(read(to, "config/secrets.json"), "the PC's own");
    assert.equal(read(to, "media/brb/me.jpg"), "media/brb/me.jpg");
    assert.equal(read(to, "config/deck.jsonc"), "config/deck.jsonc");
    assert.equal(read(to, "config/deck.jsonc.previous"), "edited there");
    assert.deepEqual(kept, [join(to, "config", "deck.jsonc.previous")]);
  });

  it("refuses to install over itself, or without a built panel, before touching anything", () => {
    const root = repo("guard");
    assert.throws(() => install(root, root), /installed copy/);
    assert.ok(existsSync(join(root, "agent/main.ts")));
    const to = join(dir, "guard-installed");
    install(root, to);
    rmSync(join(root, "panel/static/app.js"));
    assert.throws(() => install(root, to), /npm run build/);
    assert.ok(existsSync(join(to, "agent/main.ts")));
  });
});
