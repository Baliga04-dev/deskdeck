// DeskDeck agent entry point.
//   node agent/main.ts            real data (Windows: everything; Linux/WSL: CPU/RAM/disk/net)
//   node agent/main.ts --demo     pretend PC + OBS, for trying the panel anywhere

import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { toPanelLayout, type Deck } from "../shared/deck.ts";
import { ActionRegistry } from "./actions.ts";
import { panelFingerprint, watchPanel } from "./build.ts";
import { DECK_PATH, ROOT, loadDeck, loadSecrets, newToken, saveSecrets, watchDeck } from "./config.ts";
import { Hub } from "./hub.ts";
import { createLogger, setQuiet } from "./log.ts";
import { lanAddresses, pairPageHtml, pairUrl, terminalQr } from "./pairing.ts";
import { LinuxPlatform } from "./platform/linux.ts";
import type { Platform } from "./platform/types.ts";
import { WindowsPlatform } from "./platform/windows.ts";
import { DemoChatFeed } from "./chat/demo.ts";
import { ChatProvider } from "./providers/chat.ts";
import { DemoWorld } from "./providers/demo.ts";
import { GpuProvider } from "./providers/gpu.ts";
import { findObs, obsOfflineHint } from "./obs/local.ts";
import { PowerControl } from "./power.ts";
import { HostProvider } from "./providers/host.ts";
import { ObsProvider, type ObsControl } from "./providers/obs.ts";
import type { Provider } from "./providers/provider.ts";
import { SystemProvider } from "./providers/system.ts";
import { TigaProvider } from "./providers/tiga.ts";
import { PairedTiga, TigaClient } from "./tiga/client.ts";
import { DemoTigaBackend } from "./tiga/demo.ts";
import { createServer } from "./server.ts";
import { StateStore } from "./state.ts";

const log = createLogger("agent");
const IDLE_GRACE_MS = 15_000;

const { values: flags } = parseArgs({
  options: {
    demo: { type: "boolean", default: false },
    port: { type: "string" },
    quiet: { type: "boolean", default: false },
    "no-qr": { type: "boolean", default: false },
  },
});
setQuiet(flags.quiet);

const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

// ---- config ----
const initial = loadDeck();
if (!initial.deck) {
  console.error(`\n${DECK_PATH} has problems:\n  - ${initial.errors.join("\n  - ")}\n`);
  process.exit(1);
}
let deck: Deck = initial.deck;
const { secrets, created } = loadSecrets();
const port = flags.port ? Number(flags.port) : deck.server.port;

// ---- wiring ----
const store = new StateStore();
let platform: Platform;
let obsControl: ObsControl | null = null;
let tiga: TigaProvider | null = null;
const providers: Provider[] = [];

if (flags.demo) {
  const world = new DemoWorld(store);
  platform = world;
  obsControl = world;
  providers.push(world);
  if (deck.tiga.enabled) tiga = new TigaProvider(store, new DemoTigaBackend());
} else {
  const osPlatform = process.platform === "win32" ? new WindowsPlatform() : new LinuxPlatform();
  platform = osPlatform;
  providers.push(new SystemProvider(store, () => deck.system.disks));
  providers.push(new HostProvider(store, platform));
  if (deck.gpu.enabled) providers.push(new GpuProvider(store));
  if (deck.obs.enabled) {
    // OBS's own settings supply the password when secrets.json has none, re-read on every attempt
    // so turning the WebSocket server on in OBS is picked up without restarting DeskDeck.
    const obs = new ObsProvider(
      store,
      () => {
        const local = findObs();
        return {
          url: deck.obs.url,
          password: secrets.obsPassword || local.websocket?.password || "",
          offlineHint: process.platform === "win32" ? obsOfflineHint(local) : null,
          canLaunch: local.exe !== null,
        };
      },
      process.platform === "win32"
        ? async () => {
            const exe = findObs().exe;
            if (!exe) throw new Error("OBS Studio isn't installed on this PC (winget install OBSProject.OBSStudio)");
            await osPlatform.launch(exe, []);
          }
        : null,
    );
    obsControl = obs;
    providers.push(obs);
  }
  if (deck.tiga.enabled) {
    const client = new TigaClient({ url: () => deck.tiga.url });
    tiga = new TigaProvider(store, new PairedTiga(client, () => secrets.tigaToken));
  }
}
if (tiga) providers.push(tiga);

