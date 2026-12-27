// Tells Claude Code to let DeskDeck know when a session starts working, asks something, or finishes, and how much of
// your usage limits is gone. It adds hooks and a status line to Claude Code's own settings file and leaves everything
// else in there as it was. A status line of your own keeps working: DeskDeck's goes in front of it and starts it.
//   npm run agents                  link Claude Code here; from WSL, also the one on Windows
//   npm run agents -- --remove      take all of it out again

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { join, win32 } from "node:path";
import { parseArgs } from "node:util";
import { ROOT, loadDeck } from "../config.ts";
import { errorMessage } from "../log.ts";
import { pack, unpack } from "./status.ts";

/** Run in the background, so Claude never waits for DeskDeck. */
const EVENTS = ["UserPromptSubmit", "Elicitation", "ElicitationResult", "Notification", "PostToolBatch", "Stop", "StopFailure", "Interrupt"];
/**
 * Not in the background, because only then may it answer. Claude Code shows its own question at the same time and takes
 * whichever answer comes first. It may wait as long as DeskDeck remembers a session: 12 hours.
 */
const ASK_EVENT = "PermissionRequest";
const ASK_TIMEOUT_S = 12 * 3600;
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
  for (const event of [...EVENTS, ASK_EVENT, LAST_EVENT]) {
    const how = event === LAST_EVENT ? { timeout: 5 } : event === ASK_EVENT ? { timeout: ASK_TIMEOUT_S } : { async: true };
    const hook = { type: "command", command, args, ...how };
    const group = MATCHERS[event] ? { matcher: MATCHERS[event], hooks: [hook] } : { hooks: [hook] };
    const others = hooks[event];
    hooks[event] = [...(Array.isArray(others) ? others : []), group];
  }
  return { ...clean, hooks };
}

/** How to start status.ts from where Claude Code runs. */
export interface StatusCommand {
  node: string;
  script: string;
  port: number;
  /** In WSL: Windows' node.exe, which can reach DeskDeck. */
  via?: string;
}

/**
 * A path as one word for sh, Git Bash and PowerShell alike: a status line has no list form, so it goes through one of
 * them. PowerShell only runs a quoted program when the word doesn't begin with the quote, hence `C:/'Program Files/...'`.
 * It also takes curly quotes for quotes.
 */
