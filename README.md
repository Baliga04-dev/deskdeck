# DeskDeck

Your phone as a desk panel and stream deck for your Windows PC.

It opens on a **home screen**: a clock as tall as the phone, one place that shows what matters now, and four doors down
the side. Tap a door to go in; *Home* (or Android's back gesture) comes back. What matters now is the song that's
playing, until there is something better: your **CS2 match**, **What you missed** in chat, your **focus timer**, or a
coding agent that needs you. Left alone for five minutes, the phone shows only a dim clock.

- **Stream**, built for a Counter-Strike 2 stream on Twitch and YouTube at once:
  - **On air**: a small live picture of what viewers see, *Go live* (press and hold) with stream health in plain
    words, and keys for every shot. **Auto** puts your camera up big while you're in the CS2 menu and switches
    to the game, with you in a corner, when a match starts. Tap any shot to take over.
  - **BRB** turns your mic and camera off and shows a slideshow: the match score, tonight's title, where to
    find you, and your own pictures. *I'm back* undoes it all.
  - **Chat** from Twitch and YouTube in one feed (read-only, no logins), next to BRB, the mic and *Clip it*.
  - **Camera**: where you sit over the game (four spots clear of CS2's radar, kill feed, health and ammo),
    how big, on or off, and whether a 4:3 game keeps its shape or stretches.
  - **Sound**: OBS faders. **Titles**: ready-written stream titles, description and hashtags for Premier,
    FACEIT and games with friends; copy each to the PC with one tap and paste into Restream.
  - **Stream recap**: when you end the stream, On air shows how long it was, your matches, clips and how busy chat got.
    One tap saves it as a picture.
  - **Set up my scenes** builds everything in OBS for you: Starting Soon, Live, Game, Camera, BRB and Ending.
- **PC**: CPU, RTX GPU, memory, network, disk and battery; **Sound**: a strip for the volume of every app that makes
  sound, CS2 next to Discord next to Spotify, and your mic; **Power**: lock, screen off,
  sleep, and (press and hold, then a 10-second countdown with *Cancel*) sign out, restart and shut down.
- **Agents**: your Claude Code sessions: who is working, who needs a yes, who is finished. **Between rounds**: a
  question that comes up while you're alive in a CS2 round waits, and shows once you're dead or the round is over.
  One phone of yours can answer it: *Allow*, *Deny* or your pick, without leaving the game.
  Below them, how much of Claude's 5-hour and weekly limits is gone, and whether it will last.
- **Apps**: CS2, Steam, YouTube, YouTube Studio, Twitch, Restream, Snip, Files, Task Manager.
- No app store, no account, no cloud. The PC serves the panel; the phone opens it in its browser.

Design: [ADR-0001](docs/adr/0001-stack-and-delivery.md), [system design](docs/system-design.md).
Config reference: [docs/CONFIG.md](docs/CONFIG.md). Why the stream titles say what they say:
[docs/research/cs2-streaming.md](docs/research/cs2-streaming.md).

## Start it

On Windows you need **Node.js 24+** (already installed on this laptop). Then, once:

| From | Do this |
|------|---------|
| WSL terminal (VS Code) | `npm run win` |
| Windows terminal | `npm install`, `npm run build`, then `node agent/install.ts` |

That copies DeskDeck to `%LOCALAPPDATA%\DeskDeck` on Windows and starts it without a window. Windows asks for
permission once; choose *Yes*. From then on:

- **When the PC turns on**, the phone shows *Your PC is on* until you sign in, then turns into the deck by itself.
- **When you sign in**, the deck starts within seconds. It doesn't need WSL or a terminal, and if it ever stops it
  restarts itself, within five minutes at worst.
- **While a phone has the deck open**, the PC doesn't fall asleep on its own, as long as it's plugged in. While it does
  sleep (lid closed, *Sleep* tapped) the deck can't answer; it's back when the PC wakes.

Run the same command again after changing anything here; phones reload by themselves and stay paired.

- **What it's doing:** `%LOCALAPPDATA%\DeskDeck\logs\deskdeck.log`.
- **Take it off this PC:** `npm run win:uninstall` (Windows asks for permission again).

To run it in a terminal instead: `npm run win:dev -- --port 8770` (from WSL) or double-click `DeskDeck.cmd`.
To look around with pretend data, without Windows or OBS: `npm run demo`.

### Keep the same address

The phone finds the PC by its address, and a router may hand out a different one every time the PC starts. Give the
PC one that never changes, next to the router's:

1. Pick a free address on your Wi-Fi: the same first three numbers as the address `npm run win` prints, and a last
   number the router doesn't give out itself. Routers often start at 100, so something like `192.168.0.50`.
2. Put it in `config/deck.jsonc`: `"server": { "addresses": ["192.168.0.50"] }`.
3. Run `npm run win`, and open `http://192.168.0.50:8765` on the phone from then on.

A paired phone that still opens an old address moves to the new one by itself when it can reach both.

## Connect the Samsung phone

1. Phone and PC on the **same Wi-Fi**.
2. Open <http://127.0.0.1:8765/pair> on the PC and scan the highlighted QR code with the phone's camera.
3. If Windows asks whether **Node.js** may use the network, allow it. If the phone can't connect, check that the
   answer covers the kind of network your Wi-Fi is set to (Settings → Network & internet → Wi-Fi → your network).
4. In Chrome or Samsung Internet, use the menu → **Add to Home screen**. Tap the panel once to go full screen.
5. Keep the screen on while it sits on the desk: **Settings → Developer options → Stay awake** (screen stays on
   while charging). To unlock Developer options: Settings → About phone → Software information → tap
   *Build number* seven times.

The phone opens on Home. Tap a door to go in; inside, swipe or tap the names down the side to move between that
section's pages, and tap *Home* (or use the back gesture) to come back. Held upright, the same keys are along the bottom.

You pair once. When DeskDeck is updated the phone reloads itself and stays paired; only *Unpair all phones* on the
pair page makes it ask again.

## Set up OBS for streaming (one time)

The Stream pages stay grey until OBS is installed and its WebSocket server is on; they say which step is
missing.

1. Install OBS Studio: `winget install OBSProject.OBSStudio` (or from obsproject.com).
2. In OBS: **Tools → WebSocket Server Settings** → tick *Enable WebSocket server* → *OK*. DeskDeck reads the
   password from OBS's own settings on this PC. (To set it by hand, put it in `config/secrets.json` as
   `"obsPassword"`.)
3. **Stream to Twitch and YouTube at once with Restream** (free for two platforms): sign up at restream.io and
   add both channels there. In OBS: **Settings → Stream → Service: Restream.io** → *Connect Account* (or paste
   the stream key). Until this is done, *Go live* says "OBS has nowhere to stream to yet" instead of starting.
4. On the phone: **Stream → Set up my scenes**. DeskDeck builds the six scenes with your camera, CS2's window
   and its own Starting, BRB and Ending screens, switches OBS to 60 fps, turns on the replay buffer for
   *Clip it* (from the next time OBS opens) and links CS2 (from the next time CS2 starts). It's safe to press
   again; a scene with your own sources in it is left alone.
5. Chat: your channels go in `config/deck.jsonc`: `"chat": { "twitch": "yourname", "youtube": "@yourname" }`.
   Twitch chat shows as soon as the panel is open; YouTube chat appears once you're live.

The mic key and faders look for OBS's default inputs, `Mic/Aux` and `Desktop Audio`; if yours are named
differently, change `show.mic` (and the mixer's inputs) in `config/deck.jsonc`.

YouTube has no key-free chat API, so DeskDeck reads chat the way youtube.com's own pop-out chat does. If
YouTube changes its pages, YouTube chat may stop until `agent/chat/youtube.ts` is updated; Twitch chat uses
Twitch's documented anonymous chat login.

## Streaming CS2

**Before you go live:** Stream → Titles. Pick *Premier*, *FACEIT* or *With friends* and a title. In Restream,
open *Update titles*, then on the phone tap **Title**, paste on the PC (Ctrl+V); **Description**, paste;
*Update all*. For Twitch's tags, tap **Twitch tags** to copy the list and add them in the Twitch dashboard
(Stream Manager → Edit stream info → Tags); Twitch keeps them for later streams. Put your rank in
`config/stream.jsonc` (`"rank": "15K"`) and every title picks it up; edit anything else there too.

**Going live:** OBS rests on *Starting Soon* (mic muted, camera off, a countdown on screen). Hold *Go live*, and
when you're ready tap **Auto**: the mic comes on, and from then on DeskDeck follows CS2: camera big in the
menu, the game with you in a corner during a match.

**Taking over:** *Game + cam*, *Game only* and *Camera* switch at once and turn Auto off; tap Auto again to
hand back. **BRB** mutes the mic before the screen changes, lets the camera go dark, and runs the slideshow;
**I'm back** returns and unmutes (unless you had muted yourself). **Ending** says GG with your links.

**Your BRB pictures:** Stream → Camera → *Add BRB pictures* opens `media/brb` on the PC; drop in any
`.jpg`/`.png`. They show between the score and title slides.

How Auto knows: CS2's own Game State Integration (Valve's supported feed; nothing touches the game). It needs a
small file in CS2's cfg folder, which *Set up my scenes* writes; restart CS2 once after that.

## Coding agents, between rounds

Claude Code can work while you play, until it needs a yes and sits there. DeskDeck tells you, but not in the middle of
a clutch.

Once, after `npm run win`: run `npm run agents`. From WSL that links Claude Code in WSL, and the one on Windows if you use
it there too. Sessions you start from then on show up behind the *Agents* door.

- **It needs you:** when a question has been on screen for about six seconds and you haven't answered, the door turns
  amber, Home shows what it asks, and every other page gets an amber key. *Got it* on the Agents page stops that without
  answering.
- **You're in a round:** alive in a live round, nothing turns amber. The door says "1 on hold". The question comes up when you
  die, when the round ends, in freeze time and in the menu. In deathmatch, which has no rounds, it waits for the end of
  the match. When DeskDeck isn't sure, it tells you.
- **You answer on the PC**, in Claude Code itself, or from the phone once you have [set that up](#answer-from-the-phone).
- **After a yes to a long command** the deck stays amber until that command is finished, because Claude Code doesn't
  say sooner that you answered.

It needs the CS2 link from *Set up my scenes*; without it every question shows at once. To always show them at once, set
`"agents": { "betweenRounds": false }` in `config/deck.jsonc`. To unlink Claude Code: `npm run agents -- --remove`. Do that
before you delete DeskDeck's folder.

What it changes: it adds hooks (Claude Code's own supported way to report events) to `~/.claude/settings.json`, next to
any you have, and keeps the old file as `settings.json.before-deskdeck`. They only report, until you let a phone answer.
What you type to Claude never reaches DeskDeck; the session's folder or title and one line about what it asks do, and they
stay on your PC and your paired phone.

After an update of DeskDeck, run `npm run agents` once more; it only adds what is new.

### Answer from the phone

One phone can say yes or no to what Claude Code asks, over your Wi-Fi, encrypted. Setting it up takes a few minutes, once:

1. On the PC, open <http://127.0.0.1:8765/pair> and press *Set it up*.
2. Scan the first code with the phone. It gives you DeskDeck's certificate and the steps to put it on the phone, in
   Settings. That is how the phone knows your PC for sure. It asks for your PIN or fingerprint.
3. Back on the PC, press *Let a phone answer* and scan the second code. Add that page to the phone's home screen and use it
   from now on; it does everything the other one does.
4. Run `npm run agents` once more if you linked Claude Code before this was there.

From then on the Agents page shows the whole command, or everything that changes in a file, with two keys: hold *Allow*, or tap
*Deny*. *Allow* wakes up once the end of the text has been on the screen. For a question with options, pick and send. Claude
Code asks on the PC at the same time, and the first answer counts.

- **Always on the PC:** plans, forms from other tools, and anything too long to read on a phone. There is no "always allow" on
  the phone: every yes is for one thing.
- **Claude Code's auto mode** decides most things by itself, so there is little to answer. It asks in its *manual* and
  *accept edits* modes.
- **Another address:** if the router gives the PC another one, press *Let a phone answer* and scan again. The certificate stays
  good. With a [fixed address](#keep-the-same-address) you never have to.
- **Lost the phone, or changed your mind:** *Take that away* on the pair page. To take the certificate off the phone: the same
  place in its Settings, *View security certificates*, *User*.

### How much of Claude is left

`npm run agents` also gives the Agents page two rulers: the 5-hour limit and the weekly one. The bar is what you've used, the
upright line is where an even pace would be by now. Next to it: *On pace*, or when it runs out if you go on like this.

- It works with Claude Pro, Max and Ultra; the other plans don't have these limits.
- Claude Code only says so when it answers you on this PC, so the numbers can be a while old. Then the page says how old.
- It goes through Claude Code's status line. If you have your own, it keeps working and looks the same. If you had none, you
  still see none, but Claude Code hides a few of its footer hints. A project with a status line of its own doesn't report.
- Only the two percentages and their reset times reach DeskDeck.

## What you missed

Chat waits for you the same way. While you are alive in a round, Home stays on the song. Once you die, the round ends or
you're in freeze time, it lists what was said to you in the meantime: messages with your name in them, paid messages, first-timers, subs
and raids. With more than fits, money and your name come first, and it says how many more are in Chat. On other pages the
*Home* key shows how many there are.

The list clears when the next round goes live, when you tap *Got it*, or five minutes after the last round. It needs the CS2 link
from *Set up my scenes*, and your channels under `"chat"` in `config/deck.jsonc`.

## During a match

While a CS2 match is on, Home shows the map, the score and your kills, deaths and assists. The strip under the score has one
mark per round, up for won and down for lost. The song stays below it, with pause and next. In deathmatch and arms race,
which have no score, your own numbers are the big ones.

It needs the CS2 link. If you had it before this version, DeskDeck brings its file in CS2's folder up to date by itself;
restart CS2 once after that. The strip is left out when DeskDeck can't be sure of it, for example if it starts in overtime.

## Focus timer

Tap the timer beside the date and pick 15, 25 or 50 minutes. A white line round the edge of the phone runs down with the
time, on every page. Until it ends, agents and chat wait, as they do in a round.

- *Pause* lets agents' questions through; chat waits until the end. A pause that lasts two hours ends the timer.
- *+5 min* also works just after the end, and goes on where you were. Four hours is the most.
- When it's over, *Read them* shows what chat said to you, if it said something.
- While you're live the edge is red, so the time is only on Home.
- The timer runs on the PC: every phone shows the same one, and restarting DeskDeck ends it.

## The volume of every app

**PC → Sound** has a strip for the whole PC, one for each app with sound, and one for the mic. Drag anywhere
on a strip to change it and tap it to mute. These are the same levels as in Windows' volume mixer, so they stay when you
restart an app. Apps that play to other speakers or headphones than Windows' default aren't there.

OBS's own faders are still under **Stream → Sound**. What viewers hear is set there.

## After the stream

End a stream and On air turns into its recap: how long you were live, your matches with their scores, your breaks and clips,
and how busy chat was. *Save as picture* puts a PNG in `Pictures\DeskDeck` on the PC, *Copy the text* copies the same in words,
and *Open clips* opens OBS's folder. *Close* brings the preview back; *Last stream* on it opens the recap again.

Streams under two minutes don't count, and going live again within five minutes goes on with the same one. A match you were
already in when you went live counts as a whole.

## At rest

After five minutes without a touch the phone shows only the time, the date and the song, dim on black. The first touch only
wakes it. It wakes by itself when you go live, a match starts, a focus timer runs, chat or an agent has something for you or
the PC is about to shut down, and it stays awake as long as that lasts. Change the minutes, or turn it off, with
`"panel": { "restAfterMinutes": 5 }` in `config/deck.jsonc`.

## Power buttons

*Lock*, *Sleep* and *Screen off* happen at once. *Restart*, *Shut down*, *Sign out* and *Hibernate* need a
press-and-hold, then wait `power.graceSeconds` (10 by default) with *Cancel* on the phone. Apps with unsaved work
still get to ask before Windows closes them (DeskDeck never forces). On laptops without classic sleep, *Sleep*
turns the screen off, as the power button does.

## Change it

Almost everything lives in **`config/deck.jsonc`**: pages, tile positions, buttons and what they do. Save the
file, run `npm run win`, and the phone updates by itself. See [docs/CONFIG.md](docs/CONFIG.md) for every option, or
just ask Claude to change it.

To try things out live, edit `%LOCALAPPDATA%\DeskDeck\config\deck.jsonc` instead: the phone follows within a second of
each save, and a mistake goes to the log while the old layout stays. Bring what you like back here, because the next
`npm run win` puts this folder's version there (the other one is kept next to it as `deck.jsonc.previous`).

## Develop

```sh
npm install          # once
npm run demo         # pretend PC + OBS on http://<this machine>:8765
npm run win:dev -- --port 8770   # the real PC, from this folder, next to the installed copy
npm run dev:panel    # rebuild the panel on every save (run next to demo)
npm run check        # typecheck + tests + build
```

```
agent/            PC side (Node 24 runs the .ts files directly)
  main.ts         wiring, start-up, pairing banner
  service.ts      keeps the agent running in the background, and its log
  install.ts      the copy on Windows, and starting at sign-in
  hub.ts          WebSocket sessions, auth, state broadcast, actions
  server.ts       panel files, /pair, /health, /cs2, /agents, /usage, /overlay/*, and /pictures from a paired phone
  door.ts         the same over https, with certificates of its own (certificate.ts)
  approver.ts     which phone may answer Claude Code
  actions.ts      action name → what happens on the PC
  power.ts        lock / sleep now; shut down / restart after a cancellable countdown
  config.ts       deck.jsonc loading and validation, secrets.json
  providers/      system, gpu (nvidia-smi), host (helper), obs, show, agents, missed, focus, usage, mixer, recap, demo
  claude/         the hook and the status line Claude Code runs, what puts them in Claude Code's settings, and its questions
  show/           scenes, Auto, CS2 link, camera layout, stream screens feed, stream details
  platform/       Windows (PowerShell helper with C#), Linux, key names
  obs/            OBS WebSocket v5 client, an in-memory OBS for demo and tests; finding OBS on this PC
panel/            phone side (vanilla TypeScript, bundled by esbuild)
  static/         index.html, styles.css, overlay.html (the stream screens), Saira font
  src/            main.ts (home, doors, sections), rail.ts, edge.ts, rest.ts, overlay.ts, nav.ts
  src/slot/       what can take the big place on Home: match, focus, missed, song
  src/widgets/    one file per group of tiles
shared/           protocol and config types used by both sides
config/           deck.jsonc and stream.jsonc (yours to edit), secrets.json, tls.json and local.json (private, not in git)
media/brb/        your BRB pictures (not in git)
test/             node --test suites
```

## Security in one paragraph

The phone can only *name* actions that `deck.jsonc` defines, plus a few built-ins with checked arguments; it can
never send a command to run. A paired phone can lock or shut down the PC, so pair only your own
phone. Pairing uses a 256-bit code delivered in the QR link's `#fragment`, checked in
constant time, with wrong guesses rate-limited per IP. `/pair`, `/health`, CS2's `/cs2`, Claude Code's `/agents` and `/usage`
and the stream screens' feed only answer on `127.0.0.1`. The one file a paired phone can write is the recap's picture. Wi-Fi
traffic is plain HTTP inside your home network; don't use it on public Wi-Fi. *Unpair all phones* on the pair
page makes a new code.

Answering Claude Code can let a command run, so it asks for more: https with a certificate only your PC can have, and a second
secret that one phone holds. No other paired phone can answer, or see more than one line of a question. DeskDeck's certificate
only works for addresses on home networks, so nobody could use it to pose as a website. What it can't do is protect the PC
from itself: a program you run there under your own name can open the pair page too.
