// CPU, RAM, disks and uptime, from Node's own os / fs APIs (works on every OS).

import { statfs } from "node:fs/promises";
import os from "node:os";
import type { StateStore } from "../state.ts";
import { Poller, type Provider } from "./provider.ts";

interface CpuTimes {
  idle: number;
  total: number;
}

function readCpuTimes(): CpuTimes[] {
  return os.cpus().map(({ times }) => ({
    idle: times.idle,
    total: times.user + times.nice + times.sys + times.idle + times.irq,
  }));
}

/** Percent busy per core between two samples. */
export function cpuUsage(prev: CpuTimes[], next: CpuTimes[]): number[] {
  return next.map((n, i) => {
    const p = prev[i];
    if (!p) return 0;
    const total = n.total - p.total;
    const idle = n.idle - p.idle;
    return total <= 0 ? 0 : Math.max(0, Math.min(100, Math.round(((total - idle) / total) * 1000) / 10));
  });
}

export class SystemProvider implements Provider {
  readonly name = "system";
  #store: StateStore;
  #disks: () => string[];
  #prev = readCpuTimes();
  #poller = new Poller(1000, () => this.#tick());

  constructor(store: StateStore, disks: () => string[]) {
    this.#store = store;
    this.#disks = disks;
  }

  start(): void {
    this.#prev = readCpuTimes();
    this.#poller.start();
  }

  stop(): void {
    this.#poller.stop();
  }

  status(): string {
    return this.#poller.running ? "running" : "stopped";
  }

  async #tick(): Promise<void> {
    const next = readCpuTimes();
    const cores = cpuUsage(this.#prev, next);
    this.#prev = next;
    const cpu = cores.length ? Math.round((cores.reduce((a, b) => a + b, 0) / cores.length) * 10) / 10 : 0;

    const disks = [];
    for (const mount of this.#disks()) {
      try {
        const s = await statfs(mount);
        const total = s.blocks * s.bsize;
        disks.push({ mount, used: total - s.bavail * s.bsize, total });
      } catch {
        // drive missing or unplugged
      }
    }

    const ramTotal = os.totalmem();
    this.#store.set("system", {
      hostname: os.hostname(),
      cpu,
      cores,
      ramUsed: ramTotal - os.freemem(),
      ramTotal,
      disks,
      uptime: Math.round(os.uptime()),
    });
  }
}
