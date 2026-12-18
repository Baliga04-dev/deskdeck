# Streaming CS2: what the stream details are based on

Why `config/stream.jsonc` says what it says, and what is still a guess. Researched December 2026 for a new
channel that streams Counter-Strike 2 to Twitch and YouTube at once through Restream, talking in Hindi and
English, playing Premier, FACEIT and matches with friends.

Confidence: **High** = official documentation, or seen in three or more independent places. **Medium** = two
sources, or one tool's estimates. **Low** = one source or an inference.

## Findings

### 1. Small CS2 streamers put "CS2 LIVE" first, then the mode or rank, then a hook (High)

In YouTube's results for "cs2 live", small CS2 channels title their streams
`🔴 CS2 LIVE | <mode or rank> | <a short hook>`: Premier rating, FACEIT level, "road to …", "Hindi". The red
circle and "LIVE" mark the stream as live in search and suggestions. The game name comes first because long
titles get cut off in search and on phones, roughly after the first 50–60 characters (Medium: varies by
screen).

**What we did:** every title starts with "🔴 CS2 LIVE" or "CS2 LIVE" (two per set without the circle, for
variety, and one spelling out "Counter-Strike 2"). Mode and `{rank}` come second; the hook is short and in the
voice of someone actually playing ("One more win, then I sleep", "ELO up or ELO gone", "Nobody bought a kit").
A test checks that every title names the game within its first 50 characters.

### 2. People search "cs2" far more than "counter strike 2", and India searches a lot (Medium)

vidIQ keyword estimates, monthly searches:

| Keyword | Worldwide | India |
|---------|-----------|-------|
| cs2 | ~17.9 M | ~605 k |
| counter strike 2 | ~806 k | |
| cs2 gameplay | ~452 k | ~38 k |
| cs2 live | ~323 k | ~42 k |
| cs2 major singapore 2026 | | ~25 k |
| cs2 settings | | ~23 k |
| cs2 moments | | ~23 k |
| cs2 funny | | ~18 k |

One tool's estimates: the order matters more than the numbers. **What we did:** "cs2 live", "cs2" and
"counter strike 2" lead every YouTube tag list; "cs2 live india" and "cs2 hindi" are in each set; "cs2
gameplay" is in each set because it is the biggest searchable phrase after the bare game name. "India" appears
in one title per set so it can be tested (delete it if you'd rather not).

### 3. The common hashtags are #cs2, #counterstrike2, #cs2live and #faceit (Medium)

These four recur in the descriptions of CS2 live streams and clips. **What we did:** each description ends with
nine hashtags, starting `#cs2 #cs2live`, then the set's own (`#cs2premier`, `#faceit`, `#cs2funny`) and
`#cs2india`.

### 4. YouTube shows the first three hashtags by the title and ignores all of them past 60 (High)

From YouTube's hashtag policy: hashtags in the description appear above or beside the title (the first three);
more than 60 and YouTube ignores every hashtag on the video. **What we did:** nine, with the three that matter
most first.

### 5. Platform limits (High for YouTube and Restream; Medium for Twitch)

| Platform | Limit | Source |
|----------|-------|--------|
| YouTube | Title 100 characters; tags 500 characters in total; description 5000 | YouTube Help |
| Twitch | Title 140 characters; up to 10 tags, each up to 25 characters, letters and digits only; the first few show in the directory | Third-party guide, matches the Twitch dashboard |
| Restream (free) | Two channels; *Update titles* → *Update all* sets the title and description on every connected channel at once | Restream Help and pricing |

**What we did:** `parseKit` refuses details that break any of these, with the line that's wrong. Titles are
kept to YouTube's 100 (the stricter of the two), so one title works everywhere.

### 6. Twitch tags decide the directory filters people browse by (Medium)

CS2 is one of Twitch's most-watched categories, so a new channel is buried in the default sort. Language and
niche tags are how viewers narrow it down. **What we did:** each set's Twitch tags begin `Hindi, English, CS2`,
then the mode (`Premier`, `FACEIT`, `WithFriends`) and `India`: the five most specific first.

### 7. A bilingual line reads as a person, not a template (Low)

An inference from how Indian CS2 streamers write: English for search, a line of Hinglish for the people who
show up. **What we did:** titles stay in English (where search happens); each description has one Hinglish
line ("Aaj Premier chalega. Chat mein aao, strat batao, ya bas baith ke dekho.") and says chat can be in either
language.

### 8. Viewers look for players' settings (Medium)

"cs2 settings" is searched ~23k times a month in India alone (finding 2). **What we did:** the file's header
suggests adding a settings line to the description; it isn't filled in because only you know yours.

## How the stream looks, and why

- **CS2 is captured by its window**, not game capture: OBS's own knowledge base says game capture can't hook
  some games, and CS2 is one of them. (High)
- **Auto switches on CS2's own game state** (Valve's Game State Integration), the officially supported way to
  read what the game is doing; nothing touches the game or its memory, so there is no anti-cheat risk. (High)
- **The camera stays out of the HUD**: CS2's radar is top left, the kill feed top right, health and armour bottom
  left, weapons bottom right; the four camera spots sit between them.
- **The away screens use CS2's own words** ("Warmup", "Tactical timeout", "GG"), which viewers of the game read
  at a glance.

## Gaps: what this research can't tell you yet

- **Your own numbers.** The channel has no streams yet. After 5–10 streams, compare click-through and average
  view duration per title in YouTube Studio, and followers per stream in Twitch's analytics; drop the titles
  that lose.
- **How big the Hindi-speaking CS2 audience is** on Twitch specifically. Twitch shows language tags but no
  public counts per tag.
- **Whether "India" in a title helps or narrows too much.** One title per set carries it, so it can be tested.
- **Search volumes are one tool's estimates** (vidIQ) and swing with events such as Majors.

## Sources

- YouTube Help, hashtags: <https://support.google.com/youtube/answer/6390658>
- YouTube Help, video details and tags: <https://support.google.com/youtube/answer/2853702>
- Restream Help, update the stream title and description: <https://support.restream.io/en/articles/837678-update-stream-title-and-description>
- Restream pricing (free plan: two channels): <https://restream.io/pricing>
- Twitch titles and tags guide: <https://besttwitchextensions-com.pages.dev/articles/twitch-stream-titles-tags-complete-guide.html>
- CS2 on Twitch, viewership: <https://twitchtracker.com/games/32399>
- OBS game capture troubleshooting: <https://obsproject.com/kb/game-capture-troubleshooting>
- CS2 Game State Integration, community reference: <https://github.com/antonpup/CounterStrike2GSI> and
  <https://docs.rs/crate/cs2-gsi/0.1.0/source/src/model/mod.rs>
- Keyword volumes and title patterns: vidIQ keyword research and YouTube search, December 2026
