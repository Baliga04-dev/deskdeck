// Keeps DeskDeck running in the background: starts the agent, starts it again whenever it stops, and writes
// what it prints to logs/deskdeck.log. Windows starts this at sign-in (see install.ts).
//   node agent/service.ts                    run (until told to stop)
//   node agent/service.ts --background       start a windowless copy of this and return at once
//   node agent/service.ts --take-over        stop the one that's running and run instead
//   node agent/service.ts --before-sign-in   run from Windows' start until someone signs in (and takes over)
//   node agent/service.ts --stop             stop the one that's running

import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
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

/**
 * Owns the control pipe, or null when another service does. With `takeOver` the other one is asked to leave, and
 * asked again if a third got in between: the one for the signed-in desktop has to win.
 */
export async function claim(pipe: string, takeOver: boolean, onStop: () => Promise<void>, tries = 5): Promise<Server | null> {
  for (let i = 0; i < tries; i++) {
    const control = await listenForStop(pipe, onStop);
    if (control || !takeOver) return control;
    await requestStop(pipe);
  }
  return null;
}

async function run(opts: { takeOver: boolean; beforeSignIn: boolean }): Promise<void> {
  const log = new LogFile(LOG_PATH);
  const supervisor = new Supervisor({
    log,
    start: () =>
      spawn(process.execPath, [join(ROOT, "agent", "main.ts"), "--no-qr", ...(opts.beforeSignIn ? ["--before-sign-in"] : [])], {
        cwd: ROOT,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      }),
  });
  const control = await claim(CONTROL_PIPE, opts.takeOver, async () => {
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
  log.line(`started with Node ${process.version} in ${ROOT}${opts.beforeSignIn ? ", before sign-in" : ""}`);
  supervisor.start();
}

if (import.meta.main) {
  const { values: flags } = parseArgs({
    options: {
      background: { type: "boolean", default: false },
      "take-over": { type: "boolean", default: false },
      "before-sign-in": { type: "boolean", default: false },
      stop: { type: "boolean", default: false },
    },
  });
  if (flags.stop) {
    console.log((await requestStop()) ? "DeskDeck stopped." : "DeskDeck wasn't running in the background.");
  } else if (flags.background) {
    spawn(process.execPath, [import.meta.filename, ...(flags["take-over"] ? ["--take-over"] : [])], { cwd: ROOT, detached: true, windowsHide: true, stdio: "ignore" }).unref();
  } else {
    await run({ takeOver: flags["take-over"], beforeSignIn: flags["before-sign-in"] });
  }
}
