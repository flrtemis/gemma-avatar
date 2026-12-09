# Explicitly authorized browser-local tab-audio experiment

Off by default. A button gesture and Edge's native chooser are required. The
user expanded consent to available methods after the exact-preview-only route
proved incompatible with the preview host's standalone-tab restriction.

## In-Arena workflow

1. Use the **Local Audio Experiment** live preview inside Arena. No standalone
   preview tab is needed.
2. Settings → Optional local tab-audio experiment: explicitly check the notice
   allowing local analysis of the **browser tab you select, including other
   Arena audio**, not just the avatar panel. This checkbox is never prechecked
   or remembered across refreshes.
3. Click **Choose browser tab & check audio**. Select the Arena tab with tab
   audio enabled in Edge's native chooser. The app cannot choose it for you.
4. Close Settings, obtain a short handler reply, then inspect the local signal
   status. A signal only proves sound exists on the selected tab; it does not
   identify Ava or certify synchronization.
5. Once a signal exists, optionally click **Try audio-driven mouth shapes**.
6. **Stop local capture** restores text-based mouth animation.

The broader mode trusts your tab selection. It verifies browser-tab surface
and an audio track but **does not claim exact-preview or exact-current-tab
identity verification**. It may receive other sounds from the selected tab.
Screens/windows are refused and all returned tracks are stopped. System audio
is excluded in the request. Source switching is requested disabled, but browser
hints cannot substitute for user selection or enforce iframe-only audio.

If the broader checkbox is not checked, the original strict Capture Handle path
remains available on compatible top-level deployments. It requires a unique
same-origin identity for the exact document; embedded callers cannot use it.
The app never silently falls back from strict to broader capture.

## Host constraints and diagnostics

Initialization logs `capture-capability`: display-media API availability,
top-level/embedded state, and the embedding policy's display-capture permission
when the API exposes it. `capture-result` logs success or the permission/error
result. No captured samples or level measurements are sent in these logs.

If Arena's iframe permissions policy blocks display capture, the app reports
that directly. It cannot override the host's policy. Additional site permission
clicking will not repair missing host delegation. If policy inspection is
unavailable, attempting the native chooser may still fail with NotAllowedError.
No browser-policy bypass, screen-capture fallback or permission bypass exists.

## Privacy and cleanup

This experiment never calls getUserMedia, MediaRecorder, fetch, WebSocket or any
upload API. It does not save PCM, recordings or capture-derived profiles. Existing
conversation transport/microphone features, transcript logs and screenshots are
separate; this feature does not start microphone capture. Metadata diagnostics
are sent by the existing app logger, not audio data.

The display-capture API also grants a video track. No frames are read, rendered,
encoded or saved by this experiment. Source metadata is checked throughout
capture. The browser's sharing indicator therefore may mention tab/screen
sharing, not audio-only.

Browser Stop sharing, ended tracks, changed/invalid source metadata, session
close/error, page exit or a five-minute limit stop all tracks and disconnect
nodes. Forty-five seconds with no detected signal also stops capture. Capture
is never automatically restarted.

## Model and limitations

Captured audio feeds the repository's existing local HeadAudio **audio-to-viseme
classifier**, not a forced aligner. It estimates mouth shapes in a local
AudioWorklet. It has zero output channels, so captured audio is never replayed
into speakers. Ava continues speaking normally through browser synthesis.

Capture and inference add latency. The code does not delay or reschedule Ava to
compensate. Browser/OS combinations may omit speechSynthesis audio entirely.
Neither permission nor passing mocked tests proves that Edge captures Ava.

While audio-driven mouth mode is active, text timing is still computed but does
not drive the mouth. Saving text-timing approvals is disabled so an audio-model
improvement is not incorrectly attributed to text calibration. No audio-derived
learning is persisted; existing approved timing remains untouched.

## Validation

- `node demo/tests/test-tab-audio.mjs`: strict identity checks, expanded-consent
  embedded mode, rejection of screens/windows/missing audio, cancellation,
  cleanup, signal gating and silence timeout.
- `node demo/tests/test-capture-routing.mjs`: actual avatar routing methods,
  exclusive mouth ownership, no speaker output and failure/stop restoration.
- `node demo/tests/test-capture-ui.mjs`: explicit consent, no startup capture,
  embedding-policy refusal and diagnostics (requires jsdom).
- Production build and existing profile/controller/lip/DOM suites.

The original preview remains running independently. The experimental preview has
separate browser-origin storage; it cannot retroactively recover the original
tab's unsaved in-memory observations.
