# DeskDeck

Your phone as a desk panel, stream deck and Tiga remote for your Windows PC.

- **Desk page:** clock, CPU, RTX GPU, RAM, disk, network, battery, now playing, volume and mic, shortcut buttons,
  and **Power**: lock, sleep, restart and shut down. Restart and shut down need a press-and-hold, then count down
  10 seconds on the phone with a big *Cancel* button.
- **Stream page**, built to be read at arm's length mid-game:
  - **Chat** from Twitch and YouTube in one feed (read-only, no logins). Messages that say your name light up;
    first-time chatters, mods, subs / members, Bits and Super Chats are marked.
  - **Go live / End** (press and hold), live timer, and **stream health**: bitrate and dropped frames, and in
    plain words what's wrong when the stream struggles (network, encoder, GPU, reconnecting).
  - A **mic key** you can't miss, and **Starting / Live / BRB / Ending** keys that switch the scene *and* mute
    or unmute the mic in one tap.
  - **Mixer**: faders with mute for mic, desktop audio and music. **Clip it** saves a replay. If OBS is closed,
    *Open OBS*.
- **Tiga page:** talk to Tiga (the assistant running in WSL) from the phone. Type, or use the keyboard's microphone; tap
  *Confirm* / *Cancel* when Tiga wants your OK; see due reminders; pause and resume Tiga; one-tap requests
  (briefing, who's waiting, inbox, focus, reminders, look at my screen).
- No app store, no account, no cloud. The PC serves the panel; the phone opens it in its browser.

Design: [ADR-0001](docs/adr/0001-stack-and-delivery.md) · [System design](docs/system-design.md) ·
Config reference: [docs/CONFIG.md](docs/CONFIG.md)

## Start it

On Windows you need **Node.js 24+** (already installed on this laptop).

| From | Do this |
|------|---------|
| WSL terminal (VS Code) | `npm run win`: builds the panel and starts the agent with Windows' Node |
| Windows Explorer | Double-click `DeskDeck.cmd` in this folder |
| Anywhere, pretend data | `npm run demo`, then open the printed address. No Windows, OBS or Tiga needed |

The agent prints the phone address and a QR code. It also serves a pairing page at
<http://127.0.0.1:8765/pair> (only on the PC itself).

## Connect the Samsung phone

1. Phone and PC on the **same Wi-Fi**.
2. Open <http://127.0.0.1:8765/pair> on the PC and scan the highlighted QR code with the phone's camera.
3. If Windows asks, allow **Node.js** on **private networks**. If the phone can't connect, make sure your Wi-Fi
   is set to *Private* in Windows (Settings → Network & internet → Wi-Fi → your network).
4. In Chrome or Samsung Internet, use the menu → **Add to Home screen**. Tap the panel once to go full screen.
5. Keep the screen on while it sits on the desk: **Settings → Developer options → Stay awake** (screen stays on
   while charging). To unlock Developer options: Settings → About phone → Software information → tap
   *Build number* seven times.

Swipe left and right, or tap the page names at the bottom, to switch pages.

You pair once. When DeskDeck is updated the phone reloads itself and stays paired; only *Unpair all phones* on the
pair page makes it ask again.

## Set up OBS for streaming (one time)

The Stream page stays grey until OBS is installed and its WebSocket server is on. The Stream tile says which
step is missing.

1. Install OBS Studio: `winget install OBSProject.OBSStudio` (or from obsproject.com). Open it once and let the
   auto-configuration wizard pick settings for streaming.
2. In OBS: **Tools → WebSocket Server Settings** → tick *Enable WebSocket server* → *OK*. That's all: DeskDeck
   reads the password from OBS's own settings on this PC. (To set it by hand, put it in `config/secrets.json`
   as `"obsPassword"`.)
