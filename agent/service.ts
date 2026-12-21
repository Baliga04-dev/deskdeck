// Keeps DeskDeck running in the background: starts the agent, starts it again whenever it stops, and writes
// what it prints to logs/deskdeck.log. Windows starts this at sign-in, and looks every few minutes whether it is still
// there (see install.ts).
//   node agent/service.ts                 run (until told to stop)
//   node agent/service.ts --background    start a windowless copy of this, unless one runs already, and return at once
//   node agent/service.ts --stop          stop the one that's running (Windows brings it back within minutes)

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { errorMessage } from "./log.ts";

const ROOT = resolve(import.meta.dirname, "..");
export const LOG_PATH = join(ROOT, "logs", "deskdeck.log");
/** Named, so a second copy notices the first, and an update can ask it to stop. */
export const CONTROL_PIPE = "\\\\.\\pipe\\deskdeck-service";

const MIN_WAIT_MS = 1000;
const MAX_WAIT_MS = 30_000;
/** An agent that ran this long was healthy, so the next stop is a fresh problem. */
const HEALTHY_MS = 60_000;
const STOP_GRACE_MS = 3000;
const MAX_LOG_BYTES = 1_000_000;

/** How long to wait before starting the agent again: quick at first, slower while it keeps failing. */
export function nextWait(previousMs: number, ranForMs: number): number {
  if (previousMs === 0 || ranForMs >= HEALTHY_MS) return MIN_WAIT_MS;
  return Math.min(previousMs * 2, MAX_WAIT_MS);
}

/** Appends to a file and starts a new one when it gets big, keeping the one before as `<name>.old`. */
export class LogFile {
  #path: string;
  #maxBytes: number;

  constructor(path: string, maxBytes = MAX_LOG_BYTES) {
    this.#path = path;
    this.#maxBytes = maxBytes;
    mkdirSync(dirname(path), { recursive: true });
  }

  write(text: string): void {
    // A full disk or a locked file must not take the deck down with it.
    try {
      if ((statSync(this.#path, { throwIfNoEntry: false })?.size ?? 0) > this.#maxBytes) renameSync(this.#path, `${this.#path}.old`);
      appendFileSync(this.#path, text);
    } catch {}
  }

  line(message: string): void {
    this.write(`${new Date().toISOString()} [service] ${message}\n`);
  }
}

export interface SupervisorOptions {
  /** Starts the agent. With an IPC channel, closing the channel asks it to shut down tidily. */
  start: () => ChildProcess;
  log: Pick<LogFile, "write" | "line">;
  wait?: (previousMs: number, ranForMs: number) => number;
  stopGraceMs?: number;
}

export class Supervisor {
  #opts: SupervisorOptions;
  #child: ChildProcess | null = null;
  #timer: NodeJS.Timeout | null = null;
  #waitMs = 0;
  #stopping = false;

  constructor(opts: SupervisorOptions) {
    this.#opts = opts;
  }

  start(): void {
    if (this.#stopping || this.#child) return;
    const startedAt = Date.now();
    const child = this.#opts.start();
    this.#child = child;
    child.stdout?.on("data", (chunk: Buffer) => this.#opts.log.write(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => this.#opts.log.write(chunk.toString()));

    // "error" without "exit" means it never started; with both, only the first counts.
    let over = false;
    const ended = (why: string) => {
      if (over) return;
      over = true;
      this.#child = null;
      if (this.#stopping) return;
      this.#waitMs = (this.#opts.wait ?? nextWait)(this.#waitMs, Date.now() - startedAt);
      this.#opts.log.line(`the agent stopped (${why}): starting it again in ${this.#waitMs / 1000} s`);
      this.#timer = setTimeout(() => this.start(), this.#waitMs);
    };
    child.once("exit", (code, signal) => ended(signal ?? `code ${code}`));
    child.once("error", (err) => ended(errorMessage(err)));
  }

  /** Stops the agent for good; resolves once it is gone. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer) clearTimeout(this.#timer);
    const child = this.#child;
    if (!child) return;
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    if (child.connected) child.disconnect();
    else child.kill();
    const force = setTimeout(() => child.kill("SIGKILL"), this.#opts.stopGraceMs ?? STOP_GRACE_MS);
    await gone;
    clearTimeout(force);
  }
}

/** Answers "stop" on the control pipe. Null when another DeskDeck service already owns it. */
export function listenForStop(pipe: string, onStop: () => Promise<void>): Promise<Server | null> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", async (data) => {
        if (data.toString().trim() !== "stop") return socket.end("unknown\n");
        await onStop();
        socket.end("stopped\n");
      });
    });
    server.once("error", (err: NodeJS.ErrnoException) => (err.code === "EADDRINUSE" ? done(null) : fail(err)));
    server.listen(pipe, () => done(server));
  });
}

/** Asks the running service to stop. True once it has, false when none was running. */
export function requestStop(pipe = CONTROL_PIPE, timeoutMs = 10_000): Promise<boolean> {
  return new Promise((done, fail) => {
    const socket = createConnection(pipe);
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error("DeskDeck is running but did not stop when asked"));
    }, timeoutMs);
    const finish = (result: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      done(result);
    };
    socket.once("connect", () => socket.write("stop\n"));
    socket.once("data", () => finish(true));
    socket.once("close", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** Whether a DeskDeck service owns the control pipe. Asks nothing of it. */
export function isRunning(pipe = CONTROL_PIPE): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection(pipe);
    const finish = (result: boolean) => {
      socket.destroy();
      done(result);
    };
    socket.once("connect", () => finish(true));
    // Anything but "nobody there" (a busy pipe, say) means someone is.
    socket.once("error", (err: NodeJS.ErrnoException) => finish(err.code !== "ENOENT" && err.code !== "ECONNREFUSED"));
  });
}

