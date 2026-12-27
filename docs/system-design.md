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
| F13 | Stream page explains what is missing (OBS not installed, server off, not running) and can open OBS | 2 |
| F14 | Twitch + YouTube chat in one read-only feed on the Stream page, no logins; mentions, first-timers, paid messages marked | 3 |
| F15 | Starting / Live / BRB / Ending keys: scene + mic in one tap; mic key; faders with mute for OBS audio | 3 |
| F16 | Stream health in words (network, encoder, GPU, reconnecting) next to the live timer | 3 |
| F17 | A home screen first (clock, now playing, doors with one live fact each); each door opens a focused section with tabs and a Home button; Android's back gesture goes home | 4 |
| F18 | The stream's scenes built in OBS from the phone, safely repeatable; CS2 captured by its window | 4 |
| F19 | Auto: the camera big in the CS2 menu, the game with the camera in a corner during a match, from CS2's own game state; any shot key takes over | 4 |
| F20 | Camera over the game in four spots clear of CS2's HUD, three sizes, on or off; 4:3 games kept in shape or stretched | 4 |
| F21 | Starting, BRB and Ending screens served by DeskDeck into OBS; BRB turns the mic and camera off and runs a slideshow (match score, your pictures, links) | 4 |
| F22 | Stream details written ahead of time (titles, description, Twitch and YouTube tags, three sets for CS2), copied to the PC's clipboard from the phone | 4 |
| F23 | A small live picture of what viewers see, only while someone looks at it; album art with a matching glow on the home screen; a red (live) or amber (away) frame around the phone screen | 4 |
| F24 | Runs whenever the PC is on and signed in: no terminal, no WSL, no start button; comes back by itself after a crash | 4 |
| F25 | Between rounds: which Claude Code sessions are working, waiting or finished, on a page and a door; what one asks is held back while you are alive in a CS2 round | 5 |
| F26 | Home with its doors on a side rail, a clock the height of the phone, and one slot that shows what matters now | 6 |
| F27 | What you missed: mentions, paid messages, first-timers, subs and raids from while you were alive in a round, shown when you are out of it | 6 |
| F28 | The match on Home: map, score, one mark per round, your kills, deaths and assists, and how many agents wait | 7 |
| F29 | Focus timer: 15, 25 or 50 minutes from the clock, a white line round the phone that runs down, agents and chat held back until it ends | 7 |
| F30 | At rest: only a dim, wandering clock on black after some minutes without a touch, until something needs you | 7 |
| F31 | Claude's 5-hour and weekly limits: how much is gone, and whether it will last at this pace | 7 |
| F32 | A volume strip for every app with sound, the PC and the mic | 7 |
| F33 | Stream recap once a stream ends: length, matches, breaks, clips, chat; saved as a picture on the PC | 7 |
| F34 | Answer Claude Code from one phone: allow, deny or pick an option, with the whole command on the screen, over https | 8 |
| F10 | Native Android wrapper (auto-start, keep awake) | later |

### Non-functional

| Concern | Target |
|---------|--------|
| Latency, tap → action | < 100 ms on home Wi-Fi |
| Freshness | Stats 1 s; GPU 2 s; OBS events immediate; stream stats 2 s |
| Agent footprint | < 1 % CPU and < 120 MB RAM with a phone connected; near zero when no phone is connected |
| Availability | The agent is back within seconds of stopping; the phone reconnects by itself (backoff up to 5 s) after agent restarts, Wi-Fi drops or OBS restarts |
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
                 │ wss://<pc>:8766/ws │  (the phone that may answer Claude Code)
 ┌───────────────┴────────────────────▼──────────────┐
 │  Windows laptop: DeskDeck agent (Node 24 + TS)    │
 │                                                   │
 │  server.ts ── HTTP: panel files, /pair (PC only)  │
 │  door.ts ──── the same over https, no PC-only part│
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

### The show (version 0.4)

What viewers see is built from three inputs: the phone's keys, CS2's game state, and OBS. Everything stays on
this PC; nothing new talks to the internet.

```
  phone ── show.* / kit.* actions ──▶ hub ──▶ ShowProvider ◀── CS2 ── POST /cs2 (loopback, token) ── cs2.exe
                                               │   ▲                    Game State Integration file in
                                               │   │ events             csgo/cfg, written by "Set up"
                                   requests    ▼   │
                                          OBS WebSocket ── scenes: Starting Soon, Live, Game, Camera, BRB, Ending
                                               │
                     browser sources load      ▼
  OBS ── http://127.0.0.1:8765/overlay.html?screen=… ◀── GET /overlay/events (server-sent events, loopback)
                                                          OverlayFeed ◀── ShowProvider.overlay() + StreamKit.title
```

- **ShowProvider** (`agent/providers/show.ts`) owns the `show` and `preview` topics. It switches scenes, mutes
  and unmutes the mic around away screens, toggles and moves the camera, sets the game's fit, runs Auto every
  500 ms, and builds the scenes on request.
- **Director** (`agent/show/director.ts`) is the pure Auto rule: a function of (Auto on, current view, camera on,
  CS2 status, time) that returns a view or nothing.
- **Cs2Link** (`agent/show/cs2.ts`) parses CS2's messages and notices when the game goes quiet.
- **Scene builder** (`agent/show/scenes.ts`) adds only what is missing and never touches a scene that holds a
  source it didn't make.
- **OverlayFeed** (`agent/show/overlay.ts`) pushes `OverlayData` to the stream screens when it changes.
- **StreamKit** (`agent/show/kit.ts`) reads `config/stream.jsonc`, owns the `kit` topic, copies parts to the
  clipboard through the PowerShell helper.

## 3. API contract (WebSocket, JSON text frames)

Defined once in [`shared/protocol.ts`](../shared/protocol.ts) and imported by both sides.

