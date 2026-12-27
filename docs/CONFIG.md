# `config/deck.jsonc` reference

JSON with `// comments` and trailing commas allowed. Saving the file updates every connected phone. If
something is wrong, the agent prints the exact path (for example `pages[1].widgets[3].action: no action
named "discrod"`) and keeps the previous layout.

## Top-level settings

| Key | Default | Meaning |
|-----|---------|---------|
| `server.host` | `"0.0.0.0"` | `"127.0.0.1"` = USB only (with `adb reverse`), no Wi-Fi. Over `adb reverse` a phone counts as the PC itself, so every app on it can open `/pair` |
| `server.port` | `8765` | Restart to apply. The next one up (`8766`) is for https, once you have set up answering Claude Code from the phone |
| `server.addresses` | `[]` | Wi-Fi addresses this PC keeps for good, next to the one the router gives it, like `["192.168.0.50"]`. Up to 4, home-network addresses only. The first is the one phones use. `npm run win` applies it |
| `obs.enabled` | `true` | Restart to apply |
| `obs.url` | `"ws://127.0.0.1:4455"` | OBS WebSocket address. The password is read from OBS's settings on this PC, or from `config/secrets.json` |
| `chat.twitch` | `""` | Twitch channel to read chat from (read-only, no login). `""` = off |
| `chat.youtube` | `""` | YouTube handle (`"@yourname"`) or channel id (`"UC…"`). Chat shows while you're live. `""` = off |
| `chat.highlight` | `[]` | Up to 10 extra words that light a chat message up (your channel names always do) |
| `show.enabled` | `true` | The stream's scenes, Auto, the camera and the stream screens. Needs OBS. Restart to apply |
| `show.name` | `""` | Your name on the stream screens. `""` = your Twitch channel name |
| `show.mic` | `"Mic/Aux"` | The OBS audio source that is your mic: muted on Starting, BRB and Ending |
| `show.startMinutes` | `5` | Countdown on the Starting screen, 1–60 |
| `show.camera` | `""` | Camera to use, as OBS lists it (part of the name is enough). `""` = the first real camera |
| `power.graceSeconds` | `10` | Countdown, with Cancel, before shut down / restart / sign out / hibernate. `0` = at once |
| `power.keepAwake` | `true` | While a phone has the deck open, a plugged-in PC doesn't go to sleep on its own. Its screen still turns off |
| `agents.betweenRounds` | `true` | A coding agent's question waits while you are alive in a CS2 round, and shows when you are out of it. `false` = don't wait for rounds. A focus timer always holds questions back |
| `gpu.enabled` | `true` | Reads the NVIDIA GPU with `nvidia-smi` while a phone is connected. Restart to apply |
| `system.disks` | `["C:\\"]` | Drives the disk tile can show |
| `panel.pixelShift` | `true` | Moves the panel by 1–2 px every 3 minutes to protect AMOLED screens |
| `panel.dimAfterMinutes` | `0` | Dim after this many minutes without a touch. The first touch only wakes it |
| `panel.restAfterMinutes` | `0` | Only a dim clock on black after this many minutes without a touch, until something needs you. The first touch only wakes it. The deck that comes with DeskDeck says 5 |
| `panel.clock24h` | `false` | 24-hour clock |

## Actions

`"actions"` maps a name (letters, digits, `-`, `_`) to what the PC does.

