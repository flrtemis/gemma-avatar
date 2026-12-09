# Gesture studio

Open the hand button in the preview header. Gestures are local visual actions:
no speech, microphone, backend session, network request or canned dialogue is
needed. Wait until the avatar has loaded. The studio does not auto-play motions.

## New app-authored motions

- **Wave hello:** raised-hand rig pose with alternating wrist rotations, then
  release. This is a moving wrist, not a renamed static hand raise.
- **Appreciative bow:** small head/upper-body rotation sequence returning to
  baseline, without adding facial or mouth curves.
- **Present · two beats:** two controlled forearm emphasis beats using the
  existing open-hand rig pose, then release.

These appear first with a New label. Wave and presenting beats respect the
mirror control. The bow is symmetric and ignores mirroring. Their keyframe
spacing is scaled to the selected duration before handing off to the engine.
No separate timers or background loops are created. Stopping/replacing the
parent gesture cancels remaining choreography. Existing engine poses are cloned
rather than modified. Visual quality and collision-free motion still need
validation on the actual rendered avatar.

## Engine presets

| Studio action | TalkingHead capability |
| --- | --- |
| Raise hand | handup |
| Thumbs up / down | thumbup / thumbdown |
| OK sign | ok |
| Index finger | index |
| Present to side | side |
| Shrug | shrug |
| Palms together | namaste |
| Nod yes | yes head animation |
| Shake no | no head animation |

The installed engine already contains these animations. Palms together and the
two head motions are newly exposed by this change, not new motion-capture clips.
Nod/shake use head-only curves and do not add facial mouth poses over lip-sync.

Duration is bounded to 1–6 seconds (UI choices 1.5, 2.5 and 4). Mirroring applies
to hand gestures only. A new explicit gesture replaces the previous one rather
than queueing animations indefinitely. Stop gesture releases it smoothly. Escape
closes the controls without stopping speech. Full-body framing is optional and
not persisted; upper-body framing restores the app's initial view.

The same validated catalog is exposed through the backend make_hand_gesture
tool, with optional duration and mirror arguments. Existing backend calls using
only a gesture name remain valid. Tool results are status text, not spoken by
the studio. The mock backend is still silent unless the handler sends a reply.

Runtime checks reject unavailable engine capabilities and actions before the
avatar rig is ready. Tests validate the installed engine names and actual UI
wiring; they do not certify anatomical quality, finger placement, clipping or
visibility on every avatar/camera. User visual review is still needed.

## Next useful additions (not implemented)

- A controlled hand-to-chest appreciation gesture.
- Additional conversational emphasis variations or deliberate handler choreography.

These need authored/retargeted motion and rig-specific visual validation. Do not
advertise them as available before that work is done. Gesture studio does not
infer emotions or trigger unrequested body motions from user text.

Validation: `node demo/tests/test-authored-gestures.mjs` compiles the authored
motions through the real engine's playGesture/animFactory and quaternion pose
conversion, checking duration, mirror flags, release, replacement and stop.
`node demo/tests/test-gestures.mjs` (requires jsdom), existing gate,
DOM, lip-controller and capture-routing tests, and the production Bun build.

## Engine body feedback (first closed-loop step)

The backend now has `get_avatar_state`, a read-only JSON tool. The same snapshot
is available under Gesture studio → Body feedback → Read current state. Refresh
explicitly during a long gesture and after stopping to compare. No polling,
automatic model calls, speech or image/audio capture is added.

The snapshot reads rig availability, actual hand-pose activity, gesture-tagged
animation count and engine framing. Last accepted gesture request is historical,
not a claim that its motion is currently running. Snapshots carry a UTC timestamp.
Inactive does **not** mean completed: completion versus interruption cannot be
reliably distinguished by this snapshot implementation and is explicitly marked
as not inferred. State changes outside the studio are included in active flags,
but may not have an associated request record. Facial-expression and mood state
are not tracked by the gesture flags.

This is engine telemetry, not visual observation, audio observation or subjective
experience. No screenshots or sound samples are passed to the LLM. Default new
session instructions explain these limits instead of requiring concealment of
avatar control. Previously saved custom instructions are not overwritten.
A connected backend must support tool calls to query this; the silent mock does
not become a perceiving model. End-to-end local-model usage remains unverified.
