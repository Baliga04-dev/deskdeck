// Between rounds: what Claude Code reports (the hook), how it gets into Claude Code's settings (the linker),
// what the phone is told and when (the provider), and the words the panel uses for it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { describeAsk, oneLine, readHook } from "../agent/claude/hook.ts";
import { editSettings, withHooks, withoutHooks } from "../agent/claude/link.ts";
import { ActionRegistry } from "../agent/actions.ts";
import { AgentsProvider, FORGET_DONE_MS, FORGET_MS } from "../agent/providers/agents.ts";
import { CS2_OFF } from "../agent/show/cs2.ts";
import { setQuiet } from "../agent/log.ts";
import { StateStore } from "../agent/state.ts";
import { agentsFact, callText, callers, howLong } from "../panel/src/agents.ts";
import type { AgentSession, ShowState } from "../shared/protocol.ts";

setQuiet(true);

const TOKEN = "agents-token-for-tests";
const tmp = () => mkdtempSync(join(tmpdir(), "deskdeck-agents-"));

// ---------- the hook ----------

describe("reading Claude Code's events", () => {
  const event = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
    readHook({ session_id: "s1", cwd: "/home/me/deskdeck", hook_event_name, ...extra }, 5);

  it("names a session after its title, or else its folder, on Windows and in WSL", () => {
    assert.equal(event("Stop")?.name, "deskdeck");
    assert.equal(event("Stop", { cwd: "C:\\Users\\me\\my site\\" })?.name, "my site");
    assert.equal(event("Stop", { session_title: "Fix the login" })?.name, "Fix the login");
    assert.equal(event("Stop", { cwd: "" })?.name, "Claude Code");
  });

  it("says in one line what Claude wants to do", () => {
    const what = (tool: string, input: object) => describeAsk(tool, input as never).what;
    assert.equal(what("Bash", { command: "npm test", description: "Run the test suite" }), "Run the test suite");
    assert.equal(what("Bash", { command: "npm test\necho done" }), "Run npm test");
    assert.equal(what("Edit", { file_path: "C:\\code\\deck\\styles.css" }), "Change styles.css");
    assert.equal(what("Write", {}), "Change a file");
    assert.equal(what("WebFetch", { url: "https://example.com/a/b?token=1" }), "Open example.com");
    assert.equal(what("WebFetch", { url: "nonsense" }), "Open a web page");
    assert.equal(what("mcp__issue_tracker__create_issue", {}), "Use create issue in issue tracker");
    assert.equal(what("Skill", {}), "Use Skill");
    assert.deepEqual(describeAsk("AskUserQuestion", { questions: [{ question: "Which one?" }] }), { what: "Which one?", question: true });
    assert.equal(describeAsk("ExitPlanMode", { plan: "long text" }).question, true);
    assert.equal(oneLine(`\n\n  ${"a".repeat(500)}`).length, 120);
  });

  it("maps the events the phone has a use for, and drops the rest", () => {
    assert.equal(event("UserPromptSubmit", { prompt: "my secret plan" })?.event, "prompt");
    assert.equal(event("PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } })?.event, "ask");
    assert.equal(event("Notification", { notification_type: "permission_prompt" })?.event, "waiting");
    assert.equal(event("Notification", { notification_type: "idle_prompt" }), null);
    assert.equal(event("PostToolBatch", { agent_id: "helper-1" })?.who, "helper-1");
    assert.equal(event("StopFailure", { error: "rate_limit" })?.what, "Hit the usage limit");
    assert.equal(event("StopFailure", { error: "something_new" })?.what, "Ran into an error");
    assert.equal(event("SessionEnd")?.event, "end");
    assert.equal(event("PreToolUse"), null);
    assert.equal(readHook({ hook_event_name: "Stop" }, 5), null);
    assert.equal(readHook("nonsense", 5), null);
  });

  it("isn't done while its helpers are still at work, but doesn't wait for a dev server", () => {
    assert.equal(event("Stop", { background_tasks: [{ type: "subagent", status: "running" }] })?.event, "paused");
    assert.equal(event("Stop", { background_tasks: [{ type: "subagent", status: "completed" }] })?.event, "done");
    assert.equal(event("Stop", { background_tasks: [{ type: "shell", status: "running" }] })?.event, "done");
  });

  it("never passes on what you typed", () => {
    assert.doesNotMatch(JSON.stringify(event("UserPromptSubmit", { prompt: "my secret plan" })), /secret/);
  });
});

describe("the hook as Claude Code runs it", () => {
  /** A DeskDeck folder with only what the hook needs, in a path with a space in it. */
  const install = () => {
    const root = join(tmp(), "Desk Deck");
    mkdirSync(join(root, "agent", "claude"), { recursive: true });
    mkdirSync(join(root, "config"));
    cpSync(join(import.meta.dirname, "..", "agent", "claude", "hook.ts"), join(root, "agent", "claude", "hook.ts"));
    writeFileSync(join(root, "config", "secrets.json"), JSON.stringify({ agentsToken: TOKEN }));
    return join(root, "agent", "claude", "hook.ts");
  };
  const run = (script: string, port: number, input: string) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, [script, String(port)]);
      let output = "";
      child.stdout.on("data", (d) => (output += d));
      child.stderr.on("data", (d) => (output += d));
      child.on("close", (code) => resolve({ code, output }));
      child.stdin.end(input);
    });

  it("reports to DeskDeck with its token", async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = createServer((req, res) => {
      let text = "";
      req.on("data", (d) => (text += d)).on("end", () => {
        bodies.push({ path: req.url, ...(JSON.parse(text) as object) });
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const before = Date.now();
    const result = await run(install(), (server.address() as AddressInfo).port, JSON.stringify({ session_id: "s1", cwd: "/x/deskdeck", hook_event_name: "Stop" }));
    server.close();
    assert.deepEqual(result, { code: 0, output: "" });
    const { at, ...body } = bodies[0]!;
    assert.deepEqual(body, { path: "/agents", token: TOKEN, session: "s1", name: "deskdeck", who: "main", event: "done" });
    assert.ok(Math.abs((at as number) - before) < 5000);
  });

  it("stays silent and out of the way when DeskDeck is off or the event is odd", async () => {
    const script = install();
    // Port 1: nobody listens there.
    assert.deepEqual(await run(script, 1, JSON.stringify({ session_id: "s1", hook_event_name: "Stop" })), { code: 0, output: "" });
    assert.deepEqual(await run(script, 1, "not json"), { code: 0, output: "" });
  });
});

// ---------- the linker ----------

describe("linking Claude Code", () => {
  const ours = { command: "C:\\node\\node.exe", args: ["C:\\Desk Deck\\agent\\claude\\hook.ts", "8765"] };
  const theirs = {
    model: "opus",
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "rtk hook" }] }],
    },
  };
  type Hooks = Record<string, { matcher?: string; hooks: { command: string; async?: boolean; timeout?: number }[] }[]>;

  it("adds its hooks once, next to the ones that are there", () => {
    const once = withHooks(theirs, ours);
    assert.deepEqual(withHooks(once, ours), once);
    const hooks = once.hooks as Hooks;
    assert.equal(once.model, "opus");
    assert.deepEqual(hooks.PreToolUse, theirs.hooks.PreToolUse);
    assert.deepEqual(hooks.Stop!.map((g) => g.hooks[0]!.command), ["say done", ours.command]);
    assert.match(hooks.Notification![0]!.matcher!, /permission_prompt/);
    // In the background, so Claude never waits. Except the last one, which would die with Claude Code, and the one that
    // may bring the phone's answer.
    assert.equal(hooks.Stop![1]!.hooks[0]!.async, true);
    assert.equal(hooks.SessionEnd![0]!.hooks[0]!.async, undefined);
    assert.equal(hooks.PermissionRequest![0]!.hooks[0]!.async, undefined);
    assert.equal(hooks.PermissionRequest![0]!.hooks[0]!.timeout, 12 * 3600);
  });

  it("moves with DeskDeck instead of linking twice", () => {
    const moved = { command: "/usr/bin/node", args: ["/srv/deskdeck/agent/claude/hook.ts", "9000"] };
    assert.deepEqual(withHooks(withHooks(theirs, ours), moved), withHooks(theirs, moved));
  });

  it("takes out only its own hooks", () => {
    assert.deepEqual(withoutHooks(withHooks(theirs, ours)), theirs);
    assert.deepEqual(withoutHooks(withHooks({}, ours)), {});
    assert.deepEqual(withoutHooks(theirs), theirs);
    // Someone put our hook and theirs in one group.
    const shared = { hooks: { Stop: [{ hooks: [{ type: "command", ...ours }, { type: "command", command: "say done" }] }] } };
    assert.deepEqual(withoutHooks(shared), { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } });
  });

  it("keeps a copy of the settings and leaves a broken file alone", () => {
    const dir = tmp();
    const path = join(dir, "settings.json");
    assert.equal(editSettings(path, (s) => withHooks(s, ours)), true, "no file yet");
    assert.equal(existsSync(`${path}.before-deskdeck`), false);
    writeFileSync(path, `\uFEFF${JSON.stringify(theirs)}`);
    assert.equal(editSettings(path, (s) => withHooks(s, ours)), true);
    assert.equal(editSettings(path, (s) => withHooks(s, ours)), false, "nothing left to do");
    assert.match(readFileSync(`${path}.before-deskdeck`, "utf8"), /say done/);
    assert.deepEqual(withoutHooks(JSON.parse(readFileSync(path, "utf8")) as never), theirs);
    writeFileSync(path, "{ broken");
    assert.throws(() => editSettings(path, (s) => withHooks(s, ours)), /isn't valid JSON/);
    assert.equal(readFileSync(path, "utf8"), "{ broken");
  });

  it("changes a linked settings file where it is, and doesn't open it up for others", { skip: process.platform === "win32" }, () => {
    const dir = tmp();
    const kept = join(dir, "dotfiles.json");
    const path = join(dir, "settings.json");
    writeFileSync(kept, "{}", { mode: 0o600 });
    symlinkSync(kept, path);
    assert.equal(editSettings(path, (s) => withHooks(s, ours)), true);
    assert.equal(lstatSync(path).isSymbolicLink(), true);
    assert.match(readFileSync(kept, "utf8"), /hook\.ts/);
    assert.equal(statSync(kept).mode & 0o777, 0o600);
  });
});

