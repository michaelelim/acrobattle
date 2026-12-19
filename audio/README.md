# Acrobattle Party Audio Pack

Original, family-friendly sound effects and three optional music loops for **Acrobattle**, the phone party game of building and voting on backronyms: the laid-back main loop, a high-energy final-round remix and a suspenseful voting-round remix. The mood is playful, upbeat, warm and crisp, with plenty of energy in the 1–5 kHz range where phone speakers do their best work.

Everything is delivered as ready-to-use MP3 files. There are no runtime dependencies, network requests, or third-party assets.

## Contents

| Event key | File | Duration | Size | What it sounds like |
|---|---|---:|---:|---|
| `submit` | `submit.mp3` | 0.341 s | 6.8 KB | Warm rising “boop”: E5 mallet into a bright B5 + C6, with a tiny pop. |
| `edit` | `edit.mp3` | 0.341 s | 6.8 KB | Airy paper “fwip” and two quick mallet taps, A5 up to D6. |
| `lock` | `lock.mp3` | 0.560 s | 10.0 KB | Two-part wooden “ka-chunk”, a latch click, then a settled C6/G6 chime. |
| `ideas` | `ideas.mp3` | 0.980 s | 16.6 KB | Light-bulb pop and a rising C6–E6–G6–C7 sparkle with soft fairy-dust shimmer. |
| `tick` | `tick.mp3` | 0.135 s | 3.5 KB | One gentle, rounded glass/mallet tick. Made to repeat ten times without fatigue. |
| `urgent` | `urgent.mp3` | 0.190 s | 4.3 KB | Brighter, more forward two-tap “tk-tik” (E6 to A6) with a quick snap and high bell. |
| `vote` | `vote.mp3` | 0.520 s | 9.2 KB | Ballot paper swish, soft box thock, then a warm D5→A5 chime. |
| `reveal` | `reveal.mp3` | 1.140 s | 19.0 KB | Rising whoosh into a C-major arpeggio (C5–E5–G5–C6), capped with a bright sparkle chord. |
| `round_win` | `round_win.mp3` | 1.621 s | 26.8 KB | “Ta-da-da-DAA” horn/mallet fanfare (G5–C6–E6–G6) landing on a C chord, with light claps and sparkle. |
| `game_win` | `game_win.mp3` | 3.500 s | 55.7 KB | Big finish: fanfare pickup, C–F–G–C cadence, full chord, bells, claps and confetti sparkles. |
| `music` | `music_loop.mp3` | 54.857 s | 858.2 KB | “Backronym Bounce”: a bouncy, laid-back band loop with a warm toy-flute lead, plucked chords, soft bass and drums, shaker, pad and glockenspiel. No vocals. |
| `final_music` | `final_music_loop.mp3` | 54.857 s | 858.2 KB | “Backronym Bounce (Final Showdown Remix)”: the same hook turned into a four-on-the-floor party finale with punchier kick/snare/claps, an eighth-note bass pulse, brass stabs and horn lead doubling, a 16th-note mallet arpeggio, bells, crashes, risers and a big tom-and-snare fill. No vocals. |
| `vote_music` | `vote_music_loop.mp3` | 54.857 s | 858.2 KB | “Backronym Bounce (Polls Are Open Mix)”: a tighter, suspenseful voting-room sibling with a ticking clock, syncopated rim/clave, pizzicato walking bass, staccato plucked chords, a muted clarinet lead doubled by xylophone, celesta question marks, A7/D7 harmonic tension and a timpani-style roll into the loop. No vocals. |

**Format:** every file is an MP3 stream at **44.1 kHz, 128 kbps CBR**. The ten SFX are **mono**; all three music loops are **stereo** and fold down to mono cleanly. Short mono files carry small ID3 tags, so their on-disk size is slightly above duration × bitrate. Total audio: about 2.7 MB.

## Manifest

`manifest.json` maps every event key to its filename, including `"music": "music_loop.mp3"`, `"final_music": "final_music_loop.mp3"` and `"vote_music": "vote_music_loop.mp3"`. Load from that file rather than duplicating the mapping in app code.

```json
{
  "submit": "submit.mp3",
  "edit": "edit.mp3",
  "lock": "lock.mp3",
  "ideas": "ideas.mp3",
  "tick": "tick.mp3",
  "urgent": "urgent.mp3",
  "vote": "vote.mp3",
  "reveal": "reveal.mp3",
  "round_win": "round_win.mp3",
  "game_win": "game_win.mp3",
  "music": "music_loop.mp3",
  "final_music": "final_music_loop.mp3",
  "vote_music": "vote_music_loop.mp3"
}
```

## Levels and suggested mix

The cues are mastered as a set, not peak-matched one by one. The differences in loudness are intentional and carry the game's feel:

| Cue | Max 400 ms loudness | True peak |
|---|---:|---:|
| `tick` | −19.0 LUFS | −0.9 dBTP |
| `urgent` | −15.9 LUFS | −1.0 dBTP |
| `submit` | −14.2 LUFS | −2.2 dBTP |
| `edit` | −14.2 LUFS | −2.8 dBTP |
| `vote` | −14.1 LUFS | −2.1 dBTP |
| `lock` | −13.1 LUFS | −2.1 dBTP |
| `ideas` | −12.4 LUFS | −4.9 dBTP |
| `reveal` | −11.9 LUFS | −3.6 dBTP |
| `round_win` | −11.2 LUFS | −3.0 dBTP |
| `game_win` | −9.9 LUFS | −2.2 dBTP |
| `music` | −19.0 LUFS integrated (LRA 1.6 LU) | −3.9 dBTP |
| `final_music` | −19.0 LUFS integrated (LRA 1.7 LU) | −5.6 dBTP |
| `vote_music` | −19.0 LUFS integrated (LRA 1.6 LU) | −3.5 dBTP |

