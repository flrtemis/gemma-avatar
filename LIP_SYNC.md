# Browser demo lip-sync

The browser voice is unchanged. This controller only animates the avatar;
it neither records audio nor sends audio to the host. Real backend audio keeps
its existing audio-driven path. The demo uses local CMU English pronunciations,
with a spelling fallback for unknown words.

## Automatic control

Every reported word boundary re-anchors the estimated pronunciation timeline.
Intervals between consecutive events provide observations for the **previous
word only**, scoped to the selected voice. The engine's ambiguous elapsedTime
field is retained raw in diagnostics, never used for calibration.

- Use performance.now() event-arrival intervals, not whole-utterance end time.
- Ignore duplicates/backward offsets, offsets inside words, punctuation pauses,
  intervals outside 70–1800 ms and speed ratios outside 0.65–1.55.
- Keep at most five recent observations per word, at most 256 words in memory.
- Require two observations before changing a word's speed. Use a median,
  confidence-weighted blend toward baseline and at most 0.08 change per update.
- After three observations, reject a ratio more than 35% from the median.
- Never transfer learned word speed to unrelated words. Voice changes reset
  history; disconnect/stop resets history too. No cross-reload persistence.

When word events are available, don't advance into the next word before its
boundary: rest the mouth at that point. Waiting is capped at 240 ms, after
which estimation resumes. This timeout prevents a missing event from hanging
the mouth. Once a voice has demonstrated word events, the same short gate can
wait for the first word of subsequent utterances. Pause/resume events freeze
animation and invalidate the interval crossing the pause. Speech still plays
normally, with no inserted audio delays or changes to the voice.

Without word events, use the estimated timeline and conservative sentence-level
fallback adaptation; no actual word/phoneme timing can be inferred in that mode.

## Diagnostics and interpretation

The `demo-speech-timing` trace includes bounded word samples, animation rates,
and an `adaptive` summary: accepted/rejected observations, correction count,
held time, gate timeouts and number of learned words. It contains no utterance
text or recorded audio. Existing transcript/relay logging is separate.

**A lower boundary-drift metric alone is not evidence of better visible sync.**
A boundary gate can reduce that metric mechanically by holding at the target.
Compare hold durations/timeouts, audible/visual user feedback and multiple runs,
not just mean drift. Events can arrive late or in batches; callback arrival is
not an audio sample timestamp. Dictionary pronunciation is not guaranteed to
match the voice's context-dependent delivery. Last-word duration and within-word
phoneme durations remain estimated. This is not forced alignment or phoneme
recognition, and it cannot guarantee exact synchronization.

## Tests

`node demo/tests/test-adaptive-lips.mjs` covers repeated observations, outliers,
confidence limits, boundary gating, timeout fallback, pause/resume and a replay
of event-arrival offsets observed in the Edge comparison test. Replay validates
controller behavior; it does not reproduce or assess recorded audio.

Other suites: test-word-calibration, test-lip-timing, test-speech-diagnostics,
test-pronunciation, test-viseme-shapes, test-demo-voices, test-gate and test-dom.