// ---------- what the phone is told ----------

describe("agents on the phone", () => {
  const setup = (betweenRounds = true) => {
    const store = new StateStore();
    let now = 1_000_000;
    const provider = new AgentsProvider({ store, token: TOKEN, betweenRounds: () => betweenRounds, now: () => now });
    const say = (event: string, extra: Record<string, unknown> = {}) =>
      provider.receive({ token: TOKEN, session: "s1", name: "deskdeck", who: "main", event, at: now, ...extra });
    const state = () => store.get("agents")!;
    const first = () => state().sessions[0] as AgentSession;
    const round = (playing: boolean) => store.set("show", { cs2: { ...CS2_OFF, linked: true, status: "match", playing } } as ShowState);
    return { store, provider, say, state, first, round, tick: (ms: number) => (now += ms), now: () => now };
  };

  it("calls for you only once a question has been left alone", () => {
    const a = setup();
    a.say("prompt");
    a.say("ask", { what: "Run the test suite" });
    assert.equal(a.first().state, "working", "you may be right there");
    a.tick(6000);
    a.say("waiting");
    assert.deepEqual(a.state(), {
      quiet: false,
      sessions: [{ id: "s1", name: "deskdeck", state: "permission", what: "Run the test suite", since: a.now(), seen: false }],
    });
    a.tick(1000);
    a.say("answered");
    assert.equal(a.first().state, "working");
    a.say("done");
    assert.equal(a.first().state, "done");
  });

  it("holds a question while you are alive in a round, and brings it up when you are out", () => {
    const a = setup();
    a.round(true);
    a.say("ask", { what: "Which one?", question: true });
    a.say("waiting");
    assert.equal(a.state().quiet, true);
    assert.deepEqual(callers(a.state()), []);
    assert.deepEqual(agentsFact(a.state()), { text: "1 on hold", calls: false });
    a.round(false);
    assert.equal(a.state().quiet, false);
    assert.equal(callers(a.state()).length, 1);
    assert.deepEqual(agentsFact(a.state()), { text: "deskdeck needs you", calls: true });
  });

  it("holds nothing back when you turn that off, or without CS2", () => {
    const off = setup(false);
    off.round(true);
    assert.equal(off.state().quiet, false);
    assert.equal(setup().state().quiet, false);
  });

  it("copes with hooks that arrive out of order", () => {
    const a = setup();
    a.say("prompt");
    const early = a.now();
    a.tick(100);
    a.say("answered");
    a.say("waiting", { at: early });
    assert.equal(a.first().state, "working", "you had answered already");
    a.tick(100);
    a.say("prompt");
    a.say("done", { at: early });
    assert.equal(a.first().state, "working", "the end of the turn before");
  });

  it("keeps a helper's question when the main conversation moves on", () => {
    const a = setup();
    a.say("ask", { who: "helper-1", what: "Change a.ts" });
    a.say("waiting", { who: "helper-1" });
    a.tick(10);
    a.say("answered");
    assert.equal(a.first().what, "Change a.ts");
    a.say("answered", { who: "helper-1" });
    assert.equal(a.first().state, "working");
  });

  it("asks for a yes even when it wasn't told to what", () => {
    const a = setup();
    a.say("waiting");
    assert.deepEqual([a.first().state, a.first().what], ["permission", null]);
  });

  it("stops calling once you've seen it, until there is something new", async () => {
    const a = setup();
    a.say("ask", { what: "Run the test suite" });
    a.say("waiting");
    const actions = new ActionRegistry({ deck: () => ({ actions: {} }), agents: a.provider } as never);
    await actions.run("agents.seen", { session: "s1" });
    assert.equal(a.first().seen, true);
    assert.deepEqual(callers(a.state()), []);
    a.say("waiting");
    assert.equal(a.first().seen, true, "the same question again");
    a.say("stopped", { what: "Hit the usage limit" });
    assert.equal(callers(a.state()).length, 1);
    await assert.rejects(() => actions.run("agents.seen", { session: "gone" }), /already gone/);
    await assert.rejects(() => actions.run("agents.seen"), /session/);
  });

  it("doesn't tell you what you did yourself", () => {
    const a = setup();
    a.say("interrupted");
    assert.deepEqual([a.first().state, a.first().seen], ["done", true]);
  });

  it("puts who waits for you first, then who is working, then who is done", () => {
    const a = setup();
    for (const [session, event] of [["a", "done"], ["b", "prompt"], ["c", "stopped"], ["d", "done"], ["e", "waiting"]] as const) {
      a.say(event, { session, name: session });
      a.tick(1000);
    }
    assert.deepEqual(a.state().sessions.map((s) => s.id), ["c", "e", "b", "d", "a"]);
  });

  it("forgets sessions that ended, and those it hasn't heard from in a long time", () => {
    const a = setup();
    a.say("prompt");
    a.say("done", { session: "s2" });
    a.say("prompt", { session: "s3" });
    a.say("end", { session: "s3" });
    assert.deepEqual(a.state().sessions.map((s) => s.id), ["s1", "s2"]);
    a.tick(FORGET_DONE_MS + 1);
    a.round(false);
    assert.deepEqual(a.state().sessions.map((s) => s.id), ["s1"]);
    a.tick(FORGET_MS);
    a.round(true);
    assert.deepEqual(a.state().sessions, []);
  });

  it("refuses messages that aren't from our hook", () => {
    const a = setup();
    assert.equal(a.say("prompt", { token: "guess" }), false);
    assert.equal(a.say("dance"), false);
    assert.equal(a.say("prompt", { at: "now" }), false);
    assert.equal(a.provider.receive(null), false);
    assert.deepEqual(a.state().sessions, []);
  });
});

describe("the panel's words for agents", () => {
  const s = (name: string, state: AgentSession["state"], seen = false): AgentSession => ({ id: name, name, state, what: null, since: 0, seen });

  it("says one thing on the door", () => {
    const fact = (...sessions: AgentSession[]) => agentsFact({ sessions, quiet: false }).text;
    assert.equal(agentsFact(undefined).text, "No agents running");
    assert.equal(fact(s("a", "permission"), s("b", "stopped")), "2 need you");
    assert.equal(fact(s("a", "question", true), s("b", "working")), "b is working");
    assert.equal(fact(s("a", "question", true)), "a is waiting");
    assert.equal(fact(s("a", "working"), s("b", "working")), "2 are working");
    assert.equal(fact(s("a", "done")), "a finished");
    assert.equal(callText([s("a-very-long-folder-name", "question")]), "a-very-long-fol… needs you");
  });

  it("counts time the way you would say it", () => {
    assert.deepEqual([-5, 59_000, 60_000, 3_600_000, 7_860_000].map(howLong), ["just now", "just now", "1 min", "1 h", "2 h 11 min"]);
  });
});
