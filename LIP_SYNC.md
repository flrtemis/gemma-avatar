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
- Never transfer learned word speed to unrelated words. Voice changes and
  disconnect/stop discard unapproved working history; approved timing for the
  actual voice is restored when the next utterance begins.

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

## Approval-only persistence

Settings → Approved lip-sync learning offers a review snapshot of eligible words
(at least two accepted observations for the current actual browser voice).
Select specific words, inspect their rates and observation ratios, describe what
visibly improved, then use **Confirm improvement & save selected words**.

Saving is immediate on confirmation, not a periodic background write. Waiting
for a timer adds no value once approval is explicit and risks losing approved
work. Continuing automatic learning remains temporary; it cannot overwrite a
saved approval without another confirmation. The saved snapshot is the one
reviewed, even if speech produces new observations while the dialog is open.

Each saved word records what (word/voice/rate), how (method version and up to five
measured timing ratios), and why (your required explanation), with approval time
and revision. This is an audit record of measurements and your judgment, not
proof of causation and not a model learning to understand your explanation.

Profiles use versioned localStorage on this browser/origin. They survive refresh
and disconnect; they do not sync to other devices, browsers or preview URLs,
and clearing site data/private browsing may remove them. They contain selected
words and feedback notes but no audio. Up to 16 voices and 256 words per voice
are supported. Blocked/quota/corrupt storage is reported rather than silently
claiming success; speech can still run using baseline timing.

Use **Forget selected saved words** to remove both the saved records and those
live word candidates. Future speech may learn new candidates. Use **Download
approved profiles backup** to export only approved records and notes as JSON.
This export is a backup/audit file; an import UI is not currently provided.
Replacing an approval increments its revision but does not keep prior snapshots.

One-time migration caveat: tabs running code from before this feature have no
approval/export UI. Installing new code does not retroactively write their
in-memory observations to storage. Do not imply existing unsaved history has
already been preserved.

Persistence tests: `node demo/tests/test-lip-profiles.mjs` and
`node demo/tests/test-lip-profile-ui.mjs` (the latter requires jsdom).