export function shellWord(path: string): string {
  const [, start, rest] = /^((?:[A-Za-z]:)?\/?)(.*)$/s.exec(path.replace(/^[A-Za-z]:\\.*$/s, (p) => p.replaceAll("\\", "/")))!;
  if (/^[\w./-]*$/.test(rest!)) return start! + rest!;
  return start! + rest!.replace(/['\u2018-\u201b]+|[^'\u2018-\u201b]+/g, (run) => (/^['\u2018-\u201b]/.test(run) ? `"${run}"` : `'${run}'`));
}

const WORD = `(?:'[^']*'|"[^"]*"|[^\\s'"])+`;
const OUR_LINE = new RegExp(`^${WORD} (${WORD}) \\d+(?: --via=${WORD})?(?: --then=([\\w-]+))?$`);

/** null when it isn't DeskDeck's status line. `other` is the one DeskDeck's starts, if there was one. */
function readOurLine(command: string): { other: string | null } | null {
  const [, script, other] = OUR_LINE.exec(command) ?? [];
  if (!script || !/\/agent\/claude\/status\.ts$/.test(script.replace(/['"]/g, ""))) return null;
  return { other: other ? unpack(other) : null };
}

const isLine = (v: unknown): v is { command: string } => isObj(v) && typeof v.command === "string" && v.command.trim() !== "";

/** The settings with DeskDeck's status line, which starts the one that was there. */
export function withStatusLine(settings: Obj, { node, script, port, via }: StatusCommand): Obj {
  const line = settings.statusLine;
  // Something there that isn't a status line as we know it: not ours to replace.
  if (line !== undefined && !isLine(line)) return settings;
  const ours = line && readOurLine(line.command);
  const other = ours ? ours.other : (line?.command ?? null);
  const command = [shellWord(node), shellWord(script), port, ...(via ? [`--via=${shellWord(via)}`] : []), ...(other ? [`--then=${pack(other)}`] : [])].join(" ");
  return { ...settings, statusLine: { ...(line ?? { type: "command" }), command } };
}

/** The settings with the status line that was there before DeskDeck's. One you have set since then stays. */
export function withoutStatusLine(settings: Obj): Obj {
  const line = settings.statusLine;
  const ours = isLine(line) ? readOurLine(line.command) : null;
  if (!ours) return settings;
  if (ours.other !== null) return { ...settings, statusLine: { ...(line as Obj), command: ours.other } };
  const { statusLine: _ours, ...rest } = settings;
  return rest;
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
  // In one step, so Claude Code never reads half a file. The file can be a link to one you keep elsewhere, and be yours alone to read.
  const file = existsSync(path) ? realpathSync(path) : path;
  writeFileSync(`${file}.deskdeck-new`, JSON.stringify(after, null, 2) + "\n", existsSync(file) ? { mode: statSync(file).mode } : {});
  renameSync(`${file}.deskdeck-new`, file);
  return true;
}

const isWsl = () => process.platform === "linux" && /microsoft/i.test(release());
const windows = (command: string, args: string[]) => execFileSync(command, args, { cwd: "/mnt/c", encoding: "utf8" }).trim();

function commands(port: number): { hook: HookCommand; status: StatusCommand } {
  const parts = (root: string, path = join) => ({ hook: path(root, "agent", "claude", "hook.ts"), status: path(root, "agent", "claude", "status.ts") });
  const missing = () => new Error("DeskDeck on Windows doesn't have this part yet. Run `npm run win` first, then this again.");
  if (isWsl()) {
    // DeskDeck listens on Windows, out of reach of this Linux's own localhost: Windows' Node knocks for us.
    const node = execFileSync("sh", ["-c", "command -v node.exe"], { encoding: "utf8" }).trim();
    const scripts = parts(win32.join(windows("cmd.exe", ["/d", "/c", "echo %LOCALAPPDATA%"]), "DeskDeck"), win32.join);
    const status = windows("wslpath", ["-u", scripts.status]);
    if (!existsSync(status)) throw missing();
    // A status line of your own is a Linux one, so ours starts in Linux too.
    // Windows programs only get the variables named in WSLENV: the hook looks at these two (isAttended).
    const pass = "WSLENV=CLAUDE_CODE_SESSION_ATTENDED:CLAUDE_CODE_ENTRYPOINT";
    return { hook: { command: "/usr/bin/env", args: [pass, node, scripts.hook, String(port)] }, status: { node: process.execPath, script: status, port, via: node } };
  }
  // The copy that starts with Windows, when there is one: this folder may move.
  const installed = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "DeskDeck") : "";
  const scripts = parts(installed && existsSync(join(installed, "agent", "claude")) ? installed : ROOT);
  if (!existsSync(scripts.status)) throw missing();
  return { hook: { command: process.execPath, args: [scripts.hook, String(port)] }, status: { node: process.execPath, script: scripts.status, port } };
}

function main(): void {
  const { values } = parseArgs({ options: { remove: { type: "boolean", default: false } } });
  const where = process.platform === "win32" ? "on Windows" : isWsl() ? "in WSL" : "on this computer";
  const folder = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const { deck, errors } = loadDeck();
  if (!deck) throw new Error(`config/deck.jsonc has problems:\n  - ${errors.join("\n  - ")}`);
  const link = values.remove ? null : commands(deck.server.port);

  if (!existsSync(folder)) {
    console.log(`Claude Code hasn't been used ${where}, so there is nothing to link.`);
  } else {
    let own = false;
    const changed = editSettings(join(folder, "settings.json"), (s) => {
      if (!link) return withoutHooks(withoutStatusLine(s));
      own = withoutStatusLine(s).statusLine !== undefined;
      return withHooks(withStatusLine(s, link.status), link.hook);
    });
    if (!link) console.log(changed ? `Claude Code ${where} no longer tells DeskDeck anything.` : `Claude Code ${where} wasn't linked.`);
    else console.log(changed ? `Linked Claude Code ${where}. Sessions you start from now on show up on the Agents page, with how much of your limits is gone.${own ? " Your own status line stays as it is." : ""}` : `Claude Code ${where} was already linked.`);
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