| Direction | Message | Notes |
|-----------|---------|-------|
| phone → PC | `hello {token, protocol, client, secret?, code?}` | Must be the first frame, within 5 s, or the socket closes (4401). A wrong token closes with 4401 `auth failed`, the only close that makes the phone forget its pairing. An older `protocol` closes with 4426: the phone reloads and keeps its pairing. `secret` and `code` are only sent over https (see *Answering from the phone*) |
| PC → phone | `welcome {layout, state, agent}` | Full snapshot after successful auth; `agent.build` fingerprints the panel files; `agent.answers`: this phone may answer Claude Code |
| PC → phone | `layout {layout}` | After a `deck.jsonc` reload |
| PC → phone | `build {build}` | The panel files changed (checked every 2 s, sent once they hold still); phones reload themselves |
| PC → phone | `state {topic, data}` | Topics: `system`, `gpu`, `media`, `audio`, `net`, `battery`, `obs`, `power`, `chat`, `show`, `preview`, `kit`, `agents`, `asks` (only to the phone that may answer), `missed`, `focus`, `usage`, `mixer`, `recap`, `art` |
| phone → PC | `action {id, action, args?}` | `id` correlates the result |
| phone → PC | `answer {id, ask, yes, picks?}` | Only from the phone that may answer. Not an action, so no key in `deck.jsonc` can be set up to do it |
| PC → phone | `result {id, ok, error?}` | |
| PC → phone | `error {code, message}` | `auth_failed`, `protocol`, `rate_limited`, `bad_message` |
| both | `ping` / `pong` | Phone sends every 15 s; agent drops sessions silent for 45 s |

HTTP: `GET /` panel files (no secrets in them). `POST /pictures` takes the recap's picture from a paired phone: the pairing code
as `Authorization: Bearer`, PNG only, up to 4 MB, no cross-site requests, and wrong codes count towards the block. The PC names
the file. `GET /certificate` is a page with the steps to put DeskDeck's certificate on a phone, and `GET /deskdeck.crt` is that
certificate; both are 404 until it exists. The routes below answer **only to the PC itself**: the
connection must come from loopback *and* the `Host` header must be `127.0.0.1`, `localhost` or `[::1]` with
DeskDeck's port (a DNS-rebinding page fails the second check). None of them is on the https port.

| Route | What |
|-------|------|
| `GET /pair` | QR code with the pairing link, and the steps to let a phone answer Claude Code |
| `POST /pair/reset`, `/pair/answers/setup`, `/pair/answers/code`, `/pair/answers/remove` | The buttons on that page; refused from any other page |
| `POST /cs2` | CS2's game state. 200 when it carries the CS2 token, else 403. Bodies over 256 KB are dropped unread |
| `POST /agents` | One event from a coding agent (`agent/claude/hook.ts`). 200 when it carries the agents token, else 403. Same size limit |
| `POST /agents/ask` | A question a phone may answer. Stays open until there is an answer (200, with a proof), or none will come (204) |
| `POST /usage` | Claude's limits, from the status line (`agent/claude/status.ts`). Same token and size limit as `/agents` |
| `GET /overlay/events` | Server-sent events: one `OverlayData` JSON per change, `retry: 2000`, a comment every 20 s |
| `GET /overlay/pictures/<name>` | A BRB picture, only if `<name>` is in the folder's own listing |
| `GET /health` | Provider status |

`overlay.html`, `overlay.js`, `overlay.css` and `saira.woff2` are ordinary panel files: harmless without the
event feed, which only the PC can read.

## 4. Data model

### `config/deck.jsonc` (user-editable, committed)

```jsonc
{
  "server": { "host": "0.0.0.0", "port": 8765 },
  "chat":   { "twitch": "pD0t4", "youtube": "@3Tiga" },
  "show":   { "name": "pD0t4", "mic": "Mic/Aux", "startMinutes": 5, "camera": "" },
  "actions": { "cs2": { "type": "url", "url": "steam://rungameid/730" } },
  "pages": [
    // The first page is home when it has doors. A door opens a page; pages with the same group belong together.
    { "id": "home", "title": "Home", "columns": 3, "rows": 1,
      "rail": [{ "page": "stream", "label": "Stream", "icon": "broadcast", "fact": "stream" }],
      "widgets": [
        { "type": "clock", "x": 1, "y": 1 },
        { "type": "now", "x": 2, "y": 1, "w": 2 } ] },
    { "id": "stream", "title": "On air", "group": "stream", "columns": 6, "rows": 4, "widgets": [
        { "type": "show-preview", "x": 1, "y": 1, "w": 3, "h": 3 },
        { "type": "show-keys", "x": 4, "y": 1, "w": 3, "h": 4 } ] }
  ]
}
```

Action types: `launch`, `url`, `keys`, `media`, `volume`, `mic`, `mixer`, `focus`, `obs`, `show`, `kit`, `power`, `sequence`. Widget types and every field: [CONFIG.md](CONFIG.md).

### `config/stream.jsonc` (user-editable, committed)

The stream details: `sets[]` of `{id, label, rank, titles[], description (text or list of lines),
twitchTags[], youtubeTags[]}`. `{rank}` is filled from `rank`, or removed with its space when `rank` is empty.
Checked against the platforms' limits on load (title 100, description 5000, Twitch 10 tags of up to 25 letters
and digits, YouTube tags 500 characters in total); a bad edit keeps the last good details and says why on the
Titles page. Hot-reloaded like `deck.jsonc`.

### `config/local.json` (written by DeskDeck, git-ignored)

Choices worth keeping across restarts: `{auto, micWasMuted, previous, kitSet, kitTitle}`. Demo mode keeps them
in memory.

### `config/recap.json`, `config/usage.json` (written by DeskDeck, git-ignored)

The last stream with the notes for the one that is on, and Claude's limits as last heard. Both are checked in full when they
are read, and left out when they make no sense.

### `media/brb/` (yours, git-ignored apart from its README)

Up to 40 `.jpg`, `.png`, `.webp` or `.gif` files, shown between the BRB slides in name order.

### `config/secrets.json` (generated on first run, git-ignored)

`{ "token": "<32 random bytes, base64url>", "cs2Token": "<another 32>", "agentsToken": "<another 32>", "answerKey": "<another 32>", "approver": null, "obsPassword": "" }`.
The CS2 token also lives in CS2's own cfg folder, in the Game State Integration file; never in the repo. The hook reads
the agents token from this file, so Claude Code's settings hold no secret. Keys missing from an older file are added.
`answerKey` signs answers for the hook and is never sent. `approver` is the phone that may answer Claude Code: the SHA-256 of its
secret, and what it is called.

### `config/tls.json` (made on `/pair`, git-ignored)

`{ "root", "signer", "signerKey" }` in PEM: the certificate on the phone, the one it signed, and the key of the second. The key of
the first is never written anywhere.

### State topics