3. **Stream to Twitch and YouTube at once with Restream** (free for two platforms): sign up at restream.io and
   add your Twitch and YouTube channels there. In OBS: **Settings → Stream → Service: Restream.io** → *Connect
   Account* (or paste the stream key from Restream's dashboard). OBS then sends one stream to Restream, which
   forwards it to both, so *Go live* on the phone is one key. To stream to one site only, pick Twitch or
   YouTube as the service instead. Until this is done, *Go live* on the phone says "OBS has nowhere to stream to
   yet" instead of starting.
4. Scenes: the Stream page's keys use **Starting Soon**, **Live**, **BRB** and **Ending**. Put your game capture
   and webcam in *Live*, and a picture or text in the others. Different names? Change them in
   `config/deck.jsonc` (`obs-moments`).
5. Chat: put your channels in `config/deck.jsonc`:
   `"chat": { "twitch": "yourname", "youtube": "@yourname" }`. Twitch chat shows as soon as the panel is open;
   YouTube chat appears when your stream is live (DeskDeck checks every 30 seconds).
6. Optional, for a *Music* fader: add your music app as an audio source named **Music** in OBS
   (Sources → + → Application Audio Capture). For *Clip it*: **Settings → Output → Replay Buffer** → enable,
   then start the replay buffer in OBS.

When OBS is closed, the Stream page shows *Open OBS*. The mic key and faders look for OBS's default inputs,
`Mic/Aux` and `Desktop Audio`; rename them in `config/deck.jsonc` if yours differ.

YouTube has no key-free chat API, so DeskDeck reads chat the way youtube.com's own pop-out chat does. If
YouTube changes its pages, YouTube chat may stop until `agent/chat/youtube.ts` is updated; Twitch chat uses
Twitch's documented anonymous chat login.

## Connect Tiga (one time)

Tiga runs in WSL; DeskDeck runs on Windows and reaches it at `http://127.0.0.1:8000`.

1. In `~/projects/TIGA/tiga/.env`, `TIGA_PHONE=on` (already set). DeskDeck uses Tiga's phone-remote API.
2. Start Tiga: `cd ~/projects/TIGA && ./start_dev.sh`.
3. That's it: DeskDeck asks Tiga for its pairing code by itself, and again if you press *New pairing code* in
   Tiga's Settings. The Tiga page shows *Ready*; until then it says what is missing.

Everything Tiga does from the phone goes through Tiga's own rules: actions that send mail or act outside the PC
wait for your *Confirm* tap, "Tiga stop" pauses it, and Tiga keeps the conversation in its own history.

## Power buttons

*Lock*, *Sleep* and *Screen off* happen at once. *Restart*, *Shut down*, *Sign out* and *Hibernate* need a
press-and-hold, then wait `power.graceSeconds` (10 by default) with *Cancel* on the phone. Apps with unsaved work
still get to ask before Windows closes them (DeskDeck never forces). On laptops without classic sleep, *Sleep*
turns the screen off, as the power button does.

## Change it

Almost everything lives in **`config/deck.jsonc`**: pages, tile positions, buttons and what they do. Save the
file and the phone updates within a second; a mistake is reported in the agent's window and the old layout
stays. See [docs/CONFIG.md](docs/CONFIG.md) for every option, or just ask Claude to change it.

Widget code is in `panel/src/widgets/`; after changing panel code run `npm run build` and reload the phone.

## Develop

```sh
npm install          # once
npm run demo         # pretend PC + OBS on http://<this machine>:8765
npm run dev:panel    # rebuild the panel on every save (run next to demo)
npm run check        # typecheck + tests + build
```

```
agent/            PC side (Node 24 runs the .ts files directly)
  main.ts         wiring, start-up, pairing banner
  hub.ts          WebSocket sessions, auth, state broadcast, actions
  server.ts       panel files, /pair, /health
  actions.ts      action name → what happens on the PC
  power.ts        lock / sleep now; shut down / restart after a cancellable countdown
  config.ts       deck.jsonc loading and validation, secrets.json
  providers/      system, gpu (nvidia-smi), host (helper), obs, tiga, demo
  platform/       Windows (PowerShell helper with C#), Linux, key names
  obs/            OBS WebSocket v5 client; finding OBS and its password on this PC
  tiga/           Tiga phone-API client and pairing; pretend Tiga for demo mode
panel/            phone side (vanilla TypeScript, bundled by esbuild)
  static/         index.html, styles.css, manifest
  src/widgets/    one file per group of tiles
shared/           protocol and config types used by both sides
config/           deck.jsonc (yours to edit), secrets.json (private, not in git)
test/             node --test suites
```

## Security in one paragraph

The phone can only *name* actions that `deck.jsonc` defines, plus a few built-ins with checked arguments; it can
never send a command to run. A paired phone can lock or shut down the PC and talk to Tiga, so pair only your own
phone. Pairing uses a 256-bit code delivered in the QR link's `#fragment`, checked in
constant time, with wrong guesses rate-limited per IP. `/pair` and `/health` only answer on `127.0.0.1`. Wi-Fi
traffic is plain HTTP inside your home network; don't use it on public Wi-Fi. *Unpair all phones* on the pair
page makes a new code.
