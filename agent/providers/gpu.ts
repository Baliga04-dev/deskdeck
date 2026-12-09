// NVIDIA GPU stats from one long-running `nvidia-smi -lms 2000` process.
// Only runs while a phone is connected: on Optimus laptops, polling keeps the GPU awake.

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { GpuState } from "../../shared/protocol.ts";
import { createLogger } from "../log.ts";
import type { StateStore } from "../state.ts";
import type { Provider } from "./provider.ts";

const log = createLogger("gpu");
const QUERY = "name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw";

function num(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** Parses one CSV line (noheader, nounits). MiB values become bytes. */
export function parseNvidiaSmiLine(line: string): GpuState | null {
  const parts = line.split(",").map((p) => p.trim());
  if (parts.length < 5 || !parts[0]) return null;
  const util = num(parts[1]);
  const vramUsed = num(parts[3]);
  const vramTotal = num(parts[4]);
  if (util === null || vramUsed === null || vramTotal === null) return null;
  const power = num(parts[5]);
  return {
    name: parts[0].replace(/^NVIDIA\s+/i, ""),
    util,
    temp: num(parts[2]),
    vramUsed: vramUsed * 1024 * 1024,
    vramTotal: vramTotal * 1024 * 1024,
    power: power === null ? null : Math.round(power * 10) / 10,
  };
}

export class GpuProvider implements Provider {
  readonly name = "gpu";
  #store: StateStore;
  #proc: ChildProcess | null = null;
  #running = false;
  #restart: NodeJS.Timeout | null = null;
  #state = "stopped";

  constructor(store: StateStore) {
    this.#store = store;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#spawn();
  }

  stop(): void {
    this.#running = false;
    if (this.#restart) clearTimeout(this.#restart);
    this.#restart = null;
    this.#proc?.kill();
    this.#proc = null;
    this.#state = "stopped";
  }

  status(): string {
    return this.#state;
  }

  #spawn(): void {
    const proc = spawn("nvidia-smi", [`--query-gpu=${QUERY}`, "--format=csv,noheader,nounits", "-lms", "2000"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    this.#proc = proc;
    this.#state = "starting";
    let firstGpuSeen = false;

    createInterface({ input: proc.stdout! }).on("line", (line) => {
      const gpu = parseNvidiaSmiLine(line);
      if (!gpu) return;
      // Each tick prints one line per GPU; DeskDeck shows the first NVIDIA GPU.
      if (firstGpuSeen && gpu.name !== this.#store.get("gpu")?.name) return;
      firstGpuSeen = true;
      this.#state = "running";
      this.#store.set("gpu", gpu);
    });

    proc.on("error", (err: NodeJS.ErrnoException) => {
      this.#state = err.code === "ENOENT" ? "nvidia-smi not found" : `error: ${err.message}`;
      if (err.code === "ENOENT") log.info("nvidia-smi not found; GPU widget will show no data");
    });

    proc.on("exit", () => {
      if (this.#proc !== proc) return;
      this.#proc = null;
      this.#store.set("gpu", null);
      if (!this.#running) return;
      // Missing nvidia-smi: try again rarely. Crashed: try again soon.
      const delay = this.#state === "nvidia-smi not found" ? 60_000 : 5000;
      this.#restart = setTimeout(() => this.#spawn(), delay);
    });
  }
}
