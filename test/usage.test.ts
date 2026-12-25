// Claude's usage limits: what the status line hears and passes on, how it gets into Claude Code's settings next to one of
// your own, what the phone is told, and what the panel makes of it.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { shellWord, withHooks, withStatusLine, withoutHooks, withoutStatusLine } from "../agent/claude/link.ts";
import { RETRY_MS, isDue, pack, readLimits, remember, shells, unpack, type Memo } from "../agent/claude/status.ts";
import { setQuiet } from "../agent/log.ts";
import { UsageProvider, WEEK_MS } from "../agent/providers/usage.ts";
import { createServer } from "../agent/server.ts";
import { StateStore } from "../agent/state.ts";
import { LIMITS, ago, missing, ruler, runsOutAt, when } from "../panel/src/usage.ts";

setQuiet(true);

const TOKEN = "agents-token-for-tests";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const dir = mkdtempSync(join(tmpdir(), "deskdeck-usage-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// ---------- what Claude Code says ----------

/** The shape in https://code.claude.com/docs/en/statusline#available-data. */
const said = (session: [number, number] | null, week: [number, number] | null, api = 2300) => ({
  session_id: "abc123",
  cwd: "/home/me/secret-project",
  transcript_path: "/home/me/.claude/secret.jsonl",
  cost: { total_cost_usd: 0.01, total_api_duration_ms: api },
  rate_limits: {
    ...(session ? { five_hour: { used_percentage: session[0], resets_at: session[1] } } : {}),
    ...(week ? { seven_day: { used_percentage: week[0], resets_at: week[1] } } : {}),
    spend_limit: { used_percentage: 62.8, resets_at: 1740787200 },
  },
});

describe("reading what Claude Code gives its status line", () => {
  it("takes the two limits, in ms", () => {
    assert.deepEqual(readLimits(said([23.5, 1738425600], [41.2, 1738857600])), {
      session: { used: 23.5, resetsAt: 1738425600_000 },
      week: { used: 41.2, resetsAt: 1738857600_000 },
    });
    assert.equal(readLimits(said([28.999999999999996, 1], null)).session?.used, 29);
    assert.equal(readLimits(said([103, 1], null)).session?.used, 100);
  });

  it("copes with limits that are missing or odd", () => {
    const none = { session: null, week: null };
    for (const odd of [{}, null, "text", { rate_limits: null }, { rate_limits: { five_hour: null, seven_day: { used_percentage: "9", resets_at: 1 } } }]) {
      assert.deepEqual(readLimits(odd), none);
    }
    assert.deepEqual(readLimits(said(null, [5, 10])), { session: null, week: { used: 5, resetsAt: 10_000 } });
  });

  it("passes numbers on once, however often it is run", () => {
    const first = remember(null, said([40, 100], [9, 900]), 1000);
    assert.equal(isDue(first, RETRY_MS + 1000), true);
    first.sent = true;
    // Vim mode, a timer, the window that ended: Claude Code runs it, but nothing was heard from Claude's servers.
    assert.equal(remember(first, said([40, 100], [9, 900]), 5000), first);
    assert.equal(remember(first, said(null, [9, 900]), 5000), first);
    assert.equal(remember(first, said(null, null), 5000), first);
    assert.equal(isDue(first, 99_999_999), false);
    // A reply that didn't move the numbers still says they are right.
    const second = remember(first, said([40, 100], [9, 900], 4600), 6000);
    assert.deepEqual([second.at, second.sent, isDue(second, 99_999_999)], [6000, false, true]);
  });

  it("knocks again after a while when DeskDeck was off, with the time it heard the numbers", () => {
    const missed: Memo = { ...remember(null, said([40, 100], null), 1000), triedAt: 1000 };
    assert.equal(isDue(missed, 2000), false);
    const next = remember(missed, said([41, 100], null, 4600), 2000);
    assert.equal(isDue(next, 2000), false, "not at every reply");
    assert.equal(remember(next, said([41, 100], null, 4600), 40_000).at, 2000);
    assert.equal(isDue(next, 1000 + RETRY_MS), true);
  });

  it("says once that it is linked, for a session without limits", () => {
    const first = remember(null, said(null, null), 1000);
    first.sent = true;
    assert.equal(remember(first, said(null, null, 9999), 5000), first);
  });

  it("starts the other status line in the shell Claude Code would", () => {
    assert.deepEqual(shells("linux", { SHLVL: "2" }), [["/bin/sh", "-c"]]);
    assert.deepEqual(shells("darwin", {}), [["/bin/sh", "-c"]]);
    assert.deepEqual(shells("win32", { MSYSTEM: "MINGW64" }), [["bash.exe", "-c"]]);
    assert.equal(shells("win32", { SHLVL: "1", CLAUDE_CODE_GIT_BASH_PATH: "D:\\Git\\bin\\bash.exe" })[0]![0], "D:\\Git\\bin\\bash.exe");
    assert.deepEqual(shells("win32", {}).map((s) => [s[0], s.at(-1)]), [["pwsh.exe", "-Command"], ["powershell.exe", "-Command"]]);
  });
});

// ---------- in Claude Code's settings ----------

const ours = { node: "C:\\Program Files\\nodejs\\node.exe", script: "C:\\Users\\Zoë O'Hara\\AppData\\Local\\DeskDeck\\agent\\claude\\status.ts", port: 8765 };
type Line = { statusLine: { type: string; command: string; padding?: number } };
const command = (settings: object) => (settings as Line).statusLine.command;
const theirs = { model: "opus", statusLine: { type: "command", command: `jq -r '"[\\(.model.display_name)] $5"' | cat; ~/bin/x "a b"`, padding: 2, refreshInterval: 5 }, theme: "dark" };

describe("linking the status line", () => {
  it("adds one when there is none, and takes it out again", () => {
    const linked = withStatusLine({ model: "opus" }, ours);
    assert.equal(command(linked), `C:/'Program Files/nodejs/node.exe' C:/'Users/Zoë O'"'"'Hara/AppData/Local/DeskDeck/agent/claude/status.ts' 8765`);
    assert.deepEqual(withoutStatusLine(linked), { model: "opus" });
    assert.deepEqual(withoutStatusLine({ model: "opus" }), { model: "opus" });
  });

  it("keeps yours: starts it with the same settings, and puts it back as it was", () => {
    const linked = withStatusLine(theirs, ours) as unknown as Line;
    const [, packed] = / --then=([\w-]+)$/.exec(command(linked))!;
    assert.equal(unpack(packed!), theirs.statusLine.command);
    assert.deepEqual({ ...linked.statusLine, command: "" }, { ...theirs.statusLine, command: "" });
    assert.equal(JSON.stringify(withoutStatusLine(linked as never)), JSON.stringify(theirs));
  });

  it("doesn't chain to itself when run again, and moves with DeskDeck", () => {
    const once = withStatusLine(theirs, ours);
    assert.deepEqual(withStatusLine(once, ours), once);
    const moved = { node: "/usr/bin/node", script: "/mnt/c/Users/me/AppData/Local/DeskDeck/agent/claude/status.ts", port: 9000, via: "/mnt/c/Program Files/nodejs/node.exe" };
    const again = withStatusLine(once, moved);
    assert.deepEqual(again, withStatusLine(theirs, moved));
    assert.match(command(again), /status\.ts 9000 --via=\/'mnt\/c\/Program Files\/nodejs\/node\.exe' --then=/);
    assert.deepEqual(withoutStatusLine(again), theirs);
    const alone = withStatusLine({}, ours);
    assert.deepEqual(withStatusLine(alone, ours), alone);
  });

  it("settles after one run together with the hooks", () => {
    const hook = { command: "node", args: ["/x/agent/claude/hook.ts", "8765"] };
    const link = (s: object) => withHooks(withStatusLine(s as never, ours), hook);
    for (const start of [{ model: "opus" }, theirs, withHooks(theirs, hook), withHooks({}, hook)]) {
      const once = link(start);
      // Compared as text: the order of the keys decides whether the file is written again.
      assert.equal(JSON.stringify(link(once)), JSON.stringify(once));
      assert.deepEqual(withoutHooks(withoutStatusLine(once)), withoutHooks(start as never));
    }
  });

  it("leaves a status line you have set since then alone", () => {
    for (const line of ["~/.claude/statusline.sh", "node /srv/agent/claude/status.tsx 8765", `~/wrap.sh "$(node /x/agent/claude/status.ts 8765)"`]) {
      const later = { ...withStatusLine(theirs, ours), statusLine: { type: "command", command: line } };
      assert.deepEqual(withoutStatusLine(later), later);
    }
  });

  it("doesn't touch a status line it can't read", () => {
    for (const statusLine of [null, "text", { type: "command" }, { type: "command", command: " " }]) {
      assert.deepEqual(withStatusLine({ statusLine }, ours), { statusLine });
      assert.deepEqual(withoutStatusLine({ statusLine }), { statusLine });
    }
  });

  it("writes paths that a shell reads back whole", { skip: process.platform === "win32" }, () => {
    for (const path of ["/usr/bin/node", "/a b/it's/$HOME/`x`/“q” ’n‘/(1)&;|*", "relative dir/x", "/''/\\n"]) {
      const { stdout } = spawnSync("sh", ["-c", `printf %s ${shellWord(path)}`], { encoding: "utf8" });
      assert.equal(stdout, path);
    }
  });
});

// ---------- run for real ----------

describe("the status line as Claude Code runs it", { skip: process.platform === "win32" }, () => {
  const root = join(dir, "Desk Deck");
  const script = join(root, "agent", "claude", "status.ts");
  mkdirSync(join(root, "agent", "claude"), { recursive: true });
  mkdirSync(join(root, "config"));
  cpSync(join(import.meta.dirname, "..", "agent", "claude", "status.ts"), script);
  writeFileSync(join(root, "config", "secrets.json"), JSON.stringify({ agentsToken: TOKEN }));

  /** Through sh with the line from the settings, as Claude Code does. */
  const run = (settings: object, port: number, input: string) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const linked = withStatusLine(settings as never, { node: process.execPath, script, port });
      const child = spawn("/bin/sh", ["-c", command(linked)], { env: { ...process.env, TMPDIR: dir } });
      let output = "";
      child.stdout.on("data", (d) => (output += d));
      child.stderr.on("data", (d) => (output += d));
      child.on("close", (code) => resolve({ code, output }));
      child.stdin.end(input);
    });
  const line = (text: string) => ({ statusLine: { type: "command", command: text } });

  it("reports percentages and times, and nothing else", async () => {
    const store = new StateStore();
    const provider = new UsageProvider({ store, token: TOKEN, path: null });
    const bodies: string[] = [];
    const server = createServer({ port: () => port, usage: (body: unknown) => (bodies.push(JSON.stringify(body)), provider.receive(body)) } as never);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const soon = Math.floor(Date.now() / 1000) + 9000;
    const input = JSON.stringify(said([62.4, soon], [29, soon + 400_000]));
    assert.deepEqual(await run({}, port, input), { code: 0, output: "" });
    assert.deepEqual(await run(line("wc -c"), port, input).then((r) => [r.code, r.output.trim()]), [0, String(input.length)]);
    server.close();
    assert.equal(bodies.length, 1, "nothing was new the second time");
    assert.doesNotMatch(bodies[0]!, /secret|abc123/);
    assert.deepEqual({ ...store.get("usage"), at: 0 }, { session: { used: 62.4, resetsAt: soon * 1000 }, week: { used: 29, resetsAt: (soon + 400_000) * 1000 }, at: 0 });
  });

  it("lets yours print and end the way it does, with DeskDeck off or odd input", async () => {
    assert.deepEqual(await run(line(`printf 'a "b" $x\\n\\033[32mü\\n'`), 1, JSON.stringify(said([1, 2], null))), { code: 0, output: 'a "b" $x\n\u001b[32mü\n' });
    assert.deepEqual(await run(line("cat; exit 3"), 1, "not json"), { code: 3, output: "not json" });
    assert.deepEqual(await run({}, 1, "not json"), { code: 0, output: "" });
    assert.equal(unpack(pack("ü 'a' \"b\"\n")), "ü 'a' \"b\"\n");
  });
});

