# ADR-0001: Stack and delivery for DeskDeck

**Status:** Accepted
**Date:** 2026-12-07
**Deciders:** Owner (delegated the stack choice: "pick what fits the best")

## Context

DeskDeck turns the owner's Samsung Android phone into a desk panel and stream deck for their
Windows 11 gaming laptop (Ryzen 7 260, RTX 5060 Laptop GPU). Inspired by
[ersinkoc/phonebox](https://github.com/ersinkoc/phonebox), but built from scratch so it can be
reshaped freely.

Two jobs:

1. **Desk panel** while working: CPU, GPU, RAM, network, battery, now-playing media, shortcut buttons.
2. **Stream deck** while gaming: control OBS Studio (go live, record, switch scenes, mute mic,
   save replay) for Twitch / YouTube without alt-tabbing out of the game.

Forces at play:

- **Changeability over everything.** The owner will keep asking for tweaks. A change should
  usually be an edit to one JSON file or one small widget file, with no app reinstall.
- **Windows-native data.** Media sessions, master volume, key presses and battery live behind
  WinRT / Win32 / COM APIs that are awkward from portable runtimes.
- **Existing machine.** Windows already has Node 24.19, Windows PowerShell 5.1 and `nvidia-smi`.
  There is no .NET SDK, no Android SDK, no adb. Development happens in VS Code on WSL (Node 24).
- **Single user, single machine, home network.** No cloud, no accounts, tiny load.
- **Safety.** A device on the network must not be able to run arbitrary commands on the PC.

## Decision

1. **PC agent: Node.js 24 + TypeScript, run directly with Node's built-in type stripping**
   (no compile step). It serves the panel over HTTP and pushes live state over one WebSocket.
2. **Windows-only capabilities through one long-lived Windows PowerShell 5.1 helper process**
   that compiles a small C# class at start-up (`Add-Type`) and answers JSON-line requests:
   media session (WinRT), volume and mic mute (Core Audio COM), key presses (`user32`),
   network counters and battery (.NET). PowerShell 5.1 ships with every Windows 10/11, so
   nothing extra is installed.
3. **Phone side: a web panel (vanilla TypeScript, bundled with esbuild) opened in the phone's
   browser and added to the home screen.** No Android build for v1.
4. **OBS control through OBS Studio's built-in WebSocket server (protocol v5)**, with a small
   in-house client (~150 lines) instead of `obs-websocket-js`.
5. **Layout and actions in one JSON file (`config/deck.jsonc`), hot-reloaded.** The phone only
   ever sends an *action name* (plus validated arguments for a few built-ins). Commands, paths
   and secrets never leave the PC.

## Options Considered

### Agent runtime

#### Option A: Node.js + TypeScript (chosen)

| Dimension | Assessment |
|-----------|------------|
| Complexity | Low: one language across agent, protocol and panel; no build step for the agent |
| Cost | Free; Node already installed on Windows and WSL |
| Scalability | Far beyond need (one to a few phones) |
| Familiarity | TypeScript is the most common language for web-ish tools; easy for Claude and the owner to change |

**Pros:** shared protocol types between agent and panel; `node --test` built in; runs on Windows
and in WSL (with a demo data mode); instant restart after edits.
**Cons:** no first-class WinRT access, so Windows features go through the PowerShell helper.

#### Option B: C# / .NET (what PhoneBox uses)

| Dimension | Assessment |
|-----------|------------|
| Complexity | Medium: project files, SDK, publishing |
| Cost | Needs the .NET SDK installed on Windows (only the runtime is there) |
| Scalability | Same |
| Familiarity | Strong Windows integration, but a second language next to the panel's JS |

**Pros:** native WinRT, Core Audio and SendInput; single-file exe.
**Cons:** SDK install; slower edit-run loop; two languages for every feature that touches both sides.

#### Option C: Python (psutil, FastAPI, winsdk)

**Pros:** easy to read, psutil is excellent.
**Cons:** native wheels per Python version, packaging pain on Windows, and a second language
next to the panel.

### Phone side

#### Option A: Web panel in the browser / home-screen shortcut (chosen for v1)

**Pros:** zero install; a tweak is a page reload; the agent serves it, so phone and PC can never
be on different versions.
**Cons:** over plain-HTTP Wi-Fi, Chrome withholds "secure context" features (Screen Wake Lock,
true full-screen install). Mitigated by USB `adb reverse` (localhost *is* a secure context), the
Chrome flag for one trusted origin, or the phone's "stay awake while charging" setting.

#### Option B: Native Android wrapper (Kotlin WebView, like PhoneBox)

**Pros:** auto-start, real full-screen, keep-awake, auto-launch on USB.
**Cons:** needs JDK + Android SDK + signing; every native change needs a reinstall.
**Revisit** once the panel itself has settled (Phase 3).

### OBS client

`obs-websocket-js` pulls in msgpack, crypto-js, debug and type-fest and has had few releases
recently. The v5 protocol is small (Hello → Identify → Requests / Events) and Node has `crypto`
built in, so an in-house client is shorter than the dependency tree it replaces and is fully
testable with a fake OBS server.

## Trade-off Analysis

The decisive trade-off is **edit-loop speed and one-language simplicity (Node/TS)** against
**native Windows API ergonomics (.NET)**. The Windows-only surface is small and stable (media,
volume, keys, battery, network counters) and fits in one helper script, while the part that will
change weekly (widgets, layout, actions) benefits most from a single language and no build or
reinstall. Isolating the Windows surface behind a JSON-line RPC also keeps the door open to
swapping the helper for a compiled .NET helper later without touching the rest of the agent.

## Consequences

- **Easier:** tweaks (edit `deck.jsonc` and the phone updates live; edit a widget, reload); adding
  widgets; testing in WSL with `npm run demo`; reviewing security (the phone sends names, not commands).
- **Harder:** anything needing deep Windows APIs means C# inside a PowerShell string; PowerShell
  start-up adds about 1–2 s when the agent starts.
- **Synthetic key presses** are ignored by some games with anti-cheat, and Windows blocks them
  into elevated (admin) windows. Use OBS's own WebSocket actions for streaming, not hotkeys.
- **Optimus laptop:** polling `nvidia-smi` keeps the RTX GPU awake. GPU polling runs only while a
  phone is connected and can be turned off in `deck.jsonc`.

## Action Items

1. [x] Agent skeleton: config, HTTP + WebSocket hub, pairing token, action registry
2. [x] Providers: system (CPU/RAM/disk), GPU (`nvidia-smi`), Windows helper (media/volume/mic/net/battery), OBS
3. [x] Panel: grid pages, swipe, widgets, hold-to-confirm buttons, reconnect, AMOLED pixel shift
4. [x] Demo mode for development without Windows or OBS
5. [ ] Phase 2: Twitch / YouTube chat widget, album art, scene thumbnails, per-app volume
6. [ ] Phase 3: optional Android wrapper app (keep-awake, auto-launch over USB), HTTPS for Wi-Fi