/** An update that died halfway must not keep the deck away for good. */
const HOLD_MS = 5 * 60_000;
const holdPath = (root: string) => join(root, "logs", "updating");

/** While an update swaps the files, Windows' regular look must not start the deck from half of them. */
export function hold(root: string): void {
  mkdirSync(dirname(holdPath(root)), { recursive: true });
  writeFileSync(holdPath(root), "");
}

export function release(root: string): void {
  rmSync(holdPath(root), { force: true });
}

export function isHeld(root: string, now = Date.now()): boolean {
  const since = statSync(holdPath(root), { throwIfNoEntry: false })?.mtimeMs;
  return since !== undefined && Math.abs(now - since) < HOLD_MS;
}

/** The scheduled task that runs waiting.ts until someone signs in (windows-setup.ps1). */
export const WAITING_TASK = "DeskDeck before sign-in";

/** Someone is signed in, so the page that waits for that has to let go of the port. */
function endWaitingPage(): Promise<void> {
  if (process.platform !== "win32") return Promise.resolve();
  return new Promise((done) => execFile("schtasks.exe", ["/End", "/TN", WAITING_TASK], { windowsHide: true }, () => done()));
}

async function run(): Promise<void> {
  const log = new LogFile(LOG_PATH);
  const supervisor = new Supervisor({
    log,
    start: () =>
      spawn(process.execPath, [join(ROOT, "agent", "main.ts"), "--no-qr"], {
        cwd: ROOT,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      }),
  });
  const control = await listenForStop(CONTROL_PIPE, async () => {
    log.line("asked to stop");
    await supervisor.stop();
    control?.close();
    // Let the answer out before leaving.
    setTimeout(() => process.exit(0), 200);
  });
  if (!control) {
    log.line("already running, so this second copy is leaving");
    return;
  }
  log.line(`started with Node ${process.version} in ${ROOT}`);
  await endWaitingPage();
  supervisor.start();
}

if (import.meta.main) {
  const { values: flags } = parseArgs({
    options: { background: { type: "boolean", default: false }, stop: { type: "boolean", default: false } },
  });
  if (flags.stop) {
    console.log((await requestStop()) ? "DeskDeck stopped. If it starts with Windows, it is back within a few minutes." : "DeskDeck wasn't running in the background.");
  } else if (flags.background) {
    // Windows runs this every few minutes, so it is quick and says nothing when there is nothing to do.
    if (!isHeld(ROOT) && !(await isRunning())) spawn(process.execPath, [import.meta.filename], { cwd: ROOT, detached: true, windowsHide: true, stdio: "ignore" }).unref();
  } else {
    await run();
  }
}