| Topic | Shape (abridged) | Source, rate |
|-------|------------------|--------------|
| `system` | `cpu %, cores[], ramUsed, ramTotal, disks[], uptime` | `os`, `fs.statfs`, 1 s |
| `gpu` | `name, util, temp, vramUsed, vramTotal, power` or `null` | `nvidia-smi -lms 2000` |
| `media` | `title, artist, app, status, timeline {position, duration, at}` or `null` | WinRT via helper, 1 s |
| `audio` | `volume, muted, micMuted, micVolume` | helper, 1 s |
| `mixer` | `apps[{id, name, volume, muted}]` or `null` | helper, 1 s, only while a phone looks at the mixer (`mixer.watch`, held 7 s) |
| `net` | `rx, tx` (bytes/s, physical adapters only) | helper counters → rate in Node, 1 s |
| `battery` | `percent, charging` or `null` | helper, 1 s |
| `obs` | `connected, canLaunch, streaming, recording, replayBuffer, scene, scenes[], inputs[{name, muted, volume}], stream {timecode, kbps, droppedPct, health, issue}, record {timecode}, streamError` | OBS events + 2 s status poll while live |
| `chat` | `sources[{platform, channel, status, detail}], messages[{platform, kind, author, color, text, role, paid, first, mention}]` (last 60) | Twitch IRC + YouTube polling, published at most every 250 ms |
| `missed` | `messages[]` (up to 12, as in `chat`), `total`, `from`: `round` or `focus` | MissedProvider, when a round ends for you or the next one starts, and when a focus timer ends |
| `focus` | `total` (s), `endsAt` or null while paused, `left` (s), `over`; `null` = none | FocusProvider, only when something about it changes: the phone counts down by itself |
| `usage` | `session {used, resetsAt}`, `week {…}`, `at`; `null` = not linked | Claude Code's status line, after its replies |
| `recap` | `startedAt, endedAt, matches[], breaks[], clips[], stats, chat {total, counts[]}, name, closed` or null | RecapProvider, when a stream starts or ends |
| `power` | `pending {command, secondsLeft}` or null, `error` | `PowerControl`, every second during a countdown |
| `show` | `view, since, auto, reason, missing[], busy, note, camera {on, spot, size}, fit, cs2 {status, linked, map, mode, score, stats, rounds[], round, playing}` | ShowProvider: OBS events, CS2 messages, a 500 ms tick |
| `preview` | `{image}` (JPEG data URL, 640×360) or null | `GetSourceScreenshot` every second while a phone says it is looking (`show.watch`, held 7 s) |
| `kit` | `sets[], set, title, error` | StreamKit, on load and on each pick |
| `agents` | `sessions[{id, name, state, what, since, seen}], quiet` | Claude Code's hooks, as they happen; also when `show.cs2.playing` changes |
| `asks` | `[{id, session, parts[{label, text, kind}], questions[{text, options[], several}]}]` or null | What can be answered right now, in full. Only sent to the phone that may answer |
| `art` | JPEG/PNG data URL or null | The helper reads the cover of what is playing 0, 2 and 5 s after the track changes; covers over 800 KB (base64) are skipped |

Protocol version 3 (chat, OBS volumes and health; 2 added power). The topics added since version 0.4 are
additions, so it stays 3: an older panel ignores topics it doesn't know. A panel and agent with different versions refuse each other with
"Reload the page"; the panel is served with `no-store`, so a reload always fixes it.

## 5. Deep dive

### Navigation (`panel/src/nav.ts`, `panel/src/main.ts`)

`homeOf(layout)` is the first page if it has a door. `sectionOf(layout, page)` is the home page alone, or the
pages that share the opened page's `group`, or that page alone. Only the current section is in the DOM, so a
closed section costs nothing and its widgets unsubscribe. Leaving home pushes a history entry, so Android's
back gesture (and Escape) returns home; the open page survives a reload through `sessionStorage`, while a fresh
start opens home. A deck with no doors keeps the old behaviour: every page in one swipeable row.

The keys for all this are on the rail (`panel/src/rail.ts`) when the home page has one, and in the bottom bar otherwise.
The rail costs 90 of the phone's 915 px of width and gives back 46 of its 412 px of height, which is what a sideways phone is short
of. The connection, the time and the live timer live in one element (`#status`) that moves between the two. While an agent
needs you, *Home* on the rail turns amber with a count, in a place that is always there, so no key moves for it.

### The one slot (`panel/src/widgets/now.ts`, `panel/src/slot/`)

The first view that wants the slot has it:

| View | When |
|------|------|
| focus | a timer runs, is paused, or has just run out |
| missed | chat said something to you in a round or in focus, and you are out of it |
| match | a CS2 match is on |
| song | otherwise |

An agent that needs you is on top of any of them, as an amber key with its question. What you can press sits at the foot of
the slot, so it stays where it is when that key comes.

The list is filled by measuring: it takes the messages that matter most until the next one wouldn't fit. Apps report how
far a song is only now and then, so the phone counts on from the last report (`panel/src/song.ts`), with the PC's clock from the
welcome message, because the phone's own can be some seconds off. When an app doesn't report it, there is no line.

### Glass (`panel/static/styles.css`)

The deck is dark and stays quiet until something needs you. One light sits above the upper left corner, and everything you
can press is glass that catches it: a faint fill, and a 1px edge that is bright where the light lands and nearly gone in
the middle. Things you read (clock, numbers, chat, the song) sit straight on the dark with no box, so an edge always means
"you can press this". At home a second light comes from the cover of what is playing.

There is no `backdrop-filter`. The ground has no detail to blur, and on an always-on phone it would cost frames all day.

The deck has no colour of its own. Two colours mean something, and nothing else may use them:

| Looks like | Means |
|------------|-------|
| white ring | chosen |
| solid red, the only solid fill; red edge around the phone, and every glass edge turns red with it | viewers are getting this now |
| amber ring on a faint amber tint | held back from viewers, or needs you: a break, a muted mic, a hot GPU, a shutdown counting down, a lost connection |
| no light on it | can't be used right now; the words say why |

Recording is not on air, so it is white: the dot fills and the time runs. Chat shows each platform by its mark, because
YouTube's red would say "on air". In `deck.jsonc`, `color` on a button or door tints only its icon, and a page's `accent`
tints only the light behind it.

### Touch (`panel/src/main.ts`, `panel/src/widgets/context.ts`)

- A key changes on `pointerdown`, not on `:active`, which the browser may delay while it works out whether a touch
  is a scroll. Tabs also open on `pointerdown`: after a flick in the chat the browser holds back clicks for a moment.
