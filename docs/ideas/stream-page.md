# Stream page: a mid-game control surface

Agreed 2026-12-09 after an interview about what the Stream page should be. Built in DeskDeck 0.3 (protocol 3).

## Problem statement

How might a solo streamer who multistreams to Twitch and YouTube keep up with both chats and run the show
without alt-tabbing out of the game?

## Recommended direction

Turn the Stream page from a dashboard of small tiles into a control surface you can read at arm's length, with
the phone on a stand beside the monitor in landscape. The left half is **one chat feed for both platforms**:
two open chats are the main reason to leave the game. The right half is a few **big keys**: Go live / End (press
and hold), the live timer with **stream health in words**, a mic key that can't be missed,
**Starting / Live / BRB / Ending** keys that set the scene *and* the mic in one tap (the Stream Deck
"multi-action" streamers set up by hand), a **mixer** for mic, desktop and music, and *Clip it*.

Multistreaming goes through **Restream** (free for two platforms): OBS sends one stream, so Go live stays one
key and the upload is used once. Chat is read **directly** from Twitch and YouTube, read-only and without any
login, so there is nothing to sign in to and nothing secret to store.

## Key assumptions to validate

- [ ] **Read-only is enough.** Test: stream for a week; note every time you wanted to type into chat from the phone.
- [ ] **YouTube's pop-out chat feed stays stable.** Test: the YouTube parser has fixture tests; if a real stream
      shows "problem" on the YouTube pill, compare a fresh page against the fixtures.
- [ ] **One glance is enough to know you're live, muted and healthy.** Test: during a stream, look away from the
      game for under a second; could you tell all three?
- [ ] **Four moments cover the show.** Test: count how often you open OBS to switch to a scene that isn't a key.

## MVP scope (built)

In: combined read-only chat (mentions, first-time chatters, mods, subs/members, Bits, Super Chats, subs and
raids as events); obs-live strip with health; moment keys; mixer; Restream setup steps; scenes created in OBS.

Out: everything below.

## Not doing (and why)

- **Sending chat messages** — needs Twitch and Google OAuth; you answer chat out loud while gaming.
- **Follow / sub / raid alerts from YouTube, Twitch follows** — need OAuth (EventSub, YouTube API); Twitch subs
  and raids already show as chat events without it.
- **Twitch markers, polls, predictions, ad breaks** — need OAuth with broadcaster scopes; revisit if read-only
  chat proves enough and these become the next pain.
- **Soundboard** — not asked for; OBS media sources can do it later via `obs.setScene`-style actions.
- **Auto "live mode"** (jump to the Stream page on going live) — considered and dropped for now.
- **Per-platform live status from Restream** — needs Restream's OAuth API.
- **Desk and Tiga page changes** — kept as they are this round.
- **Tiga summarising chat** ("what did I miss?") — Tiga's phone API takes 500 characters; needs a change on
  Tiga's side first.

## Open questions

- Viewer counts on both platforms: worth an app token for Twitch?
- Should *BRB* also start a countdown or pause the music?
