# DeskDeck: System Design

Companion to [ADR-0001](adr/0001-stack-and-delivery.md). Explains how the pieces fit, what
travels over the wire, and what to revisit as it grows.

## 1. Requirements

### Functional

| # | Requirement | Phase |
|---|-------------|-------|
| F1 | Show live PC stats on the phone: CPU, RAM, GPU (util, temp, VRAM), disk, network up/down, laptop battery | 1 |
| F2 | Show now-playing media (title, artist, app) with previous / play-pause / next | 1 |
| F3 | Master volume up / down / set / mute; system mic mute | 1 |
| F4 | Shortcut buttons: launch an app, open a URL, press a key combo | 1 |
| F5 | OBS: live / recording indicators with timer, bitrate and dropped frames; go live / stop; record; switch scenes; mute OBS inputs; save replay | 1 |
| F6 | Several pages, switched by swiping; layout and buttons defined in one JSON file that hot-reloads | 1 |
| F7 | Pair a phone by scanning a QR code; unpaired devices can do nothing | 1 |
| F8 | Dangerous buttons (go live / end stream) need a press-and-hold | 1 |
| F9 | Stream chat on the phone, album art, scene thumbnails | 2 |
| F11 | Power: lock, sleep, screen off at once; shut down, restart, sign out, hibernate after a hold and a cancellable countdown | 2 |
| F12 | Tiga page: converse with Tiga, confirm / cancel what it asks, due reminders, pause / resume, one-tap requests | 2 |
| F13 | Stream page explains what is missing (OBS not installed, server off, not running) and can open OBS | 2 |
| F10 | Native Android wrapper (auto-start, keep awake) | 3 |

### Non-functional

| Concern | Target |
|---------|--------|
| Latency, tap → action | < 100 ms on home Wi-Fi |
| Freshness | Stats 1 s; GPU 2 s; OBS events immediate; stream stats 2 s |
| Agent footprint | < 1 % CPU and < 120 MB RAM with a phone connected; near zero when no phone is connected |
| Availability | Phone reconnects by itself (backoff up to 5 s) after agent restarts, Wi-Fi drops or OBS restarts |
| Privacy | No cloud, no telemetry, no accounts. Only optional outbound call: none in Phase 1 |
| Changeability | Most tweaks are a `deck.jsonc` edit (live) or one widget file (reload) |

### Constraints

Windows 11 laptop with Node 24 and PowerShell 5.1 already installed; development in WSL; Samsung
phone with Chrome or Samsung Internet; single user; home network; OBS Studio 28+ (built-in WebSocket).

## 2. High-level design

```
 ┌────────────────── Samsung phone ──────────────────┐
 │  Browser / home-screen app                        │
 │  panel/ (vanilla TS)                              │
 │   ├─ connection.ts  WebSocket, auth, reconnect    │
 │   ├─ store.ts       latest state per topic        │
 │   └─ widgets/*      render + subscribe to topics  │
 └───────────────▲────────────────────┬──────────────┘
      state push │                    │ { action: "obs.toggleStream" }
                 │  one WebSocket     │
                 │  ws://<pc>:8765/ws │  (Wi-Fi, or USB via adb reverse → localhost)
 ┌───────────────┴────────────────────▼──────────────┐
 │  Windows laptop: DeskDeck agent (Node 24 + TS)    │
 │                                                   │
 │  server.ts ── HTTP: panel files, /pair (PC only)  │
 │      │                                            │
 │  hub.ts ──── sessions, token auth, broadcast,     │
 │      │       rate-limits bad tokens               │
 │      ├────── state.ts  topic → latest value       │
 │      │          ▲  ▲  ▲  ▲                        │
 │      │   providers (run only while a phone is on) │
 │      │    system.ts  os / fs (CPU, RAM, disk)     │
 │      │    gpu.ts     nvidia-smi loop              │
 │      │    windows.ts ─┐                           │
 │      │    obs.ts ──┐  │                           │
 │      └── actions.ts│  │  name → handler           │
 │                    │  │                           │
 │  config.ts  deck.jsonc (hot reload) + secrets.json │
 └────────────────────┼──┼───────────────────────────┘
                      │  │ JSON lines over stdin/stdout
                      │  ▼
                      │ powershell.exe helper (C# via Add-Type)
                      │   WinRT media · Core Audio · user32 keys
                      │   battery · network counters
                      ▼
              OBS Studio WebSocket v5 (127.0.0.1:4455)
```

### Data flow