- Keys that go live, end the stream or shut the PC down must be held. Sliding more than 16 px off the key cancels the
  hold, and a second finger is ignored (`test/hold.test.ts`).
- Toggles such as mute show the new state at once and go back if the PC hasn't confirmed it within 2.5 s.
- Nothing animates for ever, and a reconnect with the same layout doesn't redraw the page.

### Scenes (`agent/show/scenes.ts`, `agent/show/geometry.ts`)

| View | Scene | Holds, bottom first |
|------|-------|---------------------|
| starting | Starting Soon | background, Starting screen |
| game | Live | background, CS2, Webcam (corner), camera frame |
| clean | Game | background, CS2 |
| camera | Camera | background, Webcam (full), name tag |
| brb | BRB | background, BRB screen |
| ending | Ending | background, Ending screen |

- **CS2** is a `window_capture` of `cs2.exe` (Windows Graphics Capture, match by exe, no cursor, client area),
  because OBS's game capture can't hook CS2. Matching by exe means nothing else can end up on stream.
- **Webcam** is a `dshow_input` with *deactivate when not showing*: on BRB, Starting and Ending the camera is
  released and its light goes out. Setup picks the camera named in `show.camera`, else the first one whose name
  doesn't contain "virtual" (OBS's own virtual camera would film itself).
- **Background** is a solid colour under every screen, so a page that fails to load shows a calm colour instead
  of black.
- **Building is idempotent.** Missing scenes are created; an existing input is reused when its kind matches
  (versioned kinds compared loosely) and refused with a readable error when it doesn't; a scene holding any
  source DeskDeck didn't make is left alone and reported. Setup also raises OBS to 60 fps when it is at 30 or
  less (only when not live or recording), turns on the replay buffer setting (counts from the next OBS start),
  and writes CS2's settings file.
- **Camera spots** (`shared/camera.ts`) are shares of the canvas: width 17 / 22 / 28 %, 16:9, 1.25 % margin;
  the upper spots start at 34 % of the height (below the radar and kill feed), the lower ones end at 86 %
  (above health and ammo). The phone draws the same rectangles, so what you tap is what viewers see.

### Switching and the mic (`ShowProvider.#go`)

1. Into an away view (Starting, BRB, Ending) from a playing one: remember the view and, for BRB only, whether
   the mic was already muted by hand. Mute **before** the scene changes.
2. Change the scene.
3. Out of an away view: unmute **after** the scene changes, unless the mic had been muted by hand.
4. A mic problem (no input with that name) is reported after the switch, so the picture still changes.

A shot key (Game + cam, Game only, Camera) turns Auto off; away keys leave Auto as it was. "I'm back" returns to
what Auto wants, or to the remembered view when Auto is off. Turning the camera off disables it in both scenes
that use it and leaves the Camera shot for the game.

### Auto (`agent/show/director.ts`)

`wantedView = (cs2 is "match" or camera off) ? game : camera`. Auto acts only while on game, clean or camera,
treats clean as game, and waits before acting: 800 ms into the game, 4 s back to the camera, restarting the wait
whenever the wanted view changes. That rides out loading screens and a menu opened mid-round. It never leaves
an away screen.

### CS2 game state (`agent/show/cs2.ts`)

Valve's Game State Integration: a `gamestate_integration_deskdeck.cfg` in `csgo/cfg` makes CS2 POST JSON to
`http://127.0.0.1:<port>/cs2` with an auth token (throttle 0.5 s, heartbeat 10 s). CS2 reads the file when it
starts. `findCs2Cfg` looks in Steam's default library and every library in `libraryfolders.vdf`.

- **A map present means a match.** Player activity is unreliable: opening the menu mid-round reports "menu".
- **Score from your side**: CT or T score depending on your team.
- **Your own stats only**: kills, deaths and assists count only when the player's steamid is the provider's;
  while you spectate, your last numbers stay (same map).
- **Silence for 30 s** means CS2 closed: status off.
- **`playing`** is true only when the match and the round are both live, the player reported is you (while dead, it is
  the teammate you watch) and your health is above zero. Modes without rounds count as playing until the match is
  over. Anything missing or odd is false, so a fault shows a question too early, never too late.

- **`rounds`** is one flag per finished round. CS2 has a list of them (`map_round_wins`), but it starts again in overtime and
  names the side that won, not the team, while the teams change sides. So DeskDeck writes the rounds down itself as the score goes up, and uses CS2's
  list only when it joins midway. When the marks don't add up to the score, there are none.
- **The settings file is brought up to date** at start, if it is letter for letter what an older DeskDeck wrote.

### Focus (`agent/providers/focus.ts`, `panel/src/edge.ts`)

One timer on the PC. The phones get `endsAt` once and count down themselves, on the PC's clock from the welcome message. The line
round the phone is drawn once a second at most, and only when it has moved; a CSS animation would cost 40 times the work for the
same picture. On air the red edge has that place.

While it runs, `agents.quiet` is true as in a round, and what chat says to you is kept for afterwards. A pause lets the agents
through. A timer that runs out while you are alive in a round waits for the round.

### At rest (`panel/src/rest.ts`)

A black layer with the clock in grey over the page, which keeps its place but isn't drawn, and whatever the pages do on a
timer stands still (`ctx.every`). The clock moves a little every minute, at most 28 px, for the AMOLED screen.
`needsYou(store)` decides all of it: live or recording, a match, a running or finished timer, something missed, an agent,
a power countdown. The first touch is swallowed, so nobody mutes the mic by waking the phone. When the PC can't be reached,
what it last said counts for nothing, so a phone doesn't stay lit all night after the PC goes to sleep.

### Claude's limits (`agent/claude/status.ts`, `agent/providers/usage.ts`, `panel/src/usage.ts`)

Claude Code tells its limits to one place only: the command in its `statusLine` setting. `npm run agents` puts `status.ts` there,
which posts four numbers to `/usage` and then runs the status line you had, with the same input, and prints what that prints.
The pace is a straight line from the start of the window to its reset. What you use at this rate gives the time it runs out.

### Stream recap (`agent/providers/recap.ts`, `panel/src/widgets/recap.ts`)

The provider takes notes while OBS streams, from the topics the others own: matches and scores from `show`, breaks from
the view, chat counts from `chat`, and clips from OBS's own event. It writes them down on every change and once a minute, so a
restart goes on with the same stream. OBS reconnecting isn't an end; starting again within five minutes isn't a new stream; and
less than two minutes is a test.