| `type` | Fields | Example |
|--------|--------|---------|
| `url` | `url` (any scheme) | `{ "type": "url", "url": "https://dashboard.twitch.tv" }` |
| `launch` | `path`, optional `args` | `{ "type": "launch", "path": "C:\\Program Files\\Discord\\Discord.exe" }` (`.lnk` shortcuts work too) |
| `keys` | `combo` | `{ "type": "keys", "combo": "ctrl+shift+m" }` |
| `media` | `command`: `playpause` `next` `previous` `stop` | |
| `volume` | `command`: `up` `down` `toggleMute` `set`; `step` (1–50) or `level` (0–100) | `{ "type": "volume", "command": "set", "level": 30 }` |
| `mic` | `command`: `toggle` `mute` `unmute` `set` with `level` (0–100) (Windows mic, not OBS) | |
| `mixer` | `command`: `set` (`app`, `level` 0–100) `toggleMute` (`app`): one program's own volume. `app` is its file name in small letters, without `.exe` | `{ "type": "mixer", "command": "toggleMute", "app": "discord" }` |
| `focus` | `command`: `start` `add` (both with `minutes`, 1–240) `pause` `resume` `end` `close` | `{ "type": "focus", "command": "start", "minutes": 45 }` |
| `obs` | `command` (below); `scene` for `setScene` and `moment`; `input` for `toggleMute`, `setVolume` and `moment`; `value` (0–100) for `setVolume`; `mute` for `moment` | `{ "type": "obs", "command": "moment", "scene": "BRB", "input": "Mic/Aux", "mute": true }` |
| `power` | `command`: `lock` `sleep` `screenOff` `shutdown` `restart` `hibernate` `signout` `cancel` | `{ "type": "power", "command": "screenOff" }` |
| `show` | `command` (below) and its fields | `{ "type": "show", "command": "camera", "spot": "rightLow", "size": "s" }` |
| `kit` | `command`: `pick` (`set`), `title` (`index`), `copy` (`part`: `title` `description` `twitchTags` `youtubeTags`) | `{ "type": "kit", "command": "copy", "part": "title" }` |
| `sequence` | `steps` (action names), optional `delayMs` | `{ "type": "sequence", "steps": ["brb-scene", "mute-mic"], "delayMs": 200 }` |

OBS commands: `toggleStream` `startStream` `stopStream` `toggleRecord` `toggleRecordPause` `toggleReplayBuffer`
`saveReplay` `setScene` `toggleMute` `setVolume` (fader 0–100 = -60 dB … 0 dB, 0 = silent) `moment` (switch to
`scene` and, with `input`, mute or unmute it in the same action: muting happens before the switch, unmuting
after it) `launch` (opens OBS from its own folder; Windows only).

Show commands: `view` (`view`, below) `auto` (Auto on, and
show what it wants) `back` (leave BRB: to what Auto wants, or where you were) `camera` (`on`, `spot`: `left`
`leftLow` `right` `rightLow`, `size`: `s` `m` `l`; at least one) `fit` (`fit`: `fit` keeps a 4:3 game's shape,
`stretch` fills the screen) `setup` (build the scenes; safe to repeat) `pictures` (open the BRB pictures
folder on the PC). Views: `starting`, `game` (game with the camera), `clean` (game only), `camera`, `brb`,
`ending`. Picking `game`, `clean` or `camera` turns Auto off; `starting`, `brb` and `ending` leave it as it
was, mute the mic first and unmute it when you leave.

Key names for `combo`: `ctrl` `shift` `alt` `win`, `a`–`z`, `0`–`9`, `f1`–`f24`, `esc` `enter` `tab` `space`
`backspace` `delete` `insert` `home` `end` `pageup` `pagedown` `left` `up` `right` `down` `printscreen`
`pause` `capslock` `numlock` `num0`–`num9` `volumeup` `volumedown` `volumemute` `mediaplaypause` `medianext`
`mediaprev`, and `plus` for the + key. Windows blocks synthetic key presses into apps running as administrator,
and some games with anti-cheat ignore them; prefer OBS actions for streaming.

### Built-ins (no entry needed)

