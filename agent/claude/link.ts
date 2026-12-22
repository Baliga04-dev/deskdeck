// Tells Claude Code to let DeskDeck know when a session starts working, asks something, or finishes.
// It adds hooks to Claude Code's own settings file and leaves everything else in there as it was.
//   npm run agents                  link Claude Code here; from WSL, also the one on Windows
//   npm run agents -- --remove      take the hooks out again

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { join, win32 } from "node:path";
import { parseArgs } from "node:util";
import { ROOT, loadDeck } from "../config.ts";
import { errorMessage } from "../log.ts";

/** Run in the background, so Claude never waits for DeskDeck. */
const EVENTS = ["UserPromptSubmit", "PermissionRequest", "Elicitation", "ElicitationResult", "Notification", "PostToolBatch", "Stop", "StopFailure", "Interrupt"];
/** Claude Code is about to close and would take a background hook down with it. */
const LAST_EVENT = "SessionEnd";
const MATCHERS: Record<string, string> = { Notification: "permission_prompt|elicitation_dialog|elicitation_url_dialog" };

/** How to start hook.ts from where Claude Code runs. Without a shell, so no path needs quoting. */
export interface HookCommand {
  command: string;
  args: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const isOurs = (hook: unknown) => isObj(hook) && Array.isArray(hook.args) && hook.args.some((a) => /[\\/]agent[\\/]claude[\\/]hook\.ts$/.test(String(a)));

/** The settings without DeskDeck's hooks, and without the empty lists they would leave behind. */
export function withoutHooks(settings: Obj): Obj {
  if (!isObj(settings.hooks)) return settings;
  const hooks: Obj = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = groups.flatMap((group: unknown) => {
      if (!isObj(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      const others = group.hooks.filter((h) => !isOurs(h));
      return others.length ? [{ ...group, hooks: others }] : [];
    });
    if (kept.length) hooks[event] = kept;
  }
  const { hooks: _old, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

/** The settings with DeskDeck's hooks in them once, next to any others. */
export function withHooks(settings: Obj, { command, args }: HookCommand): Obj {
  const clean = withoutHooks(settings);
  const hooks: Obj = isObj(clean.hooks) ? { ...clean.hooks } : {};
  for (const event of [...EVENTS, LAST_EVENT]) {
    const hook = event === LAST_EVENT ? { type: "command", command, args, timeout: 5 } : { type: "command", command, args, async: true };
    const group = MATCHERS[event] ? { matcher: MATCHERS[event], hooks: [hook] } : { hooks: [hook] };
    const others = hooks[event];
    hooks[event] = [...(Array.isArray(others) ? others : []), group];
  }
  return { ...clean, hooks };
}

/** Changes the settings file, keeping a copy of the one that was there. Returns whether anything changed. */
export function editSettings(path: string, edit: (settings: Obj) => Obj): boolean {
  const before = existsSync(path) ? readFileSync(path, "utf8").replace(/^\uFEFF/, "") : "";
  let settings: unknown;
  try {
    settings = before.trim() ? JSON.parse(before) : {};
  } catch {
    throw new Error(`${path} isn't valid JSON, so I left it alone. Fix it and run this again.`);
  }
  if (!isObj(settings)) throw new Error(`${path} doesn't hold a settings object, so I left it alone.`);
  const after = edit(settings);
  if (JSON.stringify(after) === JSON.stringify(settings)) return false;
  if (before) copyFileSync(path, `${path}.before-deskdeck`);
  // In one step, so Claude Code never reads half a file.
  writeFileSync(`${path}.deskdeck-new`, JSON.stringify(after, null, 2) + "\n");
  renameSync(`${path}.deskdeck-new`, path);
  return true;
}

const isWsl = () => process.platform === "linux" && /microsoft/i.test(release());
const windows = (command: string, args: string[]) => execFileSync(command, args, { cwd: "/mnt/c", encoding: "utf8" }).trim();

function hookCommand(port: number): HookCommand {
  const args = (root: string) => [(isWsl() ? win32.join : join)(root, "agent", "claude", "hook.ts"), String(port)];
  if (isWsl()) {
    // DeskDeck listens on Windows, out of reach of this Linux's own localhost: Windows' Node knocks for us.
    const node = execFileSync("sh", ["-c", "command -v node.exe"], { encoding: "utf8" }).trim();
    const installed = win32.join(windows("cmd.exe", ["/d", "/c", "echo %LOCALAPPDATA%"]), "DeskDeck");
    const command = { command: node, args: args(installed) };
    if (!existsSync(windows("wslpath", ["-u", command.args[0]!]))) throw new Error("DeskDeck on Windows doesn't have this part yet. Run `npm run win` first, then this again.");
    return command;
  }
  // The copy that starts with Windows, when there is one: this folder may move.
  const installed = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "DeskDeck") : "";
  return { command: process.execPath, args: args(installed && existsSync(join(installed, "agent", "claude")) ? installed : ROOT) };
}

function main(): void {
  const { values } = parseArgs({ options: { remove: { type: "boolean", default: false } } });
  const where = process.platform === "win32" ? "on Windows" : isWsl() ? "in WSL" : "on this computer";
  const folder = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const { deck, errors } = loadDeck();
  if (!deck) throw new Error(`config/deck.jsonc has problems:\n  - ${errors.join("\n  - ")}`);
  const command = values.remove ? null : hookCommand(deck.server.port);

  if (!existsSync(folder)) {
    console.log(`Claude Code hasn't been used ${where}, so there is nothing to link.`);
  } else {
    const changed = editSettings(join(folder, "settings.json"), (s) => (command ? withHooks(s, command) : withoutHooks(s)));
    if (!command) console.log(changed ? `Claude Code ${where} no longer tells DeskDeck anything.` : `Claude Code ${where} wasn't linked.`);
    else console.log(changed ? `Linked Claude Code ${where}. Sessions you start from now on show up on the Agents page.` : `Claude Code ${where} was already linked.`);
  }

  if (isWsl()) {
    const script = windows("wslpath", ["-w", join(import.meta.dirname, "link.ts")]);
    execFileSync("node.exe", [script, ...process.argv.slice(2)], { cwd: "/mnt/c", stdio: "inherit" });
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error(errorMessage(err));
    process.exitCode = 1;
  }
}
