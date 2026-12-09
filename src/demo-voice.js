// @ts-nocheck
/**
 * Preview adaptation: speak assistant replies with the browser's built-in
 * speech synthesis when the backend announces itself as the demo stand-in
 * (`demo_voice: true` in the grant or session.created). Real backends ship
 * their own audio, so everything here stays dormant for them.
 *
 * The transcript still streams to the subtitles as always; this only adds
 * an audible voice over the demo's soft hum (which keeps driving the
 * audio-derived lip-sync).
 */

let pending = "";

export function demoSpeechAvailable() {
  return typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

/** Feed incremental transcript text; completed sentences are spoken as they finish. */
export function speakDemoDelta(delta) {
  if (!demoSpeechAvailable() || !delta) return;
  pending += delta;
  // Split after sentence-final punctuation; the trailing fragment waits for
  // more deltas (or the flush at response.done).
  const parts = pending.split(/(?<=[.!?…])\s+|\n+/);
  pending = parts.pop() ?? "";
  for (const s of parts) {
    if (s.trim()) _speak(s.trim());
  }
}

/** Speak whatever is left of the current response's transcript. */
export function flushDemoSpeech() {
  if (!demoSpeechAvailable()) return;
  const rest = pending.trim();
  pending = "";
  if (rest) _speak(rest);
}

/** Stop speaking immediately (interruption / close). */
export function stopDemoSpeech() {
  pending = "";
  if (!demoSpeechAvailable()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

/** Speak a whole block of text (standalone paperclip replies). */
export function speakDemoText(text) {
  if (!demoSpeechAvailable() || !text) return;
  pending = "";
  _speak(text);
}

function _speak(text) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1;
    u.pitch = 1;
    window.speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}
