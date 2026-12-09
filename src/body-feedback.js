/** Runtime telemetry, not camera perception or a claim of felt embodiment. */
export function readBodyState(head, lastRequest = null) {
  const animations = (head?.animQueue ?? []).filter(item => item.gesture);
  const ready = Boolean(head?.armature);
  const handPoseActive = Boolean(head?.gesture);
  return {
    observedAt: new Date().toISOString(),
    evidence: 'engine_runtime_snapshot',
    rigReady: ready,
    gesture: {
      status: !ready ? 'unavailable' : handPoseActive || animations.length ? 'active' : 'no_active_gesture',
      handPoseActive,
      taggedAnimationCount: animations.length,
      lastAcceptedRequest: lastRequest ? { ...lastRequest } : null,
      completion: 'not_inferred_from_inactivity',
    },
    framing: typeof head?.viewName === 'string' ? head.viewName : null,
    limitations: {
      visuallyObserved: false,
      audioObserved: false,
      note: 'Engine activity is not proof of visible movement, correct anatomy, audible playback, or subjective experience. Last request is not necessarily the current motion. Inactivity does not distinguish completion from interruption. No camera frames or audio samples are supplied by this tool.',
    },
  };
}