Buttons can use these names directly: `media.playpause` `media.next` `media.previous` `media.stop`
`volume.up` `volume.down` `volume.toggleMute` `volume.set` (args `{ "level": 0–100 }`) `mic.toggle` `mic.mute`
`mic.unmute` `mic.set` (args `{ "level": 0–100 }`) `mixer.set` (args `{ "app": "cs2", "level": 0–100 }`) `mixer.toggleMute`
(args `{ "app": "cs2" }`; `app` is the program's file name in small letters, without `.exe`) `obs.toggleStream` `obs.startStream` `obs.stopStream` `obs.toggleRecord` `obs.toggleRecordPause`
`obs.toggleReplayBuffer` `obs.saveReplay` `obs.launch` `obs.setScene` (args `{ "scene": "…" }`) `obs.toggleMute`
(args `{ "input": "…" }`) `obs.setVolume` (args `{ "input": "…", "value": 0–100 }`) `obs.moment` (args
`{ "scene": "…" }`, optionally with `"input": "…", "mute": true/false`) `power.lock` `power.sleep` `power.screenOff` `power.shutdown` `power.restart`
`power.hibernate` `power.signout` `power.cancel`
`show.view` (args `{ "view": "brb" }`) `show.auto` `show.back` `show.camera` (args
`{ "on": false }` or `{ "spot": "right", "size": "l" }`) `show.fit` (args `{ "fit": "stretch" }`) `show.setup`
`show.pictures` `kit.pick` (args `{ "set": "faceit" }`) `kit.title` (args `{ "index": 0 }`) `kit.copy` (args
`{ "part": "description" }`) `agents.seen` (args `{ "session": "…" }`; the *Got it* button) `missed.seen` (clears What
you missed) `focus.start` and `focus.add` (args `{ "minutes": 25 }`) `focus.pause` `focus.resume` `focus.end` `focus.close`
`recap.open` `recap.close` `recap.copy` `recap.clips` (the keys on the stream's recap).

## Pages and widgets

```jsonc
{ "id": "stream", "title": "Stream", "icon": "broadcast", "columns": 6, "rows": 3, "widgets": [ … ] }
```

`icon` (optional) shows on the page's tab or its key on the rail; `accent` (optional, a CSS colour) tints the light behind the page; `group` (optional) puts pages behind the same door, as tabs. Up to 12 columns × 8 rows.

**Home and doors.** When the first page has doors it becomes the home screen: the phone opens on it, and each door opens
its page together with the other pages of that page's `group` (Android's back gesture goes home again). A page without a
group opens on its own. There are two places for doors:

- `rail`, on the first page only: 1 to 6 keys down the left edge, or along the bottom when the phone is upright. Behind a
  door the rail holds *Home* and the names of that section's pages, or the other doors when it has only one page, so pages
  get the full height of the phone.

  ```jsonc
  "rail": [{ "page": "stream", "label": "Stream", "icon": "broadcast", "fact": "stream" }]
  ```

  Each takes the `page`, `label`, `icon` and `fact` of a `door`. There is room for a fact only when it matters: how long
  you've been live, a hot GPU, an agent on hold. The key turns red while viewers see you and amber when something needs you.
- `door` widgets, big tiles on the grid with their fact under the name. Without a `rail`, *Home* and the section's tabs are
  along the bottom.

Without doors, every page sits in one row you swipe through.

Each widget has `type`, `x` and `y` (1-based column and row), optional `w` and
`h` (span, default 1), optional `title`, and `color` on buttons and doors, which tints the icon (leave it out for white; red and amber
already mean "live" and "needs you"). Widgets must not overlap or stick out of the grid; only
`stream-recap` may lie over others. In portrait, a wide page is turned sideways automatically.

| `type` | Extra fields | Shows |
|--------|--------------|-------|
| `clock` | `seconds` | Time and date, big and thin. In a tile taller than wide the hour stands on the minutes, without seconds or AM/PM |
| `now` | | The song with its progress, until there is something better: a focus timer, *What you missed* once you're out of a CS2 round, or the match while one is on. An agent that needs you shows above it. For the home screen, about twice as wide as the clock. With it, the clock gets the key that starts a focus timer |
| `door` | `page`, `label`, `icon`, `fact`: `stream` `pc` `agents`, `note` | A big tile on the home screen that opens `page`. `fact` adds one live line ("Live, 00:12:30", "CPU 23%, GPU 61%", "deskdeck needs you"); `note` is fixed text instead |
| `cpu` | | CPU % with a one-minute graph |
| `ram` | | Memory used |
| `gpu` | | GPU %, temperature, VRAM |
| `disk` | `drive` (e.g. `"D:"`) | Disk used and free |
| `network` | | Download and upload speed |
| `battery` | | Laptop battery and charging |
| `media` | | Now playing with the album cover, previous / play-pause / next and a volume fader. On the home screen the cover tints the glow behind it |
| `volume` | | PC volume fader and the PC mic key |
| `app-mixer` | | A strip each for the PC's volume, every app with sound and the PC mic: drag to change, tap to mute. Best on a page of its own |
| `button` | `action`, `label`, `icon` (emoji or text), `args`, `hold`, `activeWhen` | Runs an action |
| `stream-chat` | | Twitch + YouTube chat in one feed (channels in `chat`). Read-only. Best at 3×3 |
| `obs-live` | `mic` (OBS input, default `"Mic/Aux"`) | Hold to go live / end, live timer, stream health in words, mic key, record. Best at 3×1 |
| `show-preview` | | A small live picture of what viewers see (only while you look at it), or *Set up my scenes* until the scenes exist |
| `show-keys` | | The Auto key with why it chose what it shows, then Game + cam, Game only, Camera, Starting, BRB (becomes *I'm back*) and Ending |
| `show-quick` | | BRB and the OBS mic key, for next to the chat |
| `show-camera` | | Where the camera sits over the game (tap one of four spots), Small / Medium / Large, camera on or off, keep a 4:3 game's shape or stretch it, BRB pictures, set up again |
| `stream-kit` | `links`: up to 3 of `{ "label", "action" }` | Pick Premier / FACEIT / With friends and a title; copy the title, description, Twitch tags or YouTube tags to the PC's clipboard. Links open e.g. Restream |
| `agents` | | Your Claude Code sessions: what the one that needs you asks, and how the others are doing. On the phone that may answer: the whole question, with *Allow* and *Deny*. Needs `npm run agents` once. While it has something for you, other pages show an amber key that opens this one. Best on a page of its own |
| `usage` | | How much of Claude's 5-hour and weekly limits is gone, and whether it will last at this pace. Needs `npm run agents` once, and Claude Pro, Max or Ultra. As wide as the page, at least a third of its height |
| `stream-recap` | | Nothing, until a stream ends: then its length, matches, breaks, clips and chat, with keys to save it as a picture or copy it. Give it the same place as what it should cover. *Last stream* on `show-preview` brings it back |
| `obs-moments` | `mic`, `moments`: up to 6 of `{ "label", "scene", "mic": "mute" \| "unmute" \| "keep", "icon" }` | Big keys that switch the scene and set the mic in one tap. Default: Starting / Live / BRB / Ending |
| `obs-mixer` | `inputs`: up to 4 of `{ "input", "label" }` | Faders with mute. Default: Mic/Aux, Desktop Audio, Music |
| `obs-status` | | Live / recording state, timer, bitrate, dropped frames; hold to go live or end; record |
| `obs-scenes` | | One button per OBS scene; the current one is lit (red while live) |
| `obs-mute` | `input` (OBS input name), `label` | Mute toggle for an OBS audio input |
| `power` | `buttons` (1–6 of `lock` `sleep` `screenOff` `signout` `hibernate` `restart` `shutdown`) | Power buttons; default lock, sleep, restart, shut down. A countdown with Cancel replaces them while one is pending |
| `spacer` | | Empty space |

`icon` is one of the names below, or any emoji or letter:
`video` `game` `activity` `scissors` `folder` `monitor` `dashboard` `broadcast` `record` `replay` `openApp` `chat`
`sun` `people` `mail` `timer` `bell` `eye` `list` `send` `check` `close` `lock` `sleep` `screenOff` `power`
`restart` `signout` `hibernate` `play` `pause` `next` `previous` `mic` `micOff` `volume` `volumeOff` `plus` `minus`
`coffee` `flag` `music` `home` `apps` `camera` `auto` `gameCam` `crosshair` `title` `copy` `image` `sliders`
`back` `terminal` `window`.

`hold: true` makes a button need a press-and-hold (about 0.65 s), so it can't be tapped by accident.
`activeWhen` lights the button while a state value is true, for example `"obs.recording"`,
`"obs.replayBuffer"` or `"audio.micMuted"`.

## `config/stream.jsonc`: your stream details

Titles, description and tags, written ahead of time. On the phone: Stream → Titles. Saving the file updates the
phone within a second; a mistake shows on the Titles page and the last good details stay.

```jsonc
{
  "sets": [
    {
      "id": "premier",             // used by kit.pick
      "label": "Premier",          // the tab on the phone
      "rank": "15K",               // fills in {rank}; "" removes it, with its space
      "titles": ["🔴 CS2 LIVE | Premier {rank} | One more win, then I sleep"],
      "description": ["First line", "", "A blank entry is a blank line", "#cs2 #cs2live"],
      "twitchTags": ["Hindi", "English", "CS2"],
      "youtubeTags": ["cs2 live", "cs2"]
    }
  ]
}
```

Checked on load: titles up to 100 characters (YouTube's limit, stricter than Twitch's 140), description up to
5000, up to 10 Twitch tags of up to 25 letters and digits (no spaces), YouTube tags up to 500 characters in all.

To use them: start Restream's *Update titles* (or the Twitch dashboard), tap **Title** on the phone, paste with
Ctrl+V on the PC, then **Description**, paste; **Twitch tags** go in Twitch's tag box one by one or pasted.

## Other files

- `config/local.json`: written by DeskDeck. Auto on or off, the chosen stream details, and what to return to after
  BRB. Not in git; delete it to start fresh.
- `config/recap.json`: the last stream and the notes for the one that's on, so a restart doesn't lose them. Not in git.
- `config/usage.json`: what Claude Code last said about its limits. Two percentages and their reset times. Not in git.
- `Pictures\DeskDeck` on the PC: the pictures you save of a stream's recap.
- `media/brb/`: your own BRB pictures (`.jpg` `.png` `.webp` `.gif`, up to 40, in name order). Not in git. The
  phone's *Add BRB pictures* opens the folder.
- CS2's `csgo/cfg/gamestate_integration_deskdeck.cfg`: written by *Set up my scenes*. It tells CS2 to report
  the match to DeskDeck; delete it to stop. CS2 reads it when it starts. A newer DeskDeck updates the file if it is as
  DeskDeck wrote it; one you changed is left alone.
- Claude Code's `~/.claude/settings.json`: `npm run agents` adds hooks and a status line that report to DeskDeck, and keeps the
  file as it was next to it (`settings.json.before-deskdeck`). A status line you had keeps showing. `npm run agents -- --remove`
  takes them out and puts yours back.
- `config/tls.json`: DeskDeck's own certificates, made by *Set it up* on `/pair`. Not in git. Delete it and restart to start over;
  the phone needs the new certificate then.

## Recipes

**Mute Discord with a key you set in Discord** (Discord → Settings → Keybinds → Toggle mute → `ctrl+shift+m`):

```jsonc
"actions": { "discord-mute": { "type": "keys", "combo": "ctrl+shift+m" } },
// on a page:
{ "type": "button", "x": 4, "y": 3, "label": "Discord", "icon": "🎧", "action": "discord-mute" }
```

**A "Be right back" button** anywhere (mic and camera off, slideshow on; tap *I'm back* on the Stream page to
return):

```jsonc
{ "type": "button", "x": 3, "y": 3, "label": "BRB", "icon": "coffee", "action": "show.view", "args": { "view": "brb" } }
```

**A focus timer of another length**, on any page:

```jsonc
{ "type": "button", "x": 5, "y": 3, "label": "45 min", "icon": "timer", "action": "focus.start", "args": { "minutes": 45 } }
```

**The app volumes and Claude's limits on a deck of your own.** `npm run win` puts this folder's `deck.jsonc` in place. If you
keep your own, add what you want of the new parts yourself:

```jsonc
"panel": { "restAfterMinutes": 5 },
// a page of its own
{ "id": "mixer", "title": "Sound", "icon": "volume", "group": "pc", "columns": 1, "rows": 1, "widgets": [{ "type": "app-mixer", "x": 1, "y": 1 }] }
// on the Agents page, with "rows": 5
{ "type": "agents", "x": 1, "y": 1, "h": 3 }, { "type": "usage", "x": 1, "y": 4, "h": 2 }
// last on the On air page, over all of it
{ "type": "stream-recap", "x": 1, "y": 1, "w": 6, "h": 4 }
```

**Camera to the bottom right, small, in one tap:**

```jsonc
"actions": { "cam-corner": { "type": "show", "command": "camera", "spot": "rightLow", "size": "s" } },
{ "type": "button", "x": 4, "y": 3, "label": "Cam corner", "icon": "camera", "action": "cam-corner" }
```

**A "Going to bed" button** that pauses music, then sleeps the PC:

```jsonc
"actions": { "goodnight": { "type": "sequence", "steps": ["media.stop", "power.sleep"], "delayMs": 300 } },
{ "type": "button", "x": 6, "y": 3, "label": "Night", "icon": "sleep", "action": "goodnight", "hold": true }
```

**Jump straight to a scene:**

```jsonc
{ "type": "button", "x": 5, "y": 3, "label": "Gameplay", "action": "obs.setScene", "args": { "scene": "Gameplay" } }
```
