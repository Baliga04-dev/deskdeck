// Runs pshost.ps1 as one long-lived child process and talks to it in JSON lines.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createLogger } from "../log.ts";

const log = createLogger("pshost");
const SCRIPT = join(import.meta.dirname, "pshost.ps1");
const READY_TIMEOUT_MS = 20_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PsHost {
  #proc: ChildProcessWithoutNullStreams | null = null;
  #pending = new Map<number, Pending>();
  #nextId = 1;
  #running = false;
  #ready: Promise<void> | null = null;
  #backoffMs = 1000;
  #restartTimer: NodeJS.Timeout | null = null;

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#spawn();
  }

  stop(): void {
    this.#running = false;
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    this.#restartTimer = null;
    this.#proc?.kill();
    this.#proc = null;
    this.#ready = null;
    this.#failAll(new Error("Windows helper stopped"));
  }

  async request<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs = 3000): Promise<T> {
    if (!this.#running || !this.#proc || !this.#ready) throw new Error("Windows helper is not running");
    await this.#ready;
    const proc = this.#proc;
    if (!proc) throw new Error("Windows helper is not running");
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Windows helper did not answer "${cmd}" in time`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      proc.stdin.write(JSON.stringify({ id, cmd, args: args ?? {} }) + "\n");
    });
  }

  #spawn(): void {
    const proc = spawn(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT],
      // A UNC working directory (the agent may live in WSL) upsets PowerShell, so use a local one.
      { cwd: process.env.SystemRoot ?? "C:\\Windows", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.#proc = proc;

    let markReady!: () => void;
    let markFailed!: (err: Error) => void;
    this.#ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      markFailed = reject;
    });
    this.#ready.catch(() => {}); // handled by callers awaiting it
    const readyTimer = setTimeout(() => markFailed(new Error("Windows helper took too long to start")), READY_TIMEOUT_MS);

    createInterface({ input: proc.stdout }).on("line", (line) => {
      let msg: { ready?: boolean; id?: number; ok?: boolean; result?: unknown; error?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        log.warn(`ignored output: ${line.slice(0, 200)}`);
        return;
      }
      if (msg.ready) {
        clearTimeout(readyTimer);
        this.#backoffMs = 1000;
        log.info("Windows helper ready");
        markReady();
        return;
      }
      const pending = msg.id === undefined ? undefined : this.#pending.get(msg.id);
      if (!pending || msg.id === undefined) return;
      this.#pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.ok) pending.resolve(msg.result ?? null);
      else pending.reject(new Error(msg.error ?? "Windows helper error"));
    });

    createInterface({ input: proc.stderr }).on("line", (line) => {
      if (line.trim()) log.warn(line.trim());
    });

    // Asked something just as it died: "exit" says so in a moment. With nobody listening it would end the agent too.
    proc.stdin.on("error", () => {});

    proc.on("error", (err) => {
      clearTimeout(readyTimer);
      markFailed(err);
      log.error("could not start powershell.exe", err);
    });

    proc.on("exit", (code) => {
      clearTimeout(readyTimer);
      markFailed(new Error("Windows helper exited"));
      if (this.#proc !== proc) return;
      this.#proc = null;
      this.#failAll(new Error("Windows helper exited"));
      if (!this.#running) return;
      log.warn(`Windows helper exited (code ${code}); restarting in ${this.#backoffMs / 1000}s`);
      this.#restartTimer = setTimeout(() => this.#spawn(), this.#backoffMs);
      this.#backoffMs = Math.min(this.#backoffMs * 2, 30_000);
    });
  }

  #failAll(err: Error): void {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.#pending.delete(id);
    }
  }
}
