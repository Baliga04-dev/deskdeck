// Finds OBS Studio on this PC and reads its WebSocket settings, so the Stream page works without
// copying a password around, and can tell "not installed" from "server off" from "not running".
// Windows only; elsewhere everything is null and the user configures OBS by hand.

import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";

export interface ObsWebSocketSettings {
  enabled: boolean;
  port: number;
  authRequired: boolean;
  password: string;
}

export interface ObsLocal {
  /** Full path of obs64.exe, or null when OBS is not installed in a usual place. */
  exe: string | null;
  /** OBS's own WebSocket server settings, or null when OBS has never saved them. */
  websocket: ObsWebSocketSettings | null;
}

export interface FileAccess {
  exists(path: string): boolean;
  read(path: string): string;
}

const disk: FileAccess = { exists: existsSync, read: (path) => readFileSync(path, "utf8") };

type Env = Record<string, string | undefined>;

export function obsExeCandidates(env: Env): string[] {
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  return [
    win32.join(programFiles, "obs-studio", "bin", "64bit", "obs64.exe"),
    win32.join(programFilesX86, "Steam", "steamapps", "common", "OBS Studio", "bin", "64bit", "obs64.exe"),
  ];
}

export function obsWebSocketConfigPath(env: Env): string | null {
  return env.APPDATA ? win32.join(env.APPDATA, "obs-studio", "plugin_config", "obs-websocket", "config.json") : null;
}

/** Reads OBS's websocket config.json (OBS 28+). Missing or unreadable → null. */
export function parseObsWebSocketConfig(text: string): ObsWebSocketSettings | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    return {
      enabled: raw.server_enabled === true,
      port: typeof raw.server_port === "number" ? raw.server_port : 4455,
      authRequired: raw.auth_required !== false,
      password: typeof raw.server_password === "string" ? raw.server_password : "",
    };
  } catch {
    return null;
  }
}

export function findObs(env: Env = process.env, files: FileAccess = disk, platform: string = process.platform): ObsLocal {
  if (platform !== "win32") return { exe: null, websocket: null };
  const exe = obsExeCandidates(env).find((path) => files.exists(path)) ?? null;
  const configPath = obsWebSocketConfigPath(env);
  let websocket: ObsWebSocketSettings | null = null;
  if (configPath && files.exists(configPath)) {
    try {
      websocket = parseObsWebSocketConfig(files.read(configPath));
    } catch {
      websocket = null;
    }
  }
  return { exe, websocket };
}

/** What to tell the user when nothing answers on OBS's WebSocket port. */
export function obsOfflineHint(local: ObsLocal): string | null {
  if (!local.exe) return "OBS Studio isn't installed on this PC. Install it (winget install OBSProject.OBSStudio), then open it.";
  if (local.websocket && !local.websocket.enabled) {
    return "OBS's WebSocket server is off. In OBS: Tools → WebSocket Server Settings → tick Enable WebSocket server.";
  }
  return "OBS isn't running. Open it, and make sure Tools → WebSocket Server Settings → Enable is ticked.";
}
