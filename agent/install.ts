// Puts DeskDeck on Windows itself, so it runs whenever the PC is on, whatever WSL or a terminal is doing: copies it to
// %LOCALAPPDATA%\DeskDeck, has Windows start it (windows-setup.ps1, which asks for an administrator once; the Startup
// folder as the fallback), gives the PC its fixed address, and starts it now.
// Run it again to update. Needs Windows' own Node (`npm run win` from WSL does that).
//   node agent/install.ts                 install or update, then start
//   node agent/install.ts --uninstall     stop it and take it out of the Startup folder

import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ROOT, loadDeck } from "./config.ts";
import { errorMessage } from "./log.ts";
import { fixedAddress, lanAddresses } from "./pairing.ts";
import { WAITING_TASK, hold, release, requestStop } from "./service.ts";

/** Replaced whole on every update. */
const CODE = ["agent", "shared", join("panel", "static")];
/** Yours: the copy in the repo wins, and a different one that was there is kept as `<name>.previous`. */
const CONFIG = ["deck.jsonc", "stream.jsonc"];
/** Made on this PC: only copied when missing, so phones stay paired and CS2 stays linked. */
const PRIVATE = ["secrets.json", "local.json"];
const BRB = join("media", "brb");
/** New code waits here until the running DeskDeck has stopped. */
const NEXT = ".next";
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };

/** The npm packages the agent needs at run time, as folders inside the project. */
export function runtimePackages(lockText: string): string[] {
  const lock = JSON.parse(lockText) as { packages: Record<string, { dev?: boolean; optional?: boolean }> };
  return Object.entries(lock.packages)
    .filter(([path, pkg]) => path.startsWith("node_modules/") && !pkg.dev && !pkg.optional)
    .map(([path]) => path);
}

function sameFile(a: string, b: string): boolean {
  return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
}

/** The slow half of an install: copies the new code next to the old one, which keeps running meanwhile. */
export function prepareDeskDeck(from: string, to: string): void {
  if (resolve(from) === resolve(to)) throw new Error("This is the installed copy. Run the install from the folder you edit DeskDeck in.");
  if (!existsSync(join(from, "panel", "static", "app.js"))) throw new Error("The phone panel isn't built yet: run `npm run build` first.");

  const packages = runtimePackages(readFileSync(join(from, "package-lock.json"), "utf8"));
  const missing = packages.filter((p) => !existsSync(join(from, p)));
  if (missing.length) throw new Error(`Some packages aren't installed (${missing[0]}): run \`npm install\` first.`);

  const next = join(to, NEXT);
  rmSync(next, REMOVE);
  for (const dir of [...CODE, ...packages]) cpSync(join(from, dir), join(next, dir), { recursive: true, preserveTimestamps: true });
  copyFileSync(join(from, "package.json"), join(next, "package.json"));
}

/** The quick half, with DeskDeck stopped: puts the prepared code in place. Returns the settings it set aside. */
export function switchDeskDeck(from: string, to: string): { kept: string[] } {
  const next = join(to, NEXT);
  for (const part of [...CODE, "node_modules", "package.json"]) {
    rmSync(join(to, part), REMOVE);
    mkdirSync(dirname(join(to, part)), { recursive: true });
    renameSync(join(next, part), join(to, part));
  }
  rmSync(next, REMOVE);

  const kept: string[] = [];
  mkdirSync(join(to, "config"), { recursive: true });
  for (const name of CONFIG) {
    const source = join(from, "config", name);
    const target = join(to, "config", name);
    if (sameFile(source, target)) continue;
    if (existsSync(target)) {
      copyFileSync(target, `${target}.previous`);
      kept.push(`${target}.previous`);
    }
    copyFileSync(source, target);
  }
  for (const name of PRIVATE) {
    const source = join(from, "config", name);
    const target = join(to, "config", name);
    if (existsSync(source) && !existsSync(target)) copyFileSync(source, target);
  }

  mkdirSync(join(to, BRB), { recursive: true });
  for (const name of readdirSync(join(from, BRB))) {
    if (!existsSync(join(to, BRB, name))) cpSync(join(from, BRB, name), join(to, BRB, name), { recursive: true });
  }
  return { kept };
}

function powershell(script: string, env: Record<string, string> = {}): string {
  // Values go in through the environment, so no path needs quoting.
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, ...env },
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

/** Windows runs what's in this folder when you sign in; Settings → Apps → Startup can switch it off. */
function shortcutPath(): string {
  return join(powershell("[Environment]::GetFolderPath('Startup')"), "DeskDeck.lnk");
}