- **Tick vs urgent:** `urgent` is about 3 dB more present than `tick` and sits higher in pitch, so the final three seconds naturally feel more pressing without being harsh.
- **Victory cues:** `round_win` and `game_win` are the loudest elements, as they should be. `game_win` is the only cue with a full multi-chord ending.
- **Music loops are level-matched:** `music`, `final_music` and `vote_music` all measure −19.0 LUFS integrated, so changing tracks between rounds needs no fader move to stay consistent.
- **Main `music`:** already about 5–7 dB below typical one-shots, so a 1:1 fader setting with the SFX is a sensible starting point. Lower the music fader if your device or mix needs more space for the sounds; dropping it 6–10 dB under `game_win` (or whenever people are talking over it) also works nicely.
- **`final_music` and `vote_music`:** both are busier than the main bed by design. Start them at the same fader as `music`; trim `final_music` by 1–2 dB only if its extra rhythmic drive feels too forward on your device. No limiter or loudness normalisation should be needed.
- **Don't peak-normalise:** avoid normalising every file to the same peak, or `tick` will become as loud as `submit` and lose its gentle feel.

## Integration notes

- **Preload and unlock:** preload the small SFX before the first round. On mobile browsers, start audio from a user tap (for example the “Start game” button), then keep the unlocked audio elements or AudioContext for later cues.
- **Countdown:** play `tick` once per second for the final 10 seconds, then switch to `urgent` for the final 3 seconds. Replace `tick` with `urgent`; do not layer both. Schedule by clock time rather than chaining `ended` events, so MP3 padding of a fraction of a millisecond never accumulates.
- **Retriggers:** use a small pool of `Audio` elements or single-use Web Audio buffers if the same cue can overlap. `tick` repeats safely; `ideas` is meant for one tap, not rapid-fire mashing.
- **Let the longer cues ring:** `ideas`, `reveal`, `round_win` and `game_win` end on natural decay tails. Avoid cutting them off early. If another cue starts on top, consider a short (about 40 ms) fade-out of the old one rather than an abrupt stop.
- **Music loops (all three):** set `loop = true` (or use `AudioBufferSourceNode.loop`) and start the chosen bed once per mode rather than restarting it every round. Each track is 105 BPM, 24 bars of 4/4 in C major, exactly 96 beats. Before MP3 encoding each is exactly 2,419,200 samples at 44.1 kHz (54.857143 s), and the LAME gapless information is included. FFmpeg decodes each back to exactly 2,419,200 sample frames; every tail is wrapped into the start, so bar 24 flows into bar 1.
- **Choosing and switching music:** use `music` for normal rounds, `final_music` for the final showdown and `vote_music` for voting rounds. They share tempo, bar count and loop length, but the voting mix has its own harmony (including A7/D7 tension) and melody variation, so switch at a round or vote boundary rather than mid-phrase. Stop the old loop and start the new one at the boundary, or use a short equal-power crossfade (about 100–150 ms); never run two full-volume music beds at once. If switching at the top of a round, both remixes start cleanly on bar 1 with no intro or fade-in.
- **Old MP3 loopers:** most browsers loop these cleanly. If an older player adds padding at the loop point, a short 30–60 ms equal-power crossfade on a Web Audio loop will hide the seam. Do not insert a fade-in at the start of the file; the loop is designed to begin at full musical energy.
- **No app changes included:** this folder is a drop-in asset pack only.

## How it was made

- Every sound and all three music tracks were **composed and synthesized from scratch** for this pack. The generator uses only the Python standard library: sine and additive oscillators, pitch sweeps, filtered noise, envelopes and soft saturation. No recordings, sample libraries, loops, third-party music or generative-audio models were used.
- “Backronym Bounce” is an original 24-bar composition written in code for this pack. `final_music_loop.mp3` and `vote_music_loop.mp3` are separate remixes of it: the final-round mix keeps the C-major hook and lifts it with a four-on-the-floor party groove, brass stabs and arpeggios; the voting mix re-harmonizes the same 24-bar form with A7/D7 tension and swaps in a ticking clock, walking bass, pizzicato chords, clarinet and xylophone. They share tempo, key, length and a family resemblance, but no two tracks use the same groove or arrangement.
- The 44.1 kHz WAV masters were encoded with **FFmpeg 8.1.2 / libmp3lame** at 128 kbps CBR. FFmpeg was used only as an encoder.
- Optional reproducibility scripts are in `source/`: `generate_audio.py` + `encode_audio.py` (SFX and main loop), `generate_remix_audio.py` + `encode_remix_audio.py` (final-round remix), and `generate_vote_audio.py` + `encode_vote_audio.py` (voting-round remix). They are not needed at runtime. Run the generators from `source/`; WAV masters go to `source/wav_build/`, and the encoders refresh the MP3s, manifest and QA data. A full rebuild order is `python3 generate_audio.py --all`, then the two remix generators, then the three encoders.

## License and attribution

**License: CC0 1.0 Universal (public domain dedication).** See `LICENSE`.

You may use, edit, remix, redistribute and sell the audio, including in commercial products, without credit. **No attribution is required.** If you would like to give credit anyway, “Audio: Acrobattle Party Audio Pack (CC0)” is plenty.

All sounds are original procedural synthesis. The pack contains no third-party samples, recordings, music, trademarks or other licensed material.