// ---------- what the phone is told ----------

describe("usage on the phone", () => {
  const setup = (path: string | null = null, start = 1_800_000_000_000) => {
    const store = new StateStore();
    let now = start;
    const provider = new UsageProvider({ store, token: TOKEN, path, now: () => now });
    const say = (extra: object) => provider.receive({ token: TOKEN, at: now, session: null, week: null, ...extra });
    return { provider, say, state: () => store.get("usage"), tick: (ms: number) => (now += ms), now: () => now };
  };

  it("shows the latest word, whichever session it comes from", () => {
    const u = setup();
    assert.equal(u.state(), null);
    const early = u.now();
    u.tick(HOUR);
    const session = { used: 62, resetsAt: u.now() + 2 * HOUR };
    const week = { used: 29, resetsAt: u.now() + 4 * DAY };
    assert.equal(u.say({ session, week }), true);
    assert.deepEqual(u.state(), { session, week, at: u.now() });
    // A session that sat idle repeats what it heard an hour ago.
    assert.equal(u.say({ session: { ...session, used: 40 }, week, at: early }), true);
    assert.equal(u.state()?.session?.used, 62);
    u.tick(MIN);
    u.say({ session: { ...session, used: 63 } });
    assert.deepEqual(u.state(), { session: { ...session, used: 63 }, week, at: u.now() }, "a missing limit hasn't changed");
  });

  it("knows linked from not linked", () => {
    const u = setup();
    assert.equal(u.provider.status(), "nothing heard yet");
    u.say({});
    assert.deepEqual(u.state(), { session: null, week: null, at: u.now() });
    const session = { used: 5, resetsAt: u.now() + HOUR };
    u.say({ session });
    u.tick(MIN);
    u.say({});
    assert.deepEqual(u.state(), { session, week: null, at: u.now() - MIN }, "another session without numbers takes nothing away");
  });

  it("starts a limit over when its time comes, and forgets after a week", () => {
    const u = setup();
    const session = { used: 62, resetsAt: u.now() + HOUR };
    const week = { used: 29, resetsAt: u.now() + 6 * DAY };
    u.say({ session, week });
    u.tick(HOUR);
    u.provider.start();
    assert.deepEqual(u.state()?.session, { used: 0, resetsAt: session.resetsAt });
    assert.deepEqual(u.state()?.week, week);
    u.tick(WEEK_MS);
    u.provider.start();
    assert.deepEqual([u.state()?.session, u.state()?.week], [null, null]);
    u.provider.stop();
  });

  it("does so by itself while a phone is looking", async () => {
    const store = new StateStore();
    const provider = new UsageProvider({ store, token: TOKEN, path: null });
    provider.start();
    provider.receive({ token: TOKEN, at: Date.now(), session: { used: 62, resetsAt: Date.now() + 40 } });
    assert.equal(store.get("usage")?.session?.used, 62);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(store.get("usage")?.session?.used, 0);
    provider.stop();
  });

  it("refuses what isn't ours or can't be right", () => {
    const u = setup();
    const good = { used: 5, resetsAt: u.now() + HOUR };
    assert.equal(u.say({ session: good, token: "guess" }), false);
    assert.equal(u.provider.receive(null), false);
    assert.equal(u.provider.receive({ session: good, at: u.now() }), false);
    for (const bad of [{ used: 101 }, { used: -1 }, { used: "5" }, { used: NaN }, { resetsAt: u.now() + 6 * HOUR }, { resetsAt: "soon" }, { resetsAt: null }]) {
      assert.equal(u.say({ session: { ...good, ...bad } }), false, JSON.stringify(bad));
    }
    assert.equal(u.say({ week: { used: 5, resetsAt: u.now() + 8 * DAY } }), false);
    assert.equal(u.say({ session: good, at: "now" }), false);
    assert.equal(u.state(), null);
    u.say({ session: { used: 90, resetsAt: u.now() - 1 }, week: good });
    assert.deepEqual(u.state(), { session: null, week: good, at: u.now() }, "one that is over says nothing");
  });

  it("remembers over a restart", () => {
    const path = join(dir, "usage.json");
    const u = setup(path);
    const session = { used: 62, resetsAt: u.now() + HOUR };
    const week = { used: 29, resetsAt: u.now() + 4 * DAY };
    u.say({ session, week });
    assert.deepEqual(setup(path, u.now() + 1).state(), { session, week, at: u.now() });
    assert.deepEqual(setup(path, u.now() + 2 * HOUR).state(), { session: { ...session, used: 0 }, week, at: u.now() });
    for (const text of ["{ broken", "null", `{"at":"x"}`, `{"at":5,"session":{"used":900}}`]) {
      writeFileSync(path, text);
      const state = setup(path).state();
      assert.ok(!state?.session && !state?.week, text);
    }
    assert.equal(existsSync(path) && readFileSync(path, "utf8").includes("900"), true, "only read, not rewritten");
  });
});

