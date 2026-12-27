// DeskDeck agent entry point.
//   node agent/main.ts            real data (Windows: everything; Linux/WSL: CPU/RAM/disk/net)
//   node agent/main.ts --demo     pretend PC + OBS, for trying the panel anywhere

import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { toPanelLayout, type Deck } from "../shared/deck.ts";
import { ActionRegistry } from "./actions.ts";
import { Approver } from "./approver.ts";
import { panelFingerprint, watchPanel } from "./build.ts";
import { rootFile, rootFingerprint } from "./certificate.ts";
import { CONFIG_DIR, DECK_PATH, ROOT, loadDeck, loadSecrets, newToken, saveSecrets, watchDeck } from "./config.ts";
import { SecureDoor } from "./door.ts";
import { Hub } from "./hub.ts";
import { createLogger, errorMessage, setQuiet } from "./log.ts";
import { certificatePageHtml, fixedAddress, lanAddresses, pairPageHtml, pairUrl, terminalQr, type AnswerSetup } from "./pairing.ts";
import { LinuxPlatform } from "./platform/linux.ts";
import type { Platform } from "./platform/types.ts";
import { WindowsPlatform } from "./platform/windows.ts";
import { DemoChatFeed } from "./chat/demo.ts";
import { AgentsProvider } from "./providers/agents.ts";
import { ChatProvider } from "./providers/chat.ts";
import { FocusProvider } from "./providers/focus.ts";
import { DEMO_AGENTS_TOKEN, DEMO_CS2_TOKEN, DemoWorld, demoRecap } from "./providers/demo.ts";
import { GpuProvider } from "./providers/gpu.ts";
import { findObs, obsOfflineHint } from "./obs/local.ts";
import { PowerControl } from "./power.ts";
import { HostProvider } from "./providers/host.ts";
import { MissedProvider } from "./providers/missed.ts";
import { MixerProvider } from "./providers/mixer.ts";
import { ObsProvider, type ObsControl } from "./providers/obs.ts";
import { RecapProvider, isMatchOver } from "./providers/recap.ts";
import { ShowProvider, type ObsLink } from "./providers/show.ts";
import type { Provider } from "./providers/provider.ts";
import { SystemProvider } from "./providers/system.ts";
import { UsageProvider } from "./providers/usage.ts";
import { findCs2Cfg, isLinked, linkCs2, updateCfg } from "./show/cs2.ts";
import { StreamKit } from "./show/kit.ts";
import { LocalStore } from "./show/local.ts";
import { OverlayFeed } from "./show/overlay.ts";
import { createServer, type ServerOptions } from "./server.ts";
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
let obsLink: ObsLink | null = null;
const providers: Provider[] = [];

if (flags.demo) {
  const world = new DemoWorld(store);
  platform = world;
  obsControl = world;
  obsLink = world;
  providers.push(world);
} else {
  const osPlatform = process.platform === "win32" ? new WindowsPlatform() : new LinuxPlatform();
  platform = osPlatform;
  providers.push(new SystemProvider(store, () => deck.system.disks));
  providers.push(new HostProvider(store, platform, () => deck.power.keepAwake));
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
    obsLink = obs;
    providers.push(obs);
  }
}

// Demo mode makes up viewers on both platforms when no channels are set.
const chat = flags.demo
  ? new ChatProvider(
      store,
      () => (deck.chat.twitch || deck.chat.youtube ? deck.chat : { ...deck.chat, twitch: "demo", youtube: "@demo" }),
      (platform, channel, sink) => new DemoChatFeed(platform, channel, sink),
    )
  : new ChatProvider(store, () => deck.chat);
providers.push(chat);

// What viewers see. Demo mode keeps its choices in memory and has no CS2 to link.
const local = new LocalStore(flags.demo ? null : join(CONFIG_DIR, "local.json"));
const kit = new StreamKit({ store, local, platform, path: join(CONFIG_DIR, "stream.jsonc") });
kit.watch();
const picturesDir = join(ROOT, "media", "brb");
let show: ShowProvider | null = null;
if (obsLink && deck.show.enabled) {
  const cfgDir = flags.demo || process.platform !== "win32" ? null : findCs2Cfg();
  try {
    if (updateCfg(cfgDir, port, secrets.cs2Token)) log.info("CS2 now reports every round too: from the next time CS2 is opened");
  } catch (err) {
    log.warn(`could not update CS2's settings file: ${errorMessage(err)}`);
  }
  show = new ShowProvider({
    store,
    obs: obsLink,
    local,
    deck: () => deck,
    overlayUrl: (page) => `http://127.0.0.1:${port}/overlay.html?screen=${page}`,
    picturesDir,
    openFolder: (path) => platform.openUrl(path),
    cs2: flags.demo
      ? { linked: () => true, link: () => ({ linked: true, changed: false }), token: DEMO_CS2_TOKEN }
      : { linked: () => isLinked(cfgDir, port, secrets.cs2Token), link: () => linkCs2(cfgDir, port, secrets.cs2Token), token: secrets.cs2Token },
    title: () => kit.title,
  });
  providers.push(show);
  if (flags.demo) (obsLink as DemoWorld).playCs2((body) => void receiveCs2(body));
}
const overlay = show ? new OverlayFeed(() => show!.overlay(), picturesDir) : null;
show?.onOverlay(() => overlay!.push());
kit.onChange(() => overlay?.push());

/** The one phone that may answer Claude Code, over https. In the demo every phone may, because nothing is real. */
const approver = new Approver({
  saved: flags.demo ? null : secrets.approver,
  save: (record) => {
    secrets.approver = record;
    saveSecrets(secrets);
  },
  onGone: () => hub.dropAnswerers(),
});

