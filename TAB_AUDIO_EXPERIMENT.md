# Explicitly authorized browser-local tab-audio experiment

Off by default. Never starts on load, refresh, session start or saved settings.
A button gesture and a fresh browser chooser are required. This experiment does
not call getUserMedia, MediaRecorder, fetch, WebSocket or any upload API. It does
not save PCM, recordings or capture-derived profiles. Existing conversation
transport, microphone features, transcript logs and screenshots are separate;
this experiment does not start microphone capture or change those permissions.

## Procedure

1. Open the experimental preview as a standalone browser tab. The embedded Arena
   preview cannot establish the required top-level capture identity. Settings
   includes **Open preview in its own tab**. If using a second preview, mute the
   original tab before testing so two spoken replies are not heard together.
2. Settings → Optional local tab-audio experiment → **Choose preview tab & check
   audio**. In Edge's chooser select THIS exact preview tab, with tab audio on.
3. The app verifies `displaySurface === browser` and a unique same-origin Capture
   Handle belonging to this exact document. If verification, API support, tab
   audio or permission is missing it stops all returned tracks and refuses to
   process them. Never select a screen, window or broader system source.
4. Keep the capture running, close Settings and obtain a short handler reply.
   The local meter reports whether an audio signal was detected. No signal
   within 45 seconds stops capture. A signal is evidence of sound on the
   selected tab, NOT proof that the signal is Ava or that synchronization works.
5. Once a signal is detected, optionally click **Try audio-driven mouth shapes**.
   This attaches captured audio to the repo's existing local HeadAudio model.
   It has zero output channels: captured audio is never replayed into speakers,
   avoiding an echo/feedback loop. Ava still speaks via browser synthesis.
6. **Stop local capture**, browser Stop sharing, source identity change, ended
   tracks, session close/error, page exit or a five-minute experiment limit
   stop all tracks, disconnect nodes and restore the text-based mouth path.

The display-capture API requires a video track to verify the source. No video
frames are read, rendered, encoded or saved by this experiment. Track metadata
and capture-handle changes are used for verification. The video track remains
live so identity can be checked throughout capture. Browser permission UI may
therefore say screen/tab sharing, not audio-only. Do not proceed if that is not
acceptable. If the browser cannot verify the exact preview tab, there is no
less-restricted fallback.

## Model and limitations

HeadAudio's bundled English model is an **audio-to-viseme classifier**, not a
text/audio forced aligner. It estimates mouth shapes from incoming sound in a
local AudioWorklet. It does not generate exact phoneme timestamps, reason about
why a result looks good, or automatically certify an improvement. Capture and
classification introduce latency. Since Ava's audio plays directly through the
browser, this code cannot delay or reschedule it to compensate for that latency.

Browser/OS combinations may omit speechSynthesis audio from tab capture, and
embedding/permissions policies may block capture completely. No claim is made
that Edge supplies Ava's audio until the user verifies a signal during speech.
No server-side unit test can establish that capability for the user's browser.

While audio-driven mouth mode is active, text timing continues to be computed
but does not drive the mouth. Saving text-timing approvals is disabled because
visible changes in that mode must not be attributed to text calibration.
Audio-derived learning is not persisted. Stop capture before evaluating and
approving text-timing candidates. Existing approved timing profiles are untouched.

## Validation

- `node demo/tests/test-tab-audio.mjs`: exact identity checks, rejection of
  wrong sources/missing audio/unsupported APIs, cancellation, cleanup, signal
  gating and silent timeout. Mocks do not prove real browser capture support.
- `node demo/tests/test-capture-routing.mjs`: tests actual avatar methods for
  exclusive input routing and restoration, including attachment failures.
- Production Bun build and existing profile/lip/controller/DOM suites.

## Current-session migration

The original running preview predates approved-profile persistence. A separate
experimental preview can be started without restarting it. It cannot extract
that old tab's in-memory timing automatically. New approved profiles are stored
in the experimental browser origin; they are not shared with the original
origin. Keep those limitations explicit rather than claiming old observations
were migrated.