describe("POST /usage", () => {
  it("takes reports from this PC only, and only with the token", async (t) => {
    const store = new StateStore();
    const provider = new UsageProvider({ store, token: TOKEN, path: null });
    let port = 0;
    const server = createServer({ port: () => port, usage: (body: unknown) => provider.receive(body) } as never);
    server.listen(0, "0.0.0.0");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
    t.after(() => server.close());
    const send = (body: string, { method = "POST", address = "127.0.0.1", host = `127.0.0.1:${port}` } = {}) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: address, port, path: "/usage", method, headers: { Host: host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(body);
      });
    const body = (token: string) => JSON.stringify({ token, at: Date.now(), session: { used: 5, resetsAt: Date.now() + HOUR } });
    assert.equal(await send(body("guess")), 403);
    assert.equal(await send("not json"), 403);
    assert.equal(await send(body(TOKEN), { host: `evil.example:${port}` }), 403);
    assert.equal(await send("", { method: "GET" }), 405);
    const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
    if (lan) assert.equal(await send(body(TOKEN), { address: lan }), 403, "another machine that claims to be this one");
    assert.equal(store.get("usage"), null);
    assert.equal(await send(body(TOKEN)), 200);
    assert.equal(store.get("usage")?.session?.used, 5);
  });
});

// ---------- the panel's words ----------