// Demo mode makes up viewers on both platforms when no channels are set.
const chat = flags.demo
  ? new ChatProvider(
      store,
      () => (deck.chat.twitch || deck.chat.youtube ? deck.chat : { ...deck.chat, twitch: "demo", youtube: "@demo" }),
      (platform, _channel, sink) => new DemoChatFeed(platform, sink),
    )
  : new ChatProvider(store, () => deck.chat);
providers.push(chat);

const power = new PowerControl(store, () => platform, () => deck.power.graceSeconds);
const actions = new ActionRegistry({ platform, obs: obsControl, power, tiga, deck: () => deck });

let active = false;
let idleTimer: NodeJS.Timeout | null = null;

function setActive(next: boolean): void {
  if (next === active) return;
  active = next;
  if (next) {
    log.info("phone connected: starting live data");
    platform.start();
    for (const p of providers) p.start();
  } else {
    log.info("no phones connected: pausing live data");
    for (const p of providers) p.stop();
    platform.stop();
  }
}

const staticDir = join(ROOT, "panel", "static");
const panelBuild = () => panelFingerprint(staticDir);

const hub = new Hub({
  store,
  token: () => secrets.token,
  layout: () => toPanelLayout(deck),
  agent: { version, hostname: os.hostname(), platform: flags.demo ? "demo" : platform.name, demo: flags.demo },
  build: panelBuild,
  runAction: (name, args) => actions.run(name, args),
  onClientsChanged: (count) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (count > 0) setActive(true);
    // A short grace period so a page reload or Wi-Fi blip does not restart everything.
    else idleTimer = setTimeout(() => setActive(false), IDLE_GRACE_MS);
  },
});

const server = createServer({
  staticDir,
  hub,
  port: () => port,
  pairPage: () => pairPageHtml(secrets.token, port),
  health: () => ({
    version,
    platform: platform.name,
    phones: hub.clientCount,
    active,
    providers: Object.fromEntries(providers.map((p) => [p.name, p.status()])),
  }),
  resetPairing: () => {
    secrets.token = newToken();
    saveSecrets(secrets);
    hub.disconnectAll("pairing reset");
    log.info("pairing reset: every phone must scan the new QR code");
  },
});

watchDeck(DECK_PATH, (result) => {
  if (!result.deck) {
    log.warn(`deck.jsonc not applied, keeping the previous layout:\n  - ${result.errors.join("\n  - ")}`);
    return;
  }
  const before = deck;
  deck = result.deck;
  hub.pushLayout(toPanelLayout(deck));
  chat.reconfigure();
  log.info(`deck.jsonc reloaded (${deck.pages.length} pages, ${Object.keys(deck.actions).length} actions)`);
  const restartOnly = (d: Deck) => JSON.stringify([d.server, d.obs.enabled, d.gpu, d.tiga.enabled]);
  if (restartOnly(before) !== restartOnly(deck)) {
    log.warn("server / obs.enabled / gpu / tiga.enabled changes apply after restarting the agent");
  }
});

// A rebuilt panel reloads every open phone, keeping its pairing.
watchPanel(panelBuild, (build) => {
  log.info("panel files changed: phones will reload");
  hub.pushBuild(build);
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") log.error(`port ${port} is in use: is DeskDeck already running? (or start with --port 8770)`);
  else log.error("server error", err);
  process.exit(1);
});

server.listen(port, deck.server.host, async () => {
  const best = lanAddresses()[0];
  console.log(`\n  DeskDeck ${version}${flags.demo ? " (demo data)" : ""} on ${platform.name}`);
  console.log(`  Pair a phone:   open http://127.0.0.1:${port}/pair on this PC and scan the QR code`);
  if (best) console.log(`  Panel address:  http://${best.address}:${port}  (${best.name})`);
  if (created) console.log("  A new pairing code was created in config/secrets.json");
  if (best && !flags["no-qr"] && !flags.quiet) {
    console.log("\n  Or scan this with the phone's camera:\n");
    console.log((await terminalQr(pairUrl(best.address, port, secrets.token))).replace(/^/gm, "  "));
  }
  console.log("");
});

function shutdown(): void {
  log.info("shutting down");
  power.dispose();
  setActive(false);
  hub.close();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