function writeShortcut(path: string, installed: string): void {
  powershell(
    `$ErrorActionPreference = 'Stop'
     $s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:DD_LINK)
     $s.TargetPath = $env:DD_NODE
     $s.Arguments = '"' + $env:DD_SERVICE + '" --background'
     $s.WorkingDirectory = $env:DD_HOME
     $s.WindowStyle = 7
     $s.Description = 'DeskDeck: your phone as a desk panel'
     $s.Save()`,
    { DD_LINK: path, DD_NODE: process.execPath, DD_SERVICE: join(installed, "agent", "service.ts"), DD_HOME: installed },
  );
}

const SIGN_IN_TASK = "DeskDeck";

/** Runs a program without the console window Windows would otherwise flash over a game every few minutes. */
const windowless = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "conhost.exe");

/** The one-time Windows setup: what each scheduled task runs, the fixed addresses, and the page for before sign-in. */
export interface Setup {
  tasks: Record<string, string>;
  addresses: readonly string[];
  waitingPage: string;
}

/** What windows-setup.ps1 still has to do. Empty when all of it is in place. */
export function setupGaps(have: Setup, want: Setup): string[] {
  return [
    ...Object.keys(want.tasks).filter((name) => have.tasks[name]?.toLowerCase() !== want.tasks[name]!.toLowerCase()).map((name) => `task "${name}"`),
    ...want.addresses.filter((a) => !have.addresses.includes(a)).map((a) => `address ${a}`),
    ...(have.waitingPage === want.waitingPage ? [] : ["page before sign-in"]),
  ];
}

/** A folder only an administrator can change, because Windows runs what is in it before anyone has signed in. */
const protectedPage = () => join(process.env.ProgramFiles ?? "C:\\Program Files", "DeskDeck", "waiting.ts");

function wantedSetup(service: string, port: number, addresses: readonly string[]): Setup {
  return {
    tasks: { [SIGN_IN_TASK]: `${windowless()} --headless "${process.execPath}" "${service}" --background`, [WAITING_TASK]: `${process.execPath} "${protectedPage()}" ${port}` },
    addresses,
    waitingPage: readFileSync(join(import.meta.dirname, "waiting.ts"), "utf8"),
  };
}

function readSetup(): Setup {
  // A task you may not see and a task that isn't there look the same, and both need the setup.
  const found = powershell(
    `foreach ($name in $env:DD_TASKS -split '\\|') {
       $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
       if ($task) { "$name|$($task.Actions[0].Execute) $($task.Actions[0].Arguments)" }
     }
     exit 0`,
    { DD_TASKS: [SIGN_IN_TASK, WAITING_TASK].join("|") },
  );
  const tasks = Object.fromEntries(found.split(/\r?\n/).filter(Boolean).map((line) => line.split("|") as [string, string]));
  const page = protectedPage();
  return { tasks, addresses: lanAddresses().map((a) => a.address), waitingPage: existsSync(page) ? readFileSync(page, "utf8") : "" };
}

/** Runs windows-setup.ps1 as administrator: Windows shows its own question first. Returns what to tell the user. */
function elevate(script: string, args: Record<string, string>, remove = false): { ok: boolean; notes: string[] } {
  const report = join(tmpdir(), `deskdeck-setup-${process.pid}.json`);
  const list = Object.entries({ ...args, Report: report }).map(([key, value]) => `-${key} "${value}"`);
  try {
    powershell(
      `$ErrorActionPreference = 'Stop'
       Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList $env:DD_ARGS`,
      { DD_ARGS: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", `"${script}"`, ...list, ...(remove ? ["-Remove"] : [])].join(" ") },
    );
    return JSON.parse(readFileSync(report, "utf8").replace(/^\uFEFF/, "")) as { ok: boolean; notes: string[] };
  } catch {
    return { ok: false, notes: ["Windows asked for permission and didn't get it."] };
  } finally {
    rmSync(report, { force: true });
  }
}

interface Health {
  version?: string;
  live?: boolean;
}

/** Stops an update that would take the deck away in the middle of a stream. */
export function refuseWhileLive(running: Health | null): void {
  if (running?.live) throw new Error("You're live or recording, and updating takes the deck away for a few seconds. Run this again afterwards.");
}

async function health(port: number, timeoutMs = 1500): Promise<Health | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return (await res.json()) as Health;
  } catch {
    return null;
  }
}

async function until<T>(check: () => Promise<T | null>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result !== null || Date.now() > deadline) return result;
    await new Promise((next) => setTimeout(next, 250));
  }
}