describe("what the rulers say", () => {
  // 10:38 in the evening; the five hours began at 8:10.
  const now = new Date(2026, 11, 23, 22, 38).getTime();
  const resetsAt = new Date(2026, 11, 24, 1, 10).getTime();
  const session = (used: number, at = now, seen = now) => ruler("session", { used, resetsAt }, at, seen, false);

  it("draws a straight line from the start of the limit", () => {
    const length = LIMITS.session.length;
    const start = 1_000_000;
    const w = (used: number) => ({ used, resetsAt: start + length });
    assert.equal(runsOutAt(w(50), length, start + HOUR), start + 2 * HOUR);
    assert.equal(runsOutAt(w(20), length, start + HOUR), start + 5 * HOUR);
    assert.equal(runsOutAt(w(0), length, start + HOUR), Infinity);
    assert.equal(runsOutAt(w(50), length, start + length / 10 - 1), null, "too early to tell");
  });

  it("says when it runs out, or that it won't, never both", () => {
    const soon = session(62);
    assert.deepEqual([soon.percent, soon.warn], ["62%", true]);
    assert.equal(soon.says, `Runs out about ${when(new Date(2026, 11, 24, 0, 10).getTime(), now, false)}`);
    assert.match(soon.says, /12:10/);
    assert.match(soon.resets, /^Resets 1:10/);
    assert.ok(Math.abs(soon.gone! - 148 / 300) < 0.001);
    assert.deepEqual([session(30).says, session(30).warn], ["On pace", false]);
    assert.equal(session(50).says, "On pace", "a few minutes short is a guess, not a warning");
    assert.equal(session(99.6).says, "About to run out");
    assert.equal(session(99.6).percent, "99%");
  });

  it("holds its tongue at the start", () => {
    const seen = new Date(2026, 11, 23, 20, 35).getTime();
    assert.deepEqual([session(30, seen, seen).says, session(30, seen, seen).warn], ["", false]);
  });

  it("says until when it is used up, however old the news is", () => {
    const up = session(100, now - 2 * HOUR);
    assert.match(up.says, /^Used up until 1:10/);
    assert.deepEqual([up.percent, up.warn, up.resets], ["100%", true, ""]);
  });

  it("dates old news instead of building on it", () => {
    assert.deepEqual([session(62, now - 2.4 * HOUR).says, session(62, now - 2.4 * HOUR).warn], ["2 h ago", false]);
    const week = (age: number) => ruler("week", { used: 29, resetsAt: now + 4 * DAY }, now - age, now, false).says;
    assert.equal(week(2 * HOUR), "On pace", "two hours are nothing in a week");
    assert.equal(week(9 * HOUR), "9 h ago");
    assert.deepEqual([ago(47 * HOUR), ago(50 * HOUR)], ["47 h ago", "2 days ago"]);
  });

  it("starts over at zero, with or without the PC's word for it", () => {
    for (const used of [62, 0]) {
      const over = session(used, now, resetsAt + HOUR);
      assert.match(over.says, /^Started over at 1:10/);
      assert.deepEqual([over.percent, over.used, over.gone, over.warn, over.resets], ["0%", 0, null, false, ""]);
    }
    assert.match(session(62, now, resetsAt + 2 * DAY).says, /^Started over \D+ 1:10/);
    assert.equal(ruler("week", null, now, now, false).says, "No number yet");
  });

  it("names the day only when it isn't clear", () => {
    const at = (d: number, h: number, m: number) => when(new Date(2026, 11, d, h, m).getTime(), now, true);
    assert.match(at(24, 1, 10), /^0?1:10$/);
    assert.match(at(23, 9, 0), /^0?9:00$/);
    assert.match(at(28, 9, 30), /^\D+ 0?9:30$/);
  });

  it("knows why it has nothing to show", () => {
    assert.equal(missing(null), "link");
    assert.equal(missing(undefined), "link");
    assert.equal(missing({ session: null, week: null, at: 1 }), "reply");
    assert.equal(missing({ session: null, week: { used: 1, resetsAt: 2 }, at: 1 }), null);
  });
});
