# `config/deck.jsonc` reference

JSON with `// comments` and trailing commas allowed. Saving the file updates every connected phone. If
something is wrong, the agent prints the exact path (for example `pages[1].widgets[3].action: no action
named "discrod"`) and keeps the previous layout.

## Top-level settings

| Key | Default | Meaning |
|-----|---------|---------|
| `server.host` | `"0.0.0.0"` | `"127.0.0.1"` = USB only (with `adb reverse`), no Wi-Fi |
| `server.port` | `8765` | Restart to apply |
| `obs.enabled` | `true` | Restart to apply |
| `obs.url` | `"ws://127.0.0.1:4455"` | OBS WebSocket address. The password is read from OBS's settings on this PC, or from `config/secrets.json` |
| `tiga.enabled` | `true` | The Tiga page and `tiga` actions. Restart to apply |
| `tiga.url` | `"http://127.0.0.1:8000"` | Where Tiga listens (from Windows, WSL's ports are on 127.0.0.1) |
| `power.graceSeconds` | `10` | Countdown, with Cancel, before shut down / restart / sign out / hibernate. `0` = at once |
| `gpu.enabled` | `true` | Reads the NVIDIA GPU with `nvidia-smi` while a phone is connected. Restart to apply |
| `system.disks` | `["C:\\"]` | Drives the disk tile can show |
| `panel.pixelShift` | `true` | Moves the panel by 1–2 px every 3 minutes to protect AMOLED screens |
| `panel.dimAfterMinutes` | `0` | Dim after this many minutes without a touch. The first touch only wakes it |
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
| `mic` | `command`: `toggle` `mute` `unmute` (Windows mic, not OBS) | |
| `obs` | `command` (below); `scene` for `setScene`, `input` for `toggleMute` | `{ "type": "obs", "command": "setScene", "scene": "BRB" }` |
| `power` | `command`: `lock` `sleep` `screenOff` `shutdown` `restart` `hibernate` `signout` `cancel` | `{ "type": "power", "command": "screenOff" }` |
| `tiga` | `text` (what you'd type in Tiga's chat, up to 500 characters), or `command`: `pause` `resume` `clear` | `{ "type": "tiga", "text": "who is waiting on me" }` |
| `sequence` | `steps` (action names), optional `delayMs` | `{ "type": "sequence", "steps": ["brb-scene", "mute-mic"], "delayMs": 200 }` |

OBS commands: `toggleStream` `startStream` `stopStream` `toggleRecord` `toggleRecordPause` `toggleReplayBuffer`
`saveReplay` `setScene` `toggleMute` `launch` (opens OBS from its own folder; Windows only).

Key names for `combo`: `ctrl` `shift` `alt` `win`, `a`–`z`, `0`–`9`, `f1`–`f24`, `esc` `enter` `tab` `space`
`backspace` `delete` `insert` `home` `end` `pageup` `pagedown` `left` `up` `right` `down` `printscreen`
`pause` `capslock` `numlock` `num0`–`num9` `volumeup` `volumedown` `volumemute` `mediaplaypause` `medianext`
`mediaprev`, and `plus` for the + key. Windows blocks synthetic key presses into apps running as administrator,
and some games with anti-cheat ignore them; prefer OBS actions for streaming.

### Built-ins (no entry needed)

Buttons can use these names directly: `media.playpause` `media.next` `media.previous` `media.stop`
`volume.up` `volume.down` `volume.toggleMute` `volume.set` (args `{ "level": 0–100 }`) `mic.toggle` `mic.mute`
`mic.unmute` `obs.toggleStream` `obs.startStream` `obs.stopStream` `obs.toggleRecord` `obs.toggleRecordPause`
`obs.toggleReplayBuffer` `obs.saveReplay` `obs.launch` `obs.setScene` (args `{ "scene": "…" }`) `obs.toggleMute`
(args `{ "input": "…" }`) `power.lock` `power.sleep` `power.screenOff` `power.shutdown` `power.restart`
`power.hibernate` `power.signout` `power.cancel` `tiga.ask` (args `{ "text": "…" }`) `tiga.pause` `tiga.resume`
`tiga.clear`. The Tiga tiles also use `tiga.confirm`, `tiga.cancel` and `tiga.reminderDone` with ids from Tiga.

## Pages and widgets

```jsonc
{ "id": "stream", "title": "Stream", "icon": "broadcast", "accent": "#ff2d3f", "columns": 6, "rows": 3, "widgets": [ … ] }
```

`icon` (optional) shows on the page's tab; `accent` (optional) colours the tab, buttons without their own `color`,
and the Tiga chat. Up to 12 columns × 8 rows. Each widget has `type`, `x` and `y` (1-based column and row), optional `w` and
`h` (span, default 1), optional `title` and `color`. Widgets must not overlap or stick out of the grid. In
portrait, a wide page is turned sideways automatically.

| `type` | Extra fields | Shows |
|--------|--------------|-------|
| `clock` | `seconds` | Time and date |
| `cpu` | | CPU % with a one-minute graph |
| `ram` | | Memory used |
| `gpu` | | GPU %, temperature, VRAM |
| `disk` | `drive` (e.g. `"D:"`) | Disk used and free |
| `network` | | Download and upload speed |
| `battery` | | Laptop battery and charging |
| `media` | | Now playing, with previous / play-pause / next |
| `volume` | | Master volume slider, ± buttons, speaker mute, mic mute |
| `button` | `action`, `label`, `icon` (emoji or text), `args`, `hold`, `activeWhen` | Runs an action |
| `obs-status` | | Live / recording state, timer, bitrate, dropped frames; hold to go live or end; record |
| `obs-scenes` | | One button per OBS scene; the current one is lit (red while live) |
| `obs-mute` | `input` (OBS input name), `label` | Mute toggle for an OBS audio input |
| `power` | `buttons` (1–6 of `lock` `sleep` `screenOff` `signout` `hibernate` `restart` `shutdown`) | Power buttons; default lock, sleep, restart, shut down. A countdown with Cancel replaces them while one is pending |
| `tiga-chat` | | The conversation with Tiga: type (or dictate), Confirm / Cancel what Tiga asks, Clear. Best at 3×3 |
| `tiga-status` | | "Today": Tiga's state, the first due reminder with Done, Pause / Resume |
| `spacer` | | Empty space |

`icon` is one of the names below, or any emoji or letter:
`video` `game` `activity` `scissors` `folder` `monitor` `dashboard` `broadcast` `record` `replay` `openApp` `chat`
`sun` `people` `mail` `timer` `bell` `eye` `list` `send` `check` `close` `lock` `sleep` `screenOff` `power`
`restart` `signout` `hibernate` `play` `pause` `next` `previous` `mic` `micOff` `volume` `volumeOff` `plus` `minus`.

`hold: true` makes a button need a press-and-hold (about 0.65 s), so it can't be tapped by accident.
`activeWhen` lights the button while a state value is true, for example `"obs.recording"`,
`"obs.replayBuffer"` or `"audio.micMuted"`.

## Recipes

**Mute Discord with a key you set in Discord** (Discord → Settings → Keybinds → Toggle mute → `ctrl+shift+m`):

```jsonc
"actions": { "discord-mute": { "type": "keys", "combo": "ctrl+shift+m" } },
// on a page:
{ "type": "button", "x": 4, "y": 3, "label": "Discord", "icon": "🎧", "action": "discord-mute" }
```

**A "Be right back" button** that switches scene and toggles your OBS mic in one press:

```jsonc
"actions": {
  "brb-scene": { "type": "obs", "command": "setScene", "scene": "BRB" },
  "mic-toggle": { "type": "obs", "command": "toggleMute", "input": "Mic/Aux" },
  "brb":       { "type": "sequence", "steps": ["brb-scene", "mic-toggle"] }
},
{ "type": "button", "x": 3, "y": 3, "label": "BRB", "icon": "☕", "action": "brb", "color": "#ffb020" }
```

**A "Going to bed" button** that pauses music, then sleeps the PC:

```jsonc
"actions": { "goodnight": { "type": "sequence", "steps": ["media.stop", "power.sleep"], "delayMs": 300 } },
{ "type": "button", "x": 6, "y": 3, "label": "Night", "icon": "sleep", "action": "goodnight", "hold": true }
```

**Your own Tiga request** (any words Tiga understands in its chat):

```jsonc
"actions": { "tiga-leads": { "type": "tiga", "text": "brief me on Corner Cafe" } },
{ "type": "button", "x": 4, "y": 2, "label": "Cafe", "icon": "people", "action": "tiga-leads" }
```

**Jump straight to a scene:**

```jsonc
{ "type": "button", "x": 5, "y": 3, "label": "Gameplay", "action": "obs.setScene", "args": { "scene": "Gameplay" } }
```