1. **State, PC → phone.** Providers write to the `StateStore`; the store emits a change only when
   a topic's value actually changed (JSON comparison). The hub broadcasts `{type:"state", topic, data}`
   to every authenticated session. New sessions get a full snapshot in `welcome`.
2. **Actions, phone → PC.** A widget sends `{type:"action", id, action, args?}`. The hub looks the
   name up in the action registry, which resolves it to a configured action (from `deck.jsonc`) or a
   built-in (`media.*`, `volume.*`, `mic.*`, `obs.*`). Arguments are validated per built-in. The
   result comes back as `{type:"result", id, ok, error?}`, and the panel shows a toast if it failed.
3. **Layout.** `deck.jsonc` changes on disk → `config.ts` re-validates → on success the hub pushes
   `{type:"layout"}`; on failure the old layout stays and the error is logged.

## 3. API contract (WebSocket, JSON text frames)

Defined once in [`shared/protocol.ts`](../shared/protocol.ts) and imported by both sides.

| Direction | Message | Notes |
|-----------|---------|-------|
| phone → PC | `hello {token, client}` | Must be the first frame, within 5 s, or the socket closes (4401) |
| PC → phone | `welcome {layout, state, agent}` | Full snapshot after successful auth |
| PC → phone | `layout {layout}` | After a `deck.jsonc` reload |
| PC → phone | `state {topic, data}` | Topics: `system`, `gpu`, `media`, `audio`, `net`, `battery`, `obs`, `power`, `tiga` |
| phone → PC | `action {id, action, args?}` | `id` correlates the result |
| PC → phone | `result {id, ok, error?}` | |
| PC → phone | `error {code, message}` | `auth_failed`, `rate_limited`, `bad_message` |
| both | `ping` / `pong` | Phone sends every 15 s; agent drops sessions silent for 45 s |

HTTP: `GET /` panel files (no secrets in them). `GET /pair` shows a QR code and answers **only on
loopback**, so only someone at the PC can see the token.

## 4. Data model

### `config/deck.jsonc` (user-editable, committed)

```jsonc
{
  "server":  { "host": "0.0.0.0", "port": 8765 },
  "obs":     { "enabled": true, "url": "ws://127.0.0.1:4455" },
  "gpu":     { "enabled": true },
  "system":  { "disks": ["C:\\"] },
  "panel":   { "pixelShift": true, "dimAfterMinutes": 0, "clock24h": false },
  "actions": {                                   // name → what the PC does
    "youtube":  { "type": "url",    "url": "https://youtube.com" },
    "steam":    { "type": "url",    "url": "steam://open/main" },
    "taskmgr":  { "type": "keys",   "combo": "ctrl+shift+esc" },
    "notepad":  { "type": "launch", "path": "notepad.exe", "args": [] }
  },
  "pages": [
    { "id": "desk", "title": "Desk", "columns": 6, "rows": 3,
      "widgets": [
        { "type": "clock",  "x": 1, "y": 1, "w": 2, "h": 1 },
        { "type": "button", "x": 1, "y": 3, "label": "YouTube", "icon": "▶", "action": "youtube" },
        { "type": "button", "x": 2, "y": 3, "label": "Go live", "action": "obs.toggleStream",
          "hold": true, "activeWhen": "obs.streaming" }
      ] }
  ]
}
```

Action types: `launch {path, args?}`, `url {url}`, `keys {combo}`, `media {command}`,
`volume {command, step?}`, `obs {command, scene?, input?}`, `sequence {steps: [name...], delayMs?}`.

Widget types: `clock`, `cpu`, `ram`, `gpu`, `network`, `disk`, `battery`, `media`, `volume`,
`button`, `obs-status`, `obs-scenes`, `obs-mute`, `spacer`.

### `config/secrets.json` (generated on first run, git-ignored)

`{ "token": "<32 random bytes, base64url>", "obsPassword": "" }`

### State topics

| Topic | Shape (abridged) | Source, rate |
|-------|------------------|--------------|
| `system` | `cpu %, cores[], ramUsed, ramTotal, disks[], uptime` | `os`, `fs.statfs`, 1 s |
| `gpu` | `name, util, temp, vramUsed, vramTotal, power` or `null` | `nvidia-smi -lms 2000` |
| `media` | `title, artist, app, status` or `null` | WinRT via helper, 1 s |
| `audio` | `volume, muted, micMuted` | helper, 1 s |
| `net` | `rx, tx` (bytes/s, physical adapters only) | helper counters → rate in Node, 1 s |
| `battery` | `percent, charging` or `null` | helper, 1 s |
| `obs` | `connected, canLaunch, streaming, recording, replayBuffer, scene, scenes[], inputs[{name, muted}], stream {timecode, kbps, droppedPct}, record {timecode}` | OBS events + 2 s status poll while live |
| `power` | `pending {command, secondsLeft}` or null, `error` | `PowerControl`, every second during a countdown |
| `tiga` | `connected, error, paused, busy, messages[{from, text, actions[{pendingId, summary, outcome}]}], reminders[]` | Tiga's phone API, 5 s poll + each command |

