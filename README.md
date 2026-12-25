# Acrobattle

A browser-based phone party game. One player hosts on a laptop or TV, everyone else joins by scanning the host's QR code or entering a six-character room code, and the group races to build the funniest backronyms.

Live site: https://michaelelim.github.io/acrobattle/

## How to play

- **Host a room** — pick a name and create a room. The lobby shows a QR code and room code; tap the QR to show it full screen.
- **Join** — scan the QR code or enter the room code and a display name. No account or app install needed. The room holds up to **10 players**, including the host.
- **Pick a category** — the host picks the first category from three random choices. After each round, the previous winner picks from three new choices. About one in four offers includes **Anything**, an open category where players can write about anything they like. A 20-second timer falls back to the host.
- **Category countdown** — after a player picks the category, everyone sees the chosen category on a 3-second countdown screen before the letters and submission timer start.
- **Build a backronym** — random letters appear (A–Z except **X**; **Q** and **Z** are included but rare), cycling through 2, 3, 4, 5, 4, 3 letters (starting with a 2-letter opener, then 3, 4, 5, 4, 3, 2, 3...). Each player gets **60 seconds** to write one word per letter, in order, plus **10 extra seconds for each letter over 3** (70 seconds for 4 letters, 80 seconds for 5). After submitting, the screen shows how long it took; players can edit their entry (which updates the submission time) and then press **Lock it in**. The round ends early once every connected player has locked in. Entries are validated privately on the host.
- **Need ideas?** — the submission screen has a help button that shows three random bundled words per letter. Each player can open it **once per round**, and using it costs **1 point** unless they have the lowest score, in which case it is **free and unlimited**. Finalists do not get hints in the final showdown.
- **Vote** — voting starts automatically as soon as everyone submits or the submission timer ends. Entries are shown anonymously, and everyone gets **60 seconds** to choose a 1st place backronym (+2 points) and a 2nd place backronym (+1 point). You cannot vote for your own entry. Players who join mid-round can vote.
- **Score** —
  - First-place vote: **2 points**
  - Second-place vote: **1 point**
  - Fastest valid entry: **+3**, only if it also receives at least one first-place vote
  - Round winner: **2 × letter count** bonus (6, 8, or 10 points)
  - Voters who pick the round winner: **+3 points** if it was their 1st choice, **+2 points** if it was their 2nd choice
  - With **one** submission, that player wins the round automatically and gets the round bonus (no vote is held).
  - With **two** submissions, players vote for a **1st place backronym only** (no 2nd-place votes).
  - With **no** submissions, no points are awarded.
  - If two or more entries are identical (ignoring case and extra spaces), they cancel each other out, cannot receive votes, and are excluded from scoring and the speed bonus.
- **Final showdown** — when the top score reaches **30**, the top two scorers play head to head in two backronym challenges. Both finalists get **90 seconds** to submit and lock in 2 backronyms back to back; the final screen clearly shows the 2-step progress, and pressing **Lock in & go to backronym 2** on the first immediately advances to the second. Players can send live emoji reactions (20 choices) whenever they have locked in a submission or vote and are waiting, and other players can react while the finalists write or vote. The remaining players then vote on both challenges in one 60-second voting phase (one winner per challenge). If only one finalist submits a valid entry for a challenge, that entry automatically receives all eligible voters' votes for that challenge. The finalist with the most votes across the two challenges is declared champion; ties fall back to challenge wins, then the higher original score.
- **Win** — the final showdown champion wins the game.
- **Next game** — the host can start a rematch from the final standings, returning everyone to the lobby.

## Tech

- Static HTML, CSS, and vanilla JavaScript with ES modules. No build step, backend, or accounts.
- The host browser owns the game state; phones connect over MQTT over WebSocket (TLS), with fallback brokers.
- The host validates submissions, votes, presence, and scoring.
- QR generation, camera QR scanning, and the MQTT client are vendored under `vendor/`.
- Room codes use an unambiguous alphabet (no `0`, `O`, `1`, or `I`).
- Player names and room identity are kept in `localStorage` so phones can rejoin after a screen lock or reload.
- The host tab must stay open; closing or reloading it ends the session.

## Run locally

Serve the folder over HTTP:

```sh
python3 -m http.server 4173
```

Then open <http://127.0.0.1:4173>. For phones on the same network, serve on `0.0.0.0` and use the computer's LAN address; for camera QR scanning, use HTTPS or localhost.

## Files

- `index.html` — page shell and metadata
- `styles.css` — responsive UI
- `app.js` — screens, host/player flow, presence, timers, QR display and scanner
- `rules.js` — pure validation and scoring rules
- `categories.js` — bundled category list
- `words.js` — bundled funny word ideas for each letter
- `net.js` — room codes, MQTT transport, and join-link parsing
- `vendor/` — `mqtt.min.js`, `qrcode.mjs`, `jsqr.js`

## Audio

Sound effects, the background loop, the voting remix, and the final-round remix come from the original CC0 Acrobattle Party Audio Pack in `audio/` (see `audio/LICENSE`). Music defaults on for the host and off for joining players; sound effects stay on by default for everyone. Music and sound controls sit at the bottom-right of every screen. Audio unlocks on the first tap, countdown ticks play through the last 10 seconds (with urgent ticks in the last 3), a congratulatory cue plays when a round winner is declared, voting rounds use the voting remix loop and the final showdown uses its own final remix loop, and the music ducks under the win fanfare.

