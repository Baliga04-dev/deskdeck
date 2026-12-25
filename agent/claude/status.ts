// Claude Code runs this as its status line (link.ts puts it in Claude Code's settings). What it gets on stdin holds how
// much of the 5-hour and the weekly limit is gone, and those percentages and times are all this passes on.
// It has nothing to show itself. A status line that was there before goes on as it was: this starts it the way Claude
// Code would, with the same input, and leaves the printing to it.
// Like hook.ts it imports nothing from the rest of DeskDeck, to start fast, and ends quietly whatever goes wrong.
//   node status.ts [port] [--via=<Windows' node.exe>] [--then=<the other status line, packed>]
// The names of the fields: https://code.claude.com/docs/en/statusline#available-data (read on 25 December 2026)

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface Limit {
  /** 0–100. */
  used: number;
  /** Epoch ms. */
  resetsAt: number;
}

export interface Limits {
  session: Limit | null;
  week: Limit | null;
}

export interface StatusMessage extends Limits {
  /** Epoch ms when Claude Code heard these numbers. */
  at: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readLimit(raw: unknown): Limit | null {
  const used = num(obj(raw).used_percentage);
  const seconds = num(obj(raw).resets_at);
  if (used === null || seconds === null) return null;
  return { used: Math.min(100, Math.max(0, Math.round(used * 10) / 10)), resetsAt: Math.round(seconds * 1000) };
}

/** Only Pro, Max and Ultra plans have these, and only after the first reply in a session. Either can be missing. */
export function readLimits(status: unknown): Limits {
  const limits = obj(obj(status).rate_limits);
  return { session: readLimit(limits.five_hour), week: readLimit(limits.seven_day) };
}

/** What is remembered between two runs in one session. */
export interface Memo extends StatusMessage {
  /** How long Claude's servers have worked for this session, in ms: it goes up with every reply. */
  api: number | null;
  sent: boolean;
  triedAt: number;
}

/** DeskDeck is off, most likely. Knocking takes Windows a while when nobody is in, so not at every reply. */
export const RETRY_MS = 30_000;

/**
 * Claude Code runs the status line for many reasons, a reply is only one of them. A session that has been idle since this
 * morning still says what was true this morning, so numbers keep the time they were first heard.
 */
export function remember(before: Memo | null, status: unknown, now: number): Memo {
  const limits = readLimits(status);
  const api = num(obj(obj(status).cost).total_api_duration_ms);
  const none = !limits.session && !limits.week;
  // A window that is over drops out of the list. That isn't a word from Claude's servers.
  const differs = (key: "session" | "week") => limits[key] !== null && JSON.stringify(limits[key]) !== JSON.stringify(before?.[key]);
  const news = !before || (!none && (api !== before.api || differs("session") || differs("week")));
  return news ? { ...limits, api, at: now, sent: false, triedAt: before && !before.sent ? before.triedAt : 0 } : before;
}

export const isDue = (memo: Memo, now: number) => !memo.sent && now - memo.triedAt >= RETRY_MS;

/** A command as one word that no shell takes apart. */
export const pack = (command: string) => Buffer.from(command, "utf8").toString("base64url");
export const unpack = (packed: string) => Buffer.from(packed, "base64url").toString("utf8");

/**
 * The shell Claude Code runs a status line in, best guess first: sh; on Windows Git Bash, or PowerShell without it.
 * This script was started by that shell, and only a bash leaves these variables behind.
 */
export function shells(platform: string, env: Record<string, string | undefined>): string[][] {
  if (platform !== "win32") return [["/bin/sh", "-c"]];
  if (env.MSYSTEM || env.SHLVL) return [...(env.CLAUDE_CODE_GIT_BASH_PATH ? [[env.CLAUDE_CODE_GIT_BASH_PATH, "-c"]] : []), ["bash.exe", "-c"]];
  return ["pwsh.exe", "powershell.exe"].map((exe) => [exe, "-NoProfile", "-NonInteractive", "-Command"]);
}

/** Runs the status line that was there before. It prints straight to Claude Code, and how it ends is how this ends. */
function runOther(command: string, input: Buffer, [shell, ...others] = shells(process.platform, process.env)): Promise<number> {
  if (!shell) return Promise.resolve(1);
  return new Promise((resolve) => {
    const child = spawn(shell[0]!, [...shell.slice(1), command], { stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", (err: NodeJS.ErrnoException) => resolve(err.code === "ENOENT" && others.length ? runOther(command, input, others) : 1));
    child.on("exit", (code) => resolve(code ?? 1));
    // It doesn't have to read what it is given.
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}

/** One small file per session, for this user only. */
function memoFile(status: unknown): string {
  const dir = join(tmpdir(), `deskdeck-usage-${process.getuid?.() ?? "me"}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `${String(obj(status).session_id).replace(/[^\w-]/g, "").slice(0, 64)}.json`);
}

function readMemo(file: string): Memo | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Memo;
  } catch {
    return null;
  }
}

/** Sessions that ended leave their file behind. */
function sweep(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (Date.now() - statSync(join(dir, name)).mtimeMs > 2 * 24 * 3600_000) unlinkSync(join(dir, name));
  }
}

/** Straight to DeskDeck. False when it didn't take it. */
async function post(message: StatusMessage, port: number): Promise<boolean> {
  const secrets = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "config", "secrets.json"), "utf8")) as { agentsToken?: string };
  const { request } = await import("node:http");
  return new Promise((resolve) => {
    const req = request(
      // Claude Code shows the line only once this has ended, so it can't wait long.
      { host: "127.0.0.1", port, path: "/usage", method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(300) },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on("error", () => resolve(false));
    req.end(JSON.stringify({ ...message, token: secrets.agentsToken }));
  });
}

/** From WSL: DeskDeck listens on Windows, out of reach of this Linux's own localhost, so this script runs there once more. */
function relay(status: unknown, port: number, node: string): Promise<boolean> {
  const s = obj(status);
  const { five_hour, seven_day } = obj(s.rate_limits);
  return new Promise((resolve) => {
    // Named from its own folder, so no path has to be written the Windows way.
    const child = spawn(node, ["status.ts", String(port)], { cwd: import.meta.dirname, stdio: ["pipe", "ignore", "ignore"], detached: true });
    child.on("error", () => resolve(false));
    child.stdin!.on("error", () => resolve(false));
    child.stdin!.end(JSON.stringify({ session_id: s.session_id, cost: { total_api_duration_ms: obj(s.cost).total_api_duration_ms }, rate_limits: { five_hour, seven_day } }), () => resolve(true));
    // Starting Windows' Node takes a while. Nobody waits for it.
    child.unref();
  });
}

async function report(input: Buffer, port: number, via: string | undefined): Promise<void> {
  const status: unknown = JSON.parse(input.toString("utf8"));
  const file = memoFile(status);
  const before = readMemo(file);
  const now = Date.now();
  const memo = remember(before, status, now);
  if (isDue(memo, now)) {
    memo.triedAt = now;
    const { session, week, at } = memo;
    memo.sent = via ? await relay(status, port, via) : await post({ session, week, at }, port);
  } else if (memo === before) return;
  writeFileSync(file, JSON.stringify(memo));
  if (!before) sweep(dirname(file));
}

async function main(): Promise<void> {
  const [port, ...rest] = process.argv.slice(2);
  const option = (name: string) => rest.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const input = Buffer.concat(chunks);
  const packed = option("then");
  const other = packed ? runOther(unpack(packed), input) : null;
  await report(input, Number(port) || 8765, option("via")).catch(() => {});
  if (other) process.exitCode = await other;
}

if (import.meta.main) await main().catch(() => {});