The phone draws the picture on a canvas with the same chart code as the page, and sends it to `POST /pictures`. The PC checks that
it is a PNG and saves it in `Pictures\DeskDeck` under the stream's date.

### Nothing jumps (`panel/static/styles.css`)

What can change size has its room from the start: numbers have the width of their longest value and the same width for every digit,
lines that come and go (a mic problem, a rail key's fact) keep their place while empty, and the page stays hidden until the
deck is there. Measured on a slow connection with Chrome's layout-shift API: 0.10 before, 0.00 now on every page at load.

### Between rounds (`agent/claude/`, `agent/providers/agents.ts`, `panel/src/agents.ts`)

Claude Code runs `hook.ts` on eight events in the background, and on two in the foreground: `SessionEnd` (a background hook
would die with it) and `PermissionRequest` (only there may it answer, see below). The hook boils the event down to one line and
posts it to `/agents`; it prints nothing and always exits 0, so it can't approve, block or delay anything. It starts without a
shell, so paths with spaces are safe.

| Claude Code's event | Becomes | On the phone |
|---------------------|---------|--------------|
| `UserPromptSubmit` | `prompt` | working |
| `PermissionRequest`, `Elicitation` | `ask` | nothing yet, but the details are kept |
| `Notification` (`permission_prompt`, `elicitation_*`) | `waiting` | needs a yes / has a question |
| `PostToolBatch`, `ElicitationResult` | `answered` | working |
| `Stop` | `done`, or `paused` while a subagent it waits for still runs | finished, or working |
| `StopFailure` | `stopped` | stopped, and why |
| `Interrupt` | `interrupted` | finished, already seen |
| `SessionEnd` | `end` | gone |

Measured with Claude Code 2.1.355, and what the design leans on:

- `PermissionRequest` fires the moment the question appears, `Notification` about six seconds later and only if nobody
  has answered. So a question you answer at your desk never reaches the phone.
- Nothing fires when you say yes; the next event is the end of the tool calls. A long command therefore stays amber until
  it is done.
- Hooks run side by side and can arrive out of order. Each carries the time its process started, and one that is older
  than the last answer or prompt is ignored.
- Subagents ask on their own: open questions are kept per asker, and answering one leaves the others.

`quiet` is `agents.betweenRounds && show.cs2.playing`, or a focus timer running. Being quiet changes nothing about the sessions, only whether they call
for you: `callers()` is empty, so the door, the key in the bar and the page stay calm. Sessions go after 12 hours without a
word, finished ones after 2.

### Answering from the phone (`agent/door.ts`, `agent/certificate.ts`, `agent/approver.ts`, `agent/claude/ask.ts`, `panel/src/widgets/ask.ts`)

A yes can let a command run on the PC, so being paired isn't enough. The phone has to come in over https *and* know a secret of
its own. One phone at a time.

**The connection.** Over plain http anyone on the Wi-Fi could read the question, or change the page and press *Allow* themselves.
Browsers only do https with a certificate they trust, and nobody hands those out for a PC at home, so DeskDeck makes them:

| Certificate | Lives | Good for |
|-------------|-------|----------|
| Root | On the phone, put there once. Its key signs the signer and is thrown away | 10 years |
| Signer | On the PC, with its key. Name constraints (critical) limit it to private network addresses and the made-up name `deskdeck.internal` | 10 years |
| Server | In memory: a new key and certificate for the addresses the PC has now, at start, every day, and within 30 s of a change | 30 days |

So the phone's certificate survives a new address, and whoever stole `tls.json` could pose as this deck on a home network but not as
a website. Checked: OpenSSL and Chrome 159 accept the deck's address; with a certificate made with the signer's key, OpenSSL refuses
a public address and Chrome a website. Chrome on Android trusts certificates its owner installed; most other apps don't look at them.

**The phone.** *Let a phone answer* on `/pair` makes a code (32 random bytes, 3 minutes, one use) and shows it as a QR code for the
https address. The page makes up a secret, sends both, and from then on the secret is enough. The PC keeps its SHA-256. *Take that
away* and *Unpair all phones* put that phone out at once and hand every open question back to the PC.

**The question.** The hook for `PermissionRequest` posts everything the tool would use to `/agents/ask` and waits. When no phone may
answer, it gets a 204 straight away. Claude Code shows its own question meanwhile and takes the first answer.

- The phone gets `asks` with every field of the tool's input, the command first; Claude's own description comes after it, because the
  command is what runs. Characters that are invisible or turn text around show as their number (`⟨202E⟩`).
- *Allow* takes a hold, and only once the end of the text has been on the screen. A new question gets a new id, and an answer to an
  older one is refused.
- Plans, forms from MCP servers and anything over 12,000 characters stay on the PC. So does "always allow".
- The answer carries an HMAC over the hook's nonce, made with `answerKey`. Another program that took DeskDeck's port could not say yes.
- `claude -p` has nobody to ask, so there the hook only reports (`CLAUDE_CODE_SESSION_ATTENDED`).

Measured with Claude Code 2.1.358:

- An answer on the PC wins if it is first; a later one from the hook is ignored. After a no there, Claude Code ends the hook and the
  question leaves the phone. After a yes there it says nothing until the tool is done, so the question stays on the phone. A *Deny*
  then comes too late, and the phone says so when Claude Code hasn't gone on within 3 s.
- A picked option goes back as `updatedInput.answers`, by the question's text; several picks are joined with a comma.
- Tools that Claude calls side by side are asked about one at a time.

### What you missed (`agent/providers/missed.ts`, `shared/missed.ts`)

The same `show.cs2.playing` decides what happens to chat. The provider reads the `chat` topic as it changes, because that
holds only the last 60 messages and a busy chat can push a question out of it within a round.

- **Going into a round** empties the list. **While you are in it**, messages worth coming back to are kept but not sent.
  **Out of it**, the list goes to the phones, and stays as it is: what is said from then on you can read yourself.
- **Worth coming back to**, most first: paid, your name, subs and raids, a first message. Your own never are.
- YouTube chat is fetched every few seconds, so for 15 s after a round a message still counts if it was sent before the end.
- The list lives on the PC, so a phone that reloads or joins late has it too, and *Got it* on one clears it on all.
- After the last round nothing would clear it, so it goes after five minutes.

### Stream screens (`panel/src/overlay.ts`, `agent/show/overlay.ts`)

One small bundle, five screens chosen by `?screen=`: `starting` (countdown from when Starting went up, title,
links), `frame` (a player card under the camera: name and K/D), `camera` (name tag), `brb` (slides every 9 s:
this match, tonight's title, where to find you, your pictures in between), `ending` ("GG", name, links). Sized
in `rem` = 1/192 of the width, so they are the same at 720p and 1080p. The OBS browser sources shut down when
not visible and restart when shown, so a screen always starts fresh. On every OBS connect the sources are
pointed at the current address and reloaded (they go blank when OBS started before DeskDeck).

### Stream details (`agent/show/kit.ts`)

Three sets (Premier, FACEIT, With friends) with five titles each, a description, and tags for both platforms.
The phone picks a set and a title; each copy button puts one part on the PC's clipboard (base64 over the helper,
so emoji survive), ready to paste into Restream's *Update titles*. The chosen title also feeds the Starting
screen and the name tag. Why the words are what they are: [research/cs2-streaming.md](research/cs2-streaming.md).

### Stream chat (`agent/chat/`, `agent/providers/chat.ts`)

Read-only by design: reading needs no login on either platform, and while gaming the streamer answers chat out
loud. Both readers run on the PC only while a phone is connected, like every provider.

- **Twitch** (`twitch.ts`): Twitch's IRC over WebSocket with the documented anonymous nick (`justinfanNNNNN`),
  `CAP REQ twitch.tv/tags twitch.tv/commands`, `JOIN #channel`. Tags give display name, colour, badges (role),
  `first-msg` (first-time chatter) and Bits; `USERNOTICE` gives subs and raids as events. Reconnects with
  backoff (2 s → 30 s) and on `RECONNECT`.
- **YouTube** (`youtube.ts`): there is no key-free API, so it does what youtube.com's pop-out chat does:
  `/@handle/live` → the live video id (canonical link + `isLiveNow`), `/live_chat?v=…` → `ytInitialData`
  with the *Live chat* (unfiltered) continuation, then `POST /youtubei/v1/live_chat/get_live_chat` with that
  token, every `timeoutMs` (clamped to 1.5–8 s). Shows the last 15 messages from before connecting. No live
  stream → checks again every 30 s. This is the fragile part of DeskDeck: if YouTube changes its pages, fix
  this one file (its parsers have fixture tests). The official Data API was rejected: it needs a Google Cloud
  key and its quota (10,000 units/day, 5 per poll) lasts under two hours of chat.
- **Provider**: merges both, drops repeats by id, keeps 60, marks mentions (your channel names + `chat.highlight`,
  whole words, never your own messages), and publishes at most every 250 ms, so a busy chat costs at most four
  small frames a second. The panel appends new lines instead of redrawing, and pauses auto-scroll while you
  read back.

### Stream health (`agent/obs/health.ts`)

While live, the 2 s poll also asks OBS for `GetStats`. The last ~10 s of three counters decide the state, worst
first: frames dropped by the **network** (`GetStreamStatus`), skipped by the **encoder**, and missed by
**rendering** (GPU maxed out by the game). ≥1 % → *warn*, ≥5 % → *bad*, plus *reconnecting* and *almost
nothing sent*. The phone shows one short sentence naming the fix, e.g. "Frames are dropping. Lower the
bitrate". Using a window, not the totals, means a hiccup ten minutes ago doesn't keep the strip red.

### Moments and mixer

`obs.moment {scene, input?, mute?}` switches the scene and sets the mic in one action. Muting happens **before**
the switch and unmuting **after** it, so the mic is never live on the BRB screen or the start of *Live*. The
scene is checked against OBS's current list first, so a missing scene fails before anything changes.
Faders map 0–100 linearly onto -60 … 0 dB (0 = silent, OBS's -100 dB), which feels even under a thumb.
The phone throttles fader updates to one per 120 ms and ignores OBS's echo while a finger is down.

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

### Always on (`agent/service.ts`, `agent/install.ts`, `agent/windows-setup.ps1`, `agent/waiting.ts`)

```
Windows starts ─▶ task "DeskDeck before sign-in" ─▶ node waiting.ts          page: "Your PC is on"
                                                    Local Service account    │ ended by the service
you sign in ────▶ task "DeskDeck" ─▶ node service.ts --background ─▶ node service.ts ─▶ node main.ts --no-qr
                                     (leaves at once)                no window           restarted when it stops
```

- **Two scheduled tasks**, not the Startup folder, which Windows holds back for a minute or two after sign-in. The
  sign-in task runs as you, with your normal rights, because keys, media and apps belong to your desktop. Fast
  start-up resumes instead of booting and skips boot triggers, so the other task also listens for the Kernel-Boot
  event that comes with both.
- **Back within five minutes.** The service restarts the agent; the sign-in task restarts the service. Every five minutes
  it runs `service.ts --background`, which looks at the control pipe and leaves without a word when a service answers.
  `conhost --headless` keeps the look windowless, so nothing flashes over a game. An update puts a `logs/updating` mark
  down while it swaps the files, which the look respects for at most five minutes.
- **Before sign-in there is only a page.** `waiting.ts` knows no pairing code, controls nothing and imports nothing. It
  runs as Windows' least-privileged account from `Program Files`, where only an administrator can change it: a
  program that runs before sign-in must not be editable by anything running as you. It checks for the real deck every
  1.5 s and reloads into it.
- **Never as administrator.** Only `windows-setup.ps1` is, once, after Windows has asked you. `install.ts` compares
  what is in place with what it needs (tasks, addresses, waiting page) and asks again only when something differs. If
  you say no, a Startup shortcut does the job, later and less reliably.
- **One address for good.** `server.addresses` are added to the Wi-Fi adapter next to the router's own, and saved for
  later starts, so the phone's bookmark survives a new lease. Windows keeps using the router's address for outgoing
  traffic (`skipassource`). The phone is told the fixed address when it connects, and moves there, pairing included, if
  it can reach it. An address another device already has is reported by the install and left alone.
- **Awake while in use.** `SetThreadExecutionState` holds off automatic sleep while a phone is connected or OBS is live,
  and only on mains power. The screen may still turn off.
- **A copy on Windows**, in `%LOCALAPPDATA%\DeskDeck`. The project lives in WSL, and an agent started from there goes
  down whenever WSL restarts, which it does on its own. `install.ts` copies the code, the built panel and the two npm
  packages; `secrets.json`, `local.json` and BRB pictures are only copied when missing, so an update never unpairs a
  phone or unlinks CS2. A config file that was changed in the copy is kept as `<name>.previous`.
- **The service** starts the agent and starts it again when it ends, after 1 s, doubling to 30 s while it keeps
  failing, and back to 1 s after a minute of running. Output goes to `logs/deskdeck.log`, with one older file at 1 MB.
- **One at a time.** The service holds the named pipe `\\.\pipe\deskdeck-service`; a second one finds it taken and
  leaves. Updating and uninstalling send `stop` through it.
- **Updates don't interrupt a stream.** The new code is copied next to the old one first, and DeskDeck only stops for
  the swap. While OBS is streaming or recording (`live` in `/health`) the install refuses.
- **No orphans.** Service and agent share an IPC channel. When it closes, because the service was told to stop or was
  killed, the agent shuts down instead of holding the port.

### Windows helper (`agent/platform/pshost.ps1`)

- Started once (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File ...`), compiles one C# class,
  then loops on `stdin` lines `{"id":7,"cmd":"snapshot"}` → `stdout` `{"id":7,"ok":true,"result":{...}}`.
- `pshost.ts` keeps a pending-request map with 3 s timeouts. If the process dies it restarts with
  backoff (1 s → 30 s) and in-flight requests fail fast.
- Commands: `snapshot`, `keys {vks[]}`, `volume {command, value}`, `mic {command, value}`, `power {command}`, `copy {b64}`, `art`,
  `mixer`, `mixer-set`, `pictures` (where the Pictures folder is).
- `mixer` is Core Audio's list of what has sound on the default output (`IAudioSessionManager2`). Sessions of one program
  are one strip (`agent/platform/sessions.ts`). It is asked for once a second while a phone shows the mixer, and never otherwise.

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
| Twitch channel wrong / YouTube not live / YouTube changed its pages | Chat source pill says so (`error` / `not live`), with one line why; the other platform keeps working |
| Power command fails (e.g. hibernate disabled) | `power.error` shown on the Power tile; the action's toast if it failed at once |
| Agent crash | The service starts it again within seconds and logs why; phones reconnect by themselves |
| Router gives the PC another address | Nothing changes with `server.addresses` set; without it the phone can't find the PC until you scan the code on `/pair` again. Its certificate stays good |
| Port 8766 is taken, or the PC has no home-network address | `/pair` says so; everything else works |
| DeskDeck stops while a question waits | The hook ends without a word, and the question on the PC stands |
| The fixed address belongs to another device | Windows marks it *Duplicate*; the install says so, and you pick another one |
| Helper crash | Restarted with backoff; `media`/`audio` go stale and then null |
| `nvidia-smi` missing | `gpu` is `null`; the widget says "No GPU data" |
| Bad `deck.jsonc` edit | Logged with the path of the bad field; previous layout stays live |
| Wi-Fi drop / agent restart | Panel shows a small "reconnecting" dot, keeps the last values, retries with backoff |
| Go live with no stream service / key in OBS | Refused before OBS is asked, with the fix ("Settings → Stream → Restream.io → Connect Account") as the toast and on the Go Live tile |
| OBS starts but can't connect (wrong key, server down), or never starts | `obs.streamError` from the stream events (starting → stopped), or after 10 s with no start; the Go Live tile turns red and says why until the next try |
| DeskDeck updated (new panel files or protocol) | The phone reloads itself and stays paired; it waits while you type, and asks for a manual reload instead of looping if it reloaded in the last 20 s |
| Stream scenes missing or empty | `show.missing` lists them; the preview tile becomes *Set up my scenes*; switching to a missing view says to set up first |
| A scene already holds your own sources | Left alone; the setup note names it |
| An OBS source with one of DeskDeck's names but another kind | Setup stops: "rename it in OBS, then try again" |
| No camera found | Scenes are built anyway; the note says to plug one in and set up again |
| CS2 not linked, not running, or the file is new | `show.reason` says *Waiting for CS2* / *CS2 isn't running*; the setup note asks for one CS2 restart |
| Mic input missing | The scene still switches; the toast says the mic may still be on and names the input |
| Clip it before the replay buffer exists | Toast: close and reopen OBS once (setup turned the setting on); if it exists but is off, it is started and you're told to tap again |
| DeskDeck isn't running when Claude Code reports | The hook gives up without a word; the session shows again at its next event |
| Claude Code's settings aren't valid JSON | `npm run agents` says so and leaves the file alone |
| CS2 not linked, or its data unclear | Questions show at once |
| `stream.jsonc` broken | The Titles page shows the first error; the last good details stay |
| Overlay page loses DeskDeck | `EventSource` retries every 2 s; the screen keeps the last data |
| Action fails | `result.ok=false` → toast on the phone |

### Security

- **Capability model.** The phone can only name actions. There is no "run this command" message.
  Built-ins that take arguments validate them (scene and input names are strings ≤ 200 chars,
  volume 0–100).
- **What a paired phone can do** includes locking and shutting down the PC (hold + countdown).
- **Pairing token.** 256-bit random, compared in constant time. Delivered in the URL *fragment*
  (`#k=`), which browsers never send to servers or proxies. Stored in the phone's `localStorage`.
- **Bad-token throttling.** 10 failures per IP per 10 minutes → 10-minute block.
- **PC-only routes.** `/pair`, `/cs2`, `/agents`, `/usage`, `/overlay/*` and `/health` need a loopback connection *and* a localhost
  `Host` header, so neither the Wi-Fi nor a DNS-rebinding web page can read the overlay feed or forge game
  state. `/cs2`, `/agents` and `/usage` also need a token of their own (constant-time compare) and drop bodies over 256 KB.
- **BRB pictures** are served only by names from the folder's own listing; a name with a path in it is simply
  not in the list.
- **Coding agents.** Until you let a phone answer, DeskDeck only listens. A paired phone is sent a session's title or folder name
  and one line about the question. The one phone that may answer is sent the whole question, commands and file contents included,
  over https only. Nothing is ever approved without a press on that phone.
- **What that doesn't cover.** A program that runs on the PC under your name can open `/pair` or read `config/` like you can, so it
  could make itself the phone; you'd notice, because yours would stop being able to answer. While you
  install the certificate, someone who controls the Wi-Fi could hand the phone another one; compare the fingerprint on `/pair`
  with the phone's settings to rule that out.
- **Clipboard.** The phone can only copy parts of `stream.jsonc` (`kit.copy {part}`) and the last recap (`recap.copy`), never
  arbitrary text.
- **The one upload.** A paired phone can save the recap's picture, and nothing else, in one folder, under a name the PC picks.
- **Static files.** Allow-listed names only (no path joins), `Content-Security-Policy: default-src 'self'`.
- **Known limit.** Wi-Fi traffic is plain HTTP / WS in Phase 1: someone sniffing the same Wi-Fi
  could read the token. Fine on a home network. The https address avoids it, once a phone has the certificate; USB mode
  (`adb reverse`) does too, but there the phone's apps count as the PC itself.

## 6. Scale and reliability

- **Load.** One or two phones, about 5 small messages per second (< 2 KB/s). One Node process is
  ample. No horizontal scaling question.
- **Idle cost.** Providers start when the first phone authenticates and stop when the last one
  leaves, so the agent idles at ≈ 0 % CPU and the RTX GPU can sleep. Exception: while OBS is streaming or
  recording everything stays on, so Auto keeps following the game with the phone asleep.
- **Preview cost.** One 640×360 JPEG a second, only while a phone has said in the last 7 s that it is looking.
- **Observability.** Structured console log lines (`[obs] connected`, `[hub] phone paired from
  192.168.1.23`), kept in `logs/deskdeck.log` when it runs in the background. `GET /health` on loopback returns
  provider status. No metrics stack needed.
- **AMOLED burn-in.** The panel shifts all content by up to 2 px every 3 minutes, and rests on a dim clock that wanders
  (`panel.restAfterMinutes`), or only dims (`panel.dimAfterMinutes`).

## 7. Trade-offs made

| Decision | Gave up | Got |
|----------|---------|-----|
| Web panel instead of an Android app | Wake lock and full-screen over plain Wi-Fi | Zero install, instant tweaks |
| PowerShell helper instead of a .NET helper | ~1–2 s start-up, C# in a string | Nothing to install, one language in the repo |
| Poll media every 1 s instead of WinRT events | A little CPU | A much simpler helper |
| In-house OBS client | Maintained upstream code | 5 fewer dependencies, easy fakes in tests |
| JSON config instead of a visual editor | Drag-and-drop | Claude can edit it reliably; diffs are readable |
| Read-only chat, no logins | Replying from the phone, follows / subs alerts that need OAuth | Nothing to sign in to or keep secret; works the first time |
| YouTube chat via the website's own feed | An official, stable API | No Google Cloud key, no daily quota running out mid-stream |
| Restream for multistreaming | Restream's limits on the free plan; per-platform live status | One OBS output and one Go live key; half the upload of streaming twice |
| Whole chat list per update (throttled) | A few KB more per frame | No delta protocol; a reconnecting phone is never out of sync |
| Doors on a side rail instead of tiles on the home screen | The fact under each door, unless it matters | A clock and a slot with the phone's whole height; the same keys on every page |
| Home screen with doors instead of one long row of pages | One swipe to anything | Each screen does one job; nothing is dumped on one page |
| Auto from CS2's game state only | Switching on things CS2 doesn't report (a death cam, a clutch) | No image recognition, no game hooks; Valve's own supported feed |
| Overlays as DeskDeck pages in OBS browser sources | A little CPU in OBS while a screen is visible | Live score, title and countdown without editing scenes; one place to restyle |
| Server-sent events for overlays instead of the WebSocket | A second transport | Read-only, no pairing token inside OBS, auto-reconnect for free |
| Copy-to-clipboard for titles instead of setting them through the platforms' APIs | One paste in Restream per stream | No OAuth, no tokens to keep; Restream sets both platforms at once |
| Scheduled tasks and a fixed address instead of a Startup shortcut and the router's address | One administrator prompt at install | Up seconds after sign-in, and always at the same address |
| A page before sign-in instead of the whole deck | PC numbers on the lock screen | Nothing with rights or secrets runs before you sign in |
| Holding questions back on CS2's word alone | Quiet moments in other games | No guessing from windows or sound; when in doubt it shows the question |
| One slot on Home instead of a grid of tiles | Seeing match, chat and song at once | One thing at a time, big enough to read from the chair |
| The focus timer on the PC, not the phone | The timer when DeskDeck restarts | The same timer on every phone, and agents and chat know about it |
| Our own status line in Claude Code for the limits | A few of its footer hints, if you had no status line | The real numbers, from the only place that has them; no login, no web page to read |
| Our own certificate on the phone instead of a USB cable, a VPN or an app | A few minutes in the phone's settings, and its warning | No cable, no account, no other company; works in the phone's own browser, and again after the PC's address changes |
| Claude Code's hooks instead of reading its files or screen | A yes shows only when the tool is done | Supported, documented events; works in WSL and Windows alike |
| Building scenes in the user's OBS | Their scene collection changes | Going live never streams black; repeatable and leaves their own scenes alone |

## 8. What to revisit as it grows

1. **Visual layout editor** at `/edit` on the PC once hand-editing `deck.jsonc` gets tedious.
2. **https for every phone**, not only the one that answers Claude Code, or an **Android wrapper** if keep-awake becomes annoying.
3. **Event-driven media** (WinRT `MediaPropertiesChanged`) if the 1 s poll shows up in CPU profiles.
4. **Sound on other outputs.** The mixer shows only apps on Windows' default output; headphones for Discord alone would need
   a strip's device next to its name.
5. **Chat replies and alerts** (follows, subs, raids from YouTube) need Twitch and Google OAuth; add them only
   if read-only chat turns out not to be enough. If YouTube's page format breaks often, switch YouTube to the
   official API with a key.
6. **Viewer counts** per platform (Twitch Helix needs an app token; YouTube's watch page has "watching now").
7. **Plugin widgets** (drop a file in `panel/src/widgets/`, auto-registered) if widget count passes ~30.
8. **Set the title through the APIs** (Twitch Helix `channels`, YouTube `liveBroadcasts`) if pasting into Restream
   each stream gets old; that brings OAuth and token storage.
9. **More Auto triggers** from CS2's data: a round-end replay, freeze-time camera, a "death cam" shot. Only if
   viewers ask; every trigger is a chance to switch at the wrong moment.
10. **Plans on the phone.** Saying yes to a plan also chooses how freely Claude works from there. It needs a page to read it on.
11. **Other agents.** Anything that can post `{session, name, event, …}` to `/agents` fits; each needs its own small hook.
12. **Other games.** The director takes a status; a second game needs its own link (or none: Auto off).
13. **Measure the stream details.** After 5–10 streams, compare titles in YouTube Studio and Twitch analytics and
   prune the losers (see the research note's gaps).
