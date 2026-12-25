// Linux / WSL: enough to develop and try the panel. Launching works; Windows-only controls report
// that they are unsupported. Network counters come from /proc/net/dev.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { MediaCommand, MicCommand, PowerCommand } from "../../shared/deck.ts";
import type { MixerApp } from "../../shared/protocol.ts";
import { type HostSnapshot, type Platform, UnsupportedError } from "./types.ts";

function startDetached(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore" });
    child.once("error", (err) => reject(new Error(`could not start ${file}: ${err.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export function parseProcNetDev(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n").slice(2)) {
    const [name, data] = line.split(":");
    if (!name || !data) continue;
    const iface = name.trim();
    if (iface === "lo" || /^(docker|veth|br-|virbr)/.test(iface)) continue;
    const fields = data.trim().split(/\s+/).map(Number);
    rx += fields[0] ?? 0;
    tx += fields[8] ?? 0;
  }
  return { rx, tx };
}

export class LinuxPlatform implements Platform {
  readonly name = "Linux";

  start(): void {}
  stop(): void {}

  launch(path: string, args: string[]): Promise<void> {
    return startDetached(path, args);
  }

  openUrl(url: string): Promise<void> {
    return startDetached("xdg-open", [url]);
  }

  async sendKeys(_vks: number[]): Promise<void> {
    throw new UnsupportedError("Key presses", this.name);
  }

  async media(_command: MediaCommand): Promise<void> {
    throw new UnsupportedError("Media control", this.name);
  }

  async volume(_command: string, _value?: number): Promise<void> {
    throw new UnsupportedError("Volume control", this.name);
  }

  async mic(_command: MicCommand): Promise<void> {
    throw new UnsupportedError("Mic control", this.name);
  }

  async mixer(): Promise<MixerApp[] | null> {
    return null;
  }

  async setMixer(): Promise<void> {
    throw new UnsupportedError("The volume mixer", this.name);
  }

  async power(_command: Exclude<PowerCommand, "cancel">): Promise<void> {
    throw new UnsupportedError("Power control", this.name);
  }

  async copyText(_text: string): Promise<void> {
    throw new UnsupportedError("Copying to the clipboard", this.name);
  }

  async artwork(): Promise<string | null> {
    return null;
  }

  async snapshot(): Promise<HostSnapshot | null> {
    let netBytes: HostSnapshot["netBytes"] = null;
    try {
      netBytes = parseProcNetDev(await readFile("/proc/net/dev", "utf8"));
    } catch {
      // not Linux after all
    }
    return { media: null, audio: null, netBytes, battery: null };
  }
}