Protocol version 2 (power and Tiga). A panel and agent with different versions refuse each other with
"Reload the page"; the panel is served with `no-store`, so a reload always fixes it.

## 5. Deep dive

### Tiga (`agent/tiga/`, `agent/providers/tiga.ts`)

Tiga is a separate app (FastAPI in WSL). DeskDeck talks to it with the API Tiga built for remote devices, its
**phone remote** (`/api/phone/*`, Tiga's ADR-0007), so every command goes through Tiga's own brain, tool tiers,
pause switch, confirmations and audit log, exactly as from Tiga's phone page.

```
phone ──ws──▶ hub ──"tiga.ask {text}"──▶ TigaProvider ──HTTP, X-Tiga-Phone──▶ Tiga :8000 /api/phone/command
  ▲                                         │ (returns at once; busy = true)
  └──────── state "tiga" (messages, busy, reminders) ◀── reply arrives (can take a minute with Claude)
```

- **Transport.** The agent runs on Windows; WSL forwards `127.0.0.1:8000` to Tiga, and Tiga sees the agent as
  `127.0.0.1`, i.e. "this PC". Node's `fetch` sends no `Origin`, so Tiga's cross-site write guard lets it through.
- **Pairing.** `PairedTiga` uses `secrets.json` `tigaToken` if set; otherwise it asks Tiga's
  `/api/settings/phone`, which Tiga answers only to its own PC. On a 401 (someone pressed *New pairing code*) it
  asks again once. A refused code means Tiga did nothing, so the retry cannot run a command twice.
- **Async answers.** `tiga.ask` validates, records the question and returns; the answer lands in the `tiga`
  topic. The phone's 6 s action timeout never meets a slow model, and every phone sees the same conversation
  (last 30 messages, in memory only; Tiga keeps the real history).
- **Taps.** Confirm / Cancel / reminder *Done* send Tiga's own ids, checked to be short `[A-Za-z0-9_-]` strings.
  Pause / resume are Tiga's own words ("Tiga stop", "resume"), so they work even when a model is down.
- **Errors in plain words:** not running (with the start command), phone remote off (`TIGA_PHONE=on`), not
  paired, took too long.
- **Demo.** `DemoTigaBackend` answers a few phrases, asks for one confirmation and keeps two reminders.

### Power (`agent/power.ts`)

`lock`, `sleep`, `screenOff` run at once through the helper (`LockWorkStation`, `SetSuspendState`, a posted
`SC_MONITORPOWER`). `shutdown`, `restart`, `hibernate`, `signout` start a countdown in the agent
(`power.graceSeconds`, published every second) and then run `shutdown.exe` with `/t 0` and **no** `/f`, so apps
with unsaved work still get to object. The countdown lives in the agent, not in Windows, because
`shutdown /t N` implies `/f`. A second press replaces the countdown; `power.cancel` stops it.

### OBS on this PC (`agent/obs/local.ts`)

Finds `obs64.exe` (Program Files, Steam) and reads `%APPDATA%\obs-studio\plugin_config\obs-websocket\config.json`,
re-read on every connection attempt. That supplies the WebSocket password when `secrets.json` has none, tells the
phone why OBS can't be reached, and lets `obs.launch` start OBS from its own folder (it refuses to start elsewhere).

### Windows helper (`agent/platform/pshost.ps1`)

- Started once (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File ...`), compiles one C# class,
  then loops on `stdin` lines `{"id":7,"cmd":"snapshot"}` → `stdout` `{"id":7,"ok":true,"result":{...}}`.
- `pshost.ts` keeps a pending-request map with 3 s timeouts. If the process dies it restarts with
  backoff (1 s → 30 s) and in-flight requests fail fast.
- Commands: `snapshot`, `keys {vks[]}`, `volume {command, value}`, `mic {command}`, `power {command}`.

### OBS client (`agent/obs/client.ts`)

- Hello → Identify (SHA-256 challenge auth when a password is set) → Identified.
- Subscribes to General | Scenes | Inputs | Outputs events.
- `obs.ts` reconnects every 3 s while a phone is connected. On connect it loads the scene list,
  inputs with audio (mute state), and stream / record / replay status. Events patch the state.
  While streaming or recording it polls `GetStreamStatus` / `GetRecordStatus` every 2 s for
  timecode, kbps (bytes delta) and dropped frames.

### Error handling

| Failure | Behaviour |
|---------|-----------|
| OBS not installed / server off / not running / wrong password | `obs.connected=false` with an `error` that names the fix; OBS widgets grey out; *Open OBS* when installed; retries every 3 s |
| Tiga not running / phone remote off / unpaired | `tiga.connected=false` with an `error` that names the fix; sending shows it as a toast; retries every 5 s |
| Power command fails (e.g. hibernate disabled) | `power.error` shown on the Power tile; the action's toast if it failed at once |
| Helper crash | Restarted with backoff; `media`/`audio` go stale and then null |
| `nvidia-smi` missing | `gpu` is `null`; the widget says "No GPU data" |
| Bad `deck.jsonc` edit | Logged with the path of the bad field; previous layout stays live |
| Wi-Fi drop / agent restart | Panel shows a small "reconnecting" dot, keeps the last values, retries with backoff |
| Action fails | `result.ok=false` → toast on the phone |

### Security

- **Capability model.** The phone can only name actions. There is no "run this command" message.
  Built-ins that take arguments validate them (scene and input names are strings ≤ 200 chars,
  volume 0–100, Tiga text ≤ 500 chars, Tiga ids short and alphanumeric).
- **What a paired phone can do** now includes locking / shutting down the PC (hold + countdown) and anything
  Tiga's phone remote allows; Tiga still asks for a tap before anything outward (mail, links). What is asked of
  Tiga is not written to DeskDeck's log.
- **Pairing token.** 256-bit random, compared in constant time. Delivered in the URL *fragment*
  (`#k=`), which browsers never send to servers or proxies. Stored in the phone's `localStorage`.
- **Bad-token throttling.** 10 failures per IP per 10 minutes → 10-minute block.
- **Loopback-only `/pair`.** The QR code is only visible from the PC itself.
- **Static files.** Allow-listed names only (no path joins), `Content-Security-Policy: default-src 'self'`.
- **Known limit.** Wi-Fi traffic is plain HTTP / WS in Phase 1: someone sniffing the same Wi-Fi
  could read the token. Fine on a home network; USB mode (`adb reverse`, localhost) avoids it.
  Phase 3 adds HTTPS with a pinned self-signed certificate in the Android wrapper.

## 6. Scale and reliability

- **Load.** One or two phones, about 5 small messages per second (< 2 KB/s). One Node process is
  ample. No horizontal scaling question.
- **Idle cost.** Providers start when the first phone authenticates and stop when the last one
  leaves, so the agent idles at ≈ 0 % CPU and the RTX GPU can sleep.
- **Observability.** Structured console log lines (`[obs] connected`, `[hub] phone paired from
  192.168.1.23`). `GET /health` on loopback returns provider status. No metrics stack needed.
- **AMOLED burn-in.** The panel shifts all content by up to 2 px every 3 minutes, and can dim after
  N idle minutes (`panel.dimAfterMinutes`).

## 7. Trade-offs made

| Decision | Gave up | Got |
|----------|---------|-----|
| Web panel instead of an Android app | Wake lock and full-screen over plain Wi-Fi | Zero install, instant tweaks |
| PowerShell helper instead of a .NET helper | ~1–2 s start-up, C# in a string | Nothing to install, one language in the repo |
| Poll media every 1 s instead of WinRT events | A little CPU | A much simpler helper |
| In-house OBS client | Maintained upstream code | 5 fewer dependencies, easy fakes in tests |
| JSON config instead of a visual editor | Drag-and-drop | Claude can edit it reliably; diffs are readable |

## 8. What to revisit as it grows

1. **Visual layout editor** at `/edit` on the PC once hand-editing `deck.jsonc` gets tedious.
2. **HTTPS / Android wrapper** if the phone moves to an untrusted network, or keep-awake becomes annoying.
3. **Event-driven media** (WinRT `MediaPropertiesChanged`) if the 1 s poll shows up in CPU profiles.
4. **Per-app volume** (Discord vs game vs music) needs `IAudioSessionManager2` in the helper.
5. **Chat widget** needs Twitch IRC over WebSocket (anonymous read is free) and YouTube's
   Live Chat API (needs an API key), which are the first outbound connections.
6. **Plugin widgets** (drop a file in `panel/src/widgets/`, auto-registered) if widget count passes ~30.