async function install(installed: string): Promise<void> {
  const deck = loadDeck(join(ROOT, "config", "deck.jsonc"));
  if (!deck.deck) throw new Error(`config/deck.jsonc has problems:\n  - ${deck.errors.join("\n  - ")}`);
  const { port, addresses } = deck.deck.server;

  // Patient, because a PC that is gaming and streaming answers slowly, and no answer reads as "not running".
  const checkLive = async () => refuseWhileLive(await health(port, 5000));
  await checkLive();
  prepareDeskDeck(ROOT, installed);

  // Before stopping anything: the deck keeps running while Windows waits for your answer.
  const want = wantedSetup(join(installed, "agent", "service.ts"), port, addresses);
  const notes: string[] = [];
  if (setupGaps(readSetup(), want).length) {
    console.log("\n  Windows is asking for permission (look for its shield in the taskbar): choose Yes.");
    console.log("  It is for starting with Windows, coming back when it stops, and keeping the same address. You won't be asked again.");
    notes.push(
      ...elevate(join(installed, NEXT, "agent", "windows-setup.ps1"), {
        Addresses: addresses.join(","),
        Node: process.execPath,
        Service: join(installed, "agent", "service.ts"),
        Port: String(port),
        User: `${process.env.USERDOMAIN}\\${process.env.USERNAME}`,
      }).notes,
    );
  }
  const gaps = setupGaps(readSetup(), want);

  await checkLive();
  hold(installed);
  try {
    await swap(installed, port, gaps, notes, addresses);
  } finally {
    release(installed);
  }
}

/** Takes the running deck down, puts the new one in its place and starts it. */
async function swap(installed: string, port: number, gaps: string[], notes: string[], addresses: readonly string[]): Promise<void> {
  await requestStop();
  const portFree = async () => ((await health(port)) === null ? true : null);
  if (!(await until(portFree, 3000))) {
    throw new Error(`Another DeskDeck is answering on port ${port}, started by hand. Close it, then run this again.`);
  }

  const { kept } = switchDeskDeck(ROOT, installed);
  const shortcut = shortcutPath();
  writeShortcut(shortcut, installed);
  release(installed);
  // Started by Windows, exactly as at sign-in, so it doesn't belong to this terminal.
  if (gaps.some((gap) => gap.startsWith("task"))) spawn("explorer.exe", [shortcut], { detached: true, stdio: "ignore" }).unref();
  else execFileSync("schtasks.exe", ["/Run", "/TN", SIGN_IN_TASK], { windowsHide: true, stdio: "ignore" });

  const running = await until(() => health(port), 20_000);
  if (!running) throw new Error(`Installed, but it isn't answering yet. Look in ${join(installed, "logs", "deskdeck.log")}`);

  const fixed = fixedAddress(addresses);
  const address = fixed ?? lanAddresses()[0]?.address;
  console.log(`\n  DeskDeck ${running.version} is running, and starts by itself with Windows.`);
  if (address) console.log(`  On the phone:  http://${address}:${port}${fixed ? "  (always this one)" : "  (your router may change it)"}`);
  console.log(`  Pair a phone:  http://127.0.0.1:${port}/pair (on this PC)`);
  console.log(`  Installed in:  ${installed}`);
  if (gaps.length) console.log(`  Not set up:    ${gaps.join(", ")}. Run this again and choose Yes when Windows asks.`);
  for (const note of notes) console.log(`  Note:          ${note}`);
  for (const path of kept) console.log(`  Your settings there were different; the old ones are in ${path}`);
  console.log("");
}

async function uninstall(installed: string): Promise<void> {
  hold(installed);
  await requestStop();
  rmSync(shortcutPath(), { force: true });
  const addresses = loadDeck(join(installed, "config", "deck.jsonc")).deck?.server.addresses ?? [];
  if (Object.values(readSetup().tasks).some(Boolean)) {
    console.log("\n  Windows is asking for permission to take the start-up tasks and the fixed address away: choose Yes.");
    for (const note of elevate(join(installed, "agent", "windows-setup.ps1"), { Addresses: addresses.join(",") }, true).notes) console.log(`  Note: ${note}`);
  }
  release(installed);
  const left = Object.values(readSetup().tasks).some(Boolean);
  console.log(left ? "\n  DeskDeck's start-up tasks are still there, so Windows will start it again. Run this again and choose Yes." : "\n  DeskDeck is stopped and won't start by itself any more.");
  console.log(`  Its folder, with your pairing code and pictures, is still there: ${installed}\n`);
}

if (import.meta.main) {
  const { values: flags } = parseArgs({ options: { uninstall: { type: "boolean", default: false } } });
  try {
    if (process.platform !== "win32" || !process.env.LOCALAPPDATA) {
      throw new Error("This needs Windows' own Node. From WSL: npm run win");
    }
    const installed = join(process.env.LOCALAPPDATA, "DeskDeck");
    await (flags.uninstall ? uninstall(installed) : install(installed));
  } catch (err) {
    console.error(`\n  ${errorMessage(err)}\n`);
    process.exitCode = 1;
  }
}