const agents = new AgentsProvider({
  store,
  token: flags.demo ? DEMO_AGENTS_TOKEN : secrets.agentsToken,
  betweenRounds: () => deck.agents.betweenRounds,
  canAnswer: () => flags.demo || approver.phone !== null,
  answerKey: secrets.answerKey,
});
providers.push(agents);
if (flags.demo) (platform as DemoWorld).playAgents((body) => void ("tool" in body ? agents.ask(body, new AbortController().signal) : agents.receive(body)));

const focus = new FocusProvider(store);
const missed = new MissedProvider(store);
const usage = new UsageProvider({ store, token: flags.demo ? DEMO_AGENTS_TOKEN : secrets.agentsToken, path: flags.demo ? null : join(CONFIG_DIR, "usage.json") });
if (flags.demo) (platform as DemoWorld).playUsage((body) => void usage.receive(body));
const mixer = new MixerProvider(store, platform);
const recap = new RecapProvider({
  store,
  platform,
  path: flags.demo ? null : join(CONFIG_DIR, "recap.json"),
  obs: obsLink,
  name: () => deck.show.name || deck.chat.twitch,
  ...(flags.demo ? { pretend: demoRecap, folderExists: () => true } : {}),
});
providers.push(focus, missed, usage, mixer, recap);

/** The show checks CS2's messages and reads them. The recap only needs to hear that a match is over. */
function receiveCs2(body: unknown): boolean {
  if (!show?.receiveCs2(body)) return false;
  if (isMatchOver(body)) recap.matchOver();
  return true;
}

const power = new PowerControl(store, () => platform, () => deck.power.graceSeconds);
const actions = new ActionRegistry({ platform, obs: obsControl, power, show, kit, agents, missed, focus, mixer, recap, deck: () => deck });

let active = false;
let idleTimer: NodeJS.Timeout | null = null;

/** Streaming or recording, as far as OBS has told us. */
function isLive(): boolean {
  const obs = store.get("obs");
  return Boolean(obs?.streaming || obs?.recording);
}

/** Pauses once nobody is looking, unless a stream or recording is running: Auto must keep following the game. */
function goIdle(): void {
  idleTimer = null;
  if (hub.clientCount > 0) return;
  if (isLive()) idleTimer = setTimeout(goIdle, IDLE_GRACE_MS);
  else setActive(false);
}

function setActive(next: boolean): void {
  if (next === active) return;
  active = next;
  if (next) {
    log.info("phone connected: starting live data");
    platform.start();
    for (const p of providers) p.start();
  } else {
    log.info("no phones connected and not live: pausing live data");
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
  address: () => fixedAddress(deck.server.addresses),
  runAction: (name, args) => actions.run(name, args),
  mayAnswer: ({ secure, secret, code, client }) => flags.demo || (secure && approver.admit(secret, code, client)),
  answer: (answer) => agents.answer(answer),
  onClientsChanged: (count) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (count > 0) setActive(true);
    // A short grace period so a page reload or Wi-Fi blip does not restart everything.
    else idleTimer = setTimeout(goIdle, IDLE_GRACE_MS);
  },
});

/** How far you are with letting a phone answer Claude Code, for /pair. */
function answerSetup(): AnswerSetup {
  const { authority, address, problem } = door;
  return {
    door: authority && address ? { address, fingerprint: rootFingerprint(authority) } : null,
    allowed: approver.phone,
    code: approver.code,
    problem,
  };
}

function noPhoneAnswers(): void {
  approver.remove();
  agents.letGoOfAll();
}

const serverOptions: ServerOptions = {
  staticDir,
  hub,
  port: () => port,
  pairPage: async () => pairPageHtml(secrets.token, port, deck.server.addresses, flags.demo ? null : answerSetup()),
  health: () => ({
    version,
    platform: platform.name,
    phones: hub.clientCount,
    live: isLive(),
    active,
    providers: Object.fromEntries(providers.map((p) => [p.name, p.status()])),
  }),
  resetPairing: () => {
    secrets.token = newToken();
    saveSecrets(secrets);
    noPhoneAnswers();
    hub.disconnectAll("pairing reset");
    log.info("pairing reset: every phone must scan the new QR code");
  },
  homes: () => deck.server.addresses.map((a) => `http://${a}:${port}`),
  overlay,
  cs2: show ? receiveCs2 : null,
  savePicture: (png) => recap.savePicture(png),
  agents: (body) => agents.receive(body),
  ask: (body, gone) => agents.ask(body, gone),
  answers: flags.demo ? null : { setUp: () => door.setUp(), newCode: () => approver.newCode(), remove: noPhoneAnswers },
  certificate: () => door.authority && { page: certificatePageHtml(), file: rootFile(door.authority) },
  usage: (body) => usage.receive(body),
};
const server = createServer(serverOptions);
const door = new SecureDoor({
  path: join(CONFIG_DIR, "tls.json"),
  port: port + 1,
  host: deck.server.host,
  pc: os.hostname(),
  addresses: () => lanAddresses(deck.server.addresses).map((a) => a.address),
  serve: (tls) => createServer(serverOptions, tls),
});
if (!flags.demo) door.open();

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
  const restartOnly = (d: Deck) => JSON.stringify([d.server, d.obs.enabled, d.gpu, d.show.enabled]);
  if (restartOnly(before) !== restartOnly(deck)) {
    log.warn("server / obs.enabled / gpu / show.enabled changes apply after restarting the agent");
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
  const best = lanAddresses(deck.server.addresses)[0];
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
  overlay?.close();
  door.close();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Run by service.ts: when it goes away or wants us to stop, this channel closes. Without this, an agent whose
// service died would keep the port and block the next one.
if (process.connected) process.on("disconnect", shutdown);
