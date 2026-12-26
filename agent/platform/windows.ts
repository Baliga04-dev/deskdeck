// Windows: apps and URLs are started from Node (detached, so they outlive the agent);
// everything else goes through the PowerShell helper.

import { execFile, spawn } from "node:child_process";
import { win32 } from "node:path";
import type { MediaCommand, MicCommand, PowerCommand } from "../../shared/deck.ts";
import type { MediaState, MediaStatus, MixerApp } from "../../shared/protocol.ts";
import { PsHost } from "./pshost.ts";
import { exesOf, groupSessions, knownName, type SoundSession } from "./sessions.ts";
import { AppGoneError, type HostSnapshot, type Platform, type SnapshotOptions } from "./types.ts";

const MEDIA_KEYS: Record<MediaCommand, number> = {
  playpause: 0xb3,
  next: 0xb0,
  previous: 0xb1,
  stop: 0xb2,
};

/** Bigger covers than this are skipped: the phone shows them at 200 px or so. */
const MAX_ART_BASE64 = 800_000;

/** What kind of picture a base64 text is, from its first bytes. */
export function imageType(base64: string): string | null {
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("Qk")) return "image/bmp";
  return null;
}

const DIRECT_EXTENSIONS = new Set([".exe", ".com"]);

/** Ending the session goes through shutdown.exe. No /f: apps with unsaved work still get to ask. */
const SESSION_ARGS: Record<"shutdown" | "restart" | "hibernate" | "signout", string[]> = {
  shutdown: ["/s", "/t", "0"],
  restart: ["/r", "/t", "0"],
  hibernate: ["/h"],
  signout: ["/l"],
};

type Timeline = MediaState["timeline"];

/** Where the song is, unless the app left it blank: some never fill it in, or never say when that was. */
export function readTimeline(raw: Timeline | undefined): Timeline {
  if (!raw || !(raw.duration > 0) || !(raw.at > 0)) return null;
  return { position: Math.min(Math.max(raw.position, 0), raw.duration), duration: raw.duration, at: raw.at };
}

interface RawSnapshot {
  media: { title: string; artist: string; album: string; app: string; status: string; timeline?: Timeline } | null;
  audio: { volume: number | null; muted: boolean | null; micMuted: boolean | null; micVolume: number | null } | null;
  net: { rx: number; tx: number } | null;
  battery: { percent: number; charging: boolean } | null;
}

function mediaStatus(raw: string): MediaStatus {
  switch (raw.toLowerCase()) {
    case "playing":
      return "playing";
    case "paused":
      return "paused";
    case "stopped":
    case "closed":
      return "stopped";
    default:
      return "unknown";
  }
}

/** "Spotify.exe" / "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" / "MSEdge" → a short app name. */
export function friendlyAppName(id: string): string {
  const tail = id.split("!").pop() ?? id;
  const name = tail.replace(/\.exe$/i, "").replace(/^.*\\/, "");
  return knownName(name) ?? name;
}

/**
 * Starts a program that outlives the agent. Programs given by full path start in their own folder,
 * as a double-click would: OBS, for one, refuses to start anywhere else.
 */
function startDetached(file: string, args: string[]): Promise<void> {
  const cwd = win32.isAbsolute(file) ? win32.dirname(file) : undefined;
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false, cwd });
    child.once("error", (err: NodeJS.ErrnoException) =>
      reject(new Error(err.code === "ENOENT" ? `not found: ${file}` : `could not start ${file}: ${err.message}`)),
    );
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export class WindowsPlatform implements Platform {
  readonly name = "Windows";
  #host = new PsHost();

  start(): void {
    this.#host.start();
  }

  stop(): void {
    this.#host.stop();
  }

  async launch(path: string, args: string[]): Promise<void> {
    const ext = win32.extname(path).toLowerCase();
    if (ext === "" || DIRECT_EXTENSIONS.has(ext)) {
      await startDetached(path, args);
    } else {
      // Shortcuts (.lnk), documents, folders: let Explorer open them like a double-click.
      await startDetached("explorer.exe", [path]);
    }
  }

  async openUrl(url: string): Promise<void> {
    await startDetached("explorer.exe", [url]);
  }

  async sendKeys(vks: number[]): Promise<void> {
    await this.#host.request("keys", { vks });
  }

  async media(command: MediaCommand): Promise<void> {
    await this.sendKeys([MEDIA_KEYS[command]]);
  }

  async volume(command: "up" | "down" | "toggleMute" | "set", value?: number): Promise<void> {
    await this.#host.request("volume", command === "set" ? { command, value } : { command, step: value });
  }

  async mic(command: MicCommand, level?: number): Promise<void> {
    await this.#host.request("mic", { command, value: level });
  }

  async mixer(): Promise<MixerApp[] | null> {
    const { sessions } = await this.#host.request<{ sessions: SoundSession[] }>("mixer");
    return groupSessions(sessions);
  }

  async setMixer(app: string, change: { volume?: number; muted?: boolean }): Promise<void> {
    const { sessions } = await this.#host.request<{ sessions: number }>("mixer-set", { exes: exesOf(app), ...change });
    if (sessions === 0) throw new AppGoneError(app);
  }

  async power(command: Exclude<PowerCommand, "cancel">): Promise<void> {
    if (command === "lock" || command === "sleep" || command === "screenOff") {
      await this.#host.request("power", { command });
      return;
    }
    await new Promise<void>((resolve, reject) => {
      execFile("shutdown.exe", SESSION_ARGS[command], { windowsHide: true, timeout: 10_000 }, (err, stdout, stderr) => {
        if (!err) return resolve();
        const said = `${stderr} ${stdout}`.replace(/\s+/g, " ").trim();
        reject(new Error(said || err.message));
      });
    });
  }

  async copyText(text: string): Promise<void> {
    // Base64, so emoji survive whatever code page the helper's pipe uses.
    await this.#host.request("copy", { b64: Buffer.from(text, "utf8").toString("base64") });
  }

  async picturesDir(): Promise<string | null> {
    return (await this.#host.request<string | null>("pictures")) || null;
  }

  async artwork(): Promise<string | null> {
    const b64 = await this.#host.request<string | null>("art");
    if (!b64 || b64.length > MAX_ART_BASE64) return null;
    const type = imageType(b64);
    return type ? `data:${type};base64,${b64}` : null;
  }

  async snapshot(opts: SnapshotOptions = {}): Promise<HostSnapshot | null> {
    const raw = await this.#host.request<RawSnapshot>("snapshot", { keepAwake: opts.keepAwake ?? false });
    let media: MediaState | null = null;
    if (raw.media && (raw.media.title || raw.media.artist)) {
      media = {
        title: raw.media.title,
        artist: raw.media.artist,
        album: raw.media.album,
        app: friendlyAppName(raw.media.app),
        status: mediaStatus(raw.media.status),
        timeline: readTimeline(raw.media.timeline),
      };
    }
    return { media, audio: raw.audio, netBytes: raw.net, battery: raw.battery };
  }
}
