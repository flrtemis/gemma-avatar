# Pointer attention

When no conversation is running, the avatar notices your pointer: her eyes
and head follow the cursor across the screen, and a tap or click on the stage
makes her nearest hand reach toward that exact point (inverse kinematics from
the TalkingHead engine, `touchAt`). Toggle it in Settings → **React to my
pointer** (on by default).

## What this actually is — and is not

- **Gaze input** comes from browser `pointermove` events: coordinates your
  own mouse, trackpad, or finger already produced. Nothing is inferred.
- **Reach hit-testing** is the engine's three.js ray cast from the current
  camera through the tapped point; it reports whether the ray intersected
  the avatar mesh. `hit: true` means only that — the geometry matched, from
  this camera, at that instant.
- **No camera and no microphone are read.** This feature never sees or hears
  the user, never stores frames or samples, and makes no claim about where
  the user physically is. `get_avatar_state` reports it as
  `evidence: "pointer_input_events_and_engine_ray_cast"` with the same
  disclaimer inline.

## Ownership rules (who wins when several things steer the body)

Pointer attention yields whenever something else already owns the body part
it would move. Every refusal reason is real and observable in telemetry:

| Reason | Rule |
| --- | --- |
| `disabled` | Settings toggle is off. |
| `rig_not_ready` | Avatar not loaded (no armature/camera yet). |
| `conversation_active` | A session is live (any state except idle/closed) — turn-taking choreography owns the eyes, head, and hands. |
| `speaking` | The avatar is speaking; speech gestures own the hands. |
| `gesture_active` | A hand pose or tagged gesture animation is running. |
| `explicit_gaze` | A `look_at` tool/studio request is within its duration + 250 ms grace (gaze only; a direct click still reaches — real input outranks a stale gaze command). |
| `invalid_coordinates` / `engine_error` | Bad input or the engine refused; recorded, never crashed. |

## Input shaping (why the motion feels calm)

- **Throttle:** at most one gaze update per 120 ms.
- **Deadzone:** movement under 10 px does not re-issue (the engine
  randomizes head/eyes ratio per call — constant re-issue would jitter).
- **Heartbeat:** a resting pointer re-issues every 1500 ms so gaze at a
  still cursor does not drift back to center when the look-at animation
  expires.
- **Tap vs drag:** a press→release within 6 px and 500 ms is a tap (reach);
  anything else is an orbit-drag and never becomes a reach. Secondary
  buttons, non-primary fingers, overlay UI clicks, and `pointercancel` are
  ignored.

## Reach lifecycle

On a hit, the hand holds the point for 1400 ms, then eases back to rest via
the engine's own miss path (an off-viewport tap restores the arm pose
templates). If a gesture takes the arms during the hold, the release is
skipped — `stopGesture` owns restoration then. A miss needs no release: the
engine already restored. Reaching never queues behind or cancels a gesture;
it is refused instead (`gesture_active`).

## Validation status

- `demo/tests/test-pointer-attention.mjs` — 55 checks against the real
  `src/avatar.js` and `src/attention.js` (policy, telemetry, throttle,
  deadzone, heartbeat, tap/drag/stale disambiguation, DOM wiring,
  `get_avatar_state` honesty fields). Passing.
- Full local suite: 24/24 `.mjs` + 2/2 `.py` passing (including the live
  tunnel suite 55/55 and gesture UI tests), plus a live smoke check that the
  served page and JS bundle contain the feature.
- **Not validated here:** actual rendered motion on the avatar (no browser
  in this sandbox — WebGL/IK quality needs a human look, same standing
  caveat as GESTURES.md). Hand visibility in the reach depends on framing
  (upper-body crops more than full-body).

## Next useful additions (not implemented)

- Drag-follow reach: keep the hand tracking a held pointer (the engine
  supports repeated `touchAt`; needs care vs orbit dragging).
- A `reach_toward` backend tool so the model can gesture toward a side —
  would need relay (`convo-action`) protocol support, so it requires
  integration coordination.
- Camera-based face tracking is a *different* feature (the engine ships a
  `facetracking.mjs` module) and would genuinely read camera frames — it
  needs its own consent UX, an offline MediaPipe model (the module's default
  CDN paths), and honesty wording. Do not conflate it with pointer attention.
