// @ts-nocheck
/**
 * Preview adaptation: speak assistant replies with the browser's built-in
 * speech synthesis when the backend announces itself as the demo stand-in
 * (`demo_voice: true` in the grant or session.created). Real backends ship
 * their own audio, so everything here stays dormant for them.
 *
 * Lip-sync: since speechSynthesis output cannot be tapped into the Web Audio
 * graph (HeadAudio derives visemes from played audio), demo mode drives the
 * mouth directly from the WORDS being spoken — a text-to-viseme timeline per
 * utterance, eased through the avatar's morph targets. The timeline starts at
 * each utterance's onstart and is re-synced at every sentence boundary.
 */

let pending = "";
let _lips = null;

export function demoSpeechAvailable() {
  return typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

// Keep the demo voice independent from a backend's speaker identifiers.
let selectedVoiceURI = "";
export function setDemoVoice(uri) { selectedVoiceURI = uri || ""; }
export function rankDemoVoices(voices) {
  const score = v => (/^en[-_]/i.test(v.lang) || v.lang === "en" ? 100 : 0)
    + (/natural|neural|premium|enhanced/i.test(v.name) ? 40 : 0)
    + (/aria|jenny|sonia|samantha|ava|serena|zira/i.test(v.name) ? 10 : 0);
  return [...voices].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
}
export function chooseDemoVoice(voices, uri = selectedVoiceURI) {
  return voices.find(v => v.voiceURI === uri) ?? rankDemoVoices(voices)[0] ?? null;
}

/** Wire the avatar-side lip driver (see DemoLips) into the speaking pipeline. */
export function setDemoLips(lips) {
  _lips = lips;
}

/** Called whenever a demo utterance actually starts (e.g. auto-screenshots). */
let _onSpeechStart = null;
export function setSpeechStartHook(fn) {
  _onSpeechStart = fn;
}

/**
 * Text-to-viseme lip driver. `setViseme(key, value)` writes one morph target
 * (avatar's HeadAudio keys: viseme_aa … viseme_CH). Call `update(dtMs)` every
 * frame; `start(text)`/`endUtterance()` bracket each spoken utterance.
 */
export class DemoLips {
  /** @param {(key: string, value: number) => void} setViseme */
  constructor(setViseme, { profileStore = null } = {}) {
    this._set = setViseme;
    this._profileStore = profileStore;
    this.active = false;
    this._frames = []; // [{ key, ms }] timeline of viseme targets
    this._clock = 0; // ms into the timeline
    this._index = 0;
    this._targets = new Map(); // key -> target value (0..1)
    this._current = new Map(); // key -> eased value
    this._startedAt = 0;
    this._estimate = 0;
    this._rate = 1; // adaptive: timeline speed multiplier
    this._baseRate = 1;
    this._wordRates = new Map();
    this._voiceKey = "";
    this._wordSamples = new Map();
    this._boundaryCapable = false;
  }

  restoreApproved() {
    this._profileError = null;
    try {
      for (const record of this._profileStore?.list(this._voiceKey) ?? []) {
        this._wordRates.set(record.word, record.rate);
        this._wordSamples.set(record.word, [...record.samples]);
      }
    } catch (error) { this._profileError = String(error); }
  }

  candidateProfiles() {
    return [...this._wordSamples].filter(([word, samples]) => samples.length >= 2 && word.length <= 64)
      .map(([word, samples]) => ({ word, samples: [...samples], rate: this._wordRates.get(word) ?? 1 }));
  }

  /** Begin animating for `text` (one utterance). */
  start(text, voiceKey = "") {
    if (voiceKey !== this._voiceKey) {
      this._wordRates.clear();
      this._wordSamples.clear();
      this._boundaryCapable = false;
      this._baseRate = 1;
      this._voiceKey = voiceKey;
      this.restoreApproved();
    }
    this._rate = this._boundaryCapable ? 1 : this._baseRate;
    this._lastBoundary = null;
    this._sawBoundary = false;
    this._paused = false;
    this._gatePosition = this._boundaryCapable ? 0 : null;
    this._gateWaitMs = 0;
    this._holding = false;
    this._adaptive = { accepted: 0, rejected: 0, gateHoldMs: 0, gateTimeouts: 0, corrections: 0 };
    this._text = text;
    this._frames = buildVisemeTimeline(text);
    this._estimate = this._frames.reduce((a, f) => a + f.ms, 0);
    this._clock = 0;
    this._index = 0;
    this._startedAt = 0;
    this.active = this._frames.length > 0;
    if (!this.active) this._silence();
  }

  /** Utterance finished: snap to rest and adapt the rate to real speech. */
  endUtterance() {
    if (!this._sawBoundary && (this._text.match(/\S+/g)?.length ?? 0) >= 3 && this._startedAt && this._estimate > 0) {
      const actual = Date.now() - this._startedAt;
      if (actual > 200) {
        this._baseRate = Math.min(1.8, Math.max(0.6, this._estimate / actual));
        this._rate = this._baseRate;
      }
    }
    this.active = false;
    this._frames = [];
    this._silence();
  }

  /** Diagnostic only: positive drift means animation is ahead of this boundary. */
  boundaryDriftMs(charIndex) {
    if (!this._text || !Number.isInteger(charIndex) || charIndex < 0 || charIndex >= this._text.length) return null;
    const expected = buildVisemeTimeline(this._text.slice(0, charIndex)).reduce((sum, f) => sum + f.ms, 0);
    const actual = this._frames.slice(0, this._index).reduce((sum, f) => sum + f.ms, 0) + this._clock;
    return Math.round(actual - expected);
  }

  /** Re-anchor to an actual browser word boundary, when supported. */
  syncBoundary(charIndex, receivedAt = performance.now()) {
    if (!this._text || !Number.isInteger(charIndex) || charIndex < 0 || charIndex >= this._text.length) return;
    const previous = this._lastBoundary;
    // Ignore duplicate/backward offsets and event batches. Never learn from a
    // pause across punctuation or from the trailing silence of onend.
    if (previous && (charIndex <= previous.charIndex || receivedAt < previous.at)) return;
    // Accept actual token starts only, not offsets into a word.
    if (!/^[a-z]/i.test(this._text.slice(charIndex)) || (charIndex > 0 && /[a-z']/i.test(this._text[charIndex - 1]))) return;
    this._sawBoundary = true;
    this._boundaryCapable = true;
    this._adaptive.corrections++;
    if (previous) {
      const segment = this._text.slice(previous.charIndex, charIndex);
      const actualMs = receivedAt - previous.at;
      const predictedMs = buildVisemeTimeline(segment).reduce((sum, f) => sum + f.ms, 0);
      const word = segment.trim().toLowerCase();
      if (/^[a-z]+(?:'[a-z]+)*$/.test(word) && actualMs >= 70 && actualMs <= 1800 && predictedMs > 0) {
        const observed = predictedMs / actualMs;
        const samples = this._wordSamples.get(word) ?? [];
        const sorted = [...samples].sort((a, b) => a - b);
        const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : observed;
        if (observed >= 0.65 && observed <= 1.55 &&
            (samples.length < 3 || Math.abs(observed - median) <= median * 0.35)) {
          samples.push(observed);
          if (samples.length > 5) samples.shift();
          this._wordSamples.set(word, samples);
          const ordered = [...samples].sort((a, b) => a - b);
          const middle = Math.floor(ordered.length / 2);
          const robust = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
          // Require repeat evidence. Blend confidence gradually; never transfer
          // a word's timing to an unrelated word or abruptly change its speed.
          const confidence = samples.length < 2 ? 0 : Math.min(0.75, samples.length / 8);
          const target = 1 + (robust - 1) * confidence;
          const old = this._wordRates.get(word) ?? 1;
          this._wordRates.set(word, Math.max(old - 0.08, Math.min(old + 0.08, target)));
          this._adaptive.accepted++;
          if (this._wordSamples.size > 256) {
            const oldest = this._wordSamples.keys().next().value;
            this._wordSamples.delete(oldest);
            this._wordRates.delete(oldest);
          }
        } else this._adaptive.rejected++;
      } else this._adaptive.rejected++;
    }
    this._lastBoundary = { charIndex, at: receivedAt };
    const nextWord = /^[a-z]+(?:'[a-z]+)*/i.exec(this._text.slice(charIndex))?.[0].toLowerCase();
    this._rate = this._wordRates.get(nextWord) ?? 1;
    const elapsed = buildVisemeTimeline(this._text.slice(0, charIndex)).reduce((sum, f) => sum + f.ms, 0);
    this._index = 0;
    this._clock = elapsed;
    while (this._index < this._frames.length && this._clock >= this._frames[this._index].ms) {
      this._clock -= this._frames[this._index++].ms;
    }
    this.active = this._index < this._frames.length;
    const nextMatch = /[a-z]+(?:'[a-z]+)*/gi;
    nextMatch.lastIndex = charIndex;
    nextMatch.exec(this._text);
    const following = nextMatch.exec(this._text);
    this._gatePosition = following
      ? buildVisemeTimeline(this._text.slice(0, following.index)).reduce((sum, f) => sum + f.ms, 0)
      : null;
    this._gateWaitMs = 0;
    this._holding = false;
  }

  pause() { this._paused = true; this._lastBoundary = null; }
  resume() { this._paused = false; this._lastBoundary = null; }
  timingSummary() { return { ...this._adaptive, learnedWords: this._wordSamples.size }; }

  /** Cut everything (interruption / close). */
  stop() {
    this.active = false;
    this._frames = [];
    this._rate = 1;
    this._baseRate = 1;
    this._wordRates.clear();
    this._wordSamples.clear();
    this._voiceKey = ""; // Next utterance restores approved timing, never unapproved history.
    this._boundaryCapable = false;
    this._gatePosition = null;
    this._holding = false;
    this._paused = false;
    this._lastBoundary = null;
    this._silence();
  }

  /** @param {number} dtMs frame delta */
  update(dtMs) {
    if (this.active) {
      if (!this._startedAt) this._startedAt = Date.now();
      let advanceMs = this._paused ? 0 : dtMs * this._rate;
      this._holding = false;
      if (!this._paused && this._gatePosition !== null) {
        const position = this._frames.slice(0, this._index).reduce((sum, f) => sum + f.ms, 0) + this._clock;
        const remaining = Math.max(0, this._gatePosition - position);
        if (advanceMs >= remaining) {
          const waitMs = Math.max(0, dtMs - remaining / this._rate);
          const allowance = Math.max(0, 240 - this._gateWaitMs);
          const heldMs = Math.min(waitMs, allowance);
          this._gateWaitMs += heldMs;
          this._adaptive.gateHoldMs += heldMs;
          advanceMs = remaining + Math.max(0, waitMs - heldMs) * this._rate;
          this._holding = this._gateWaitMs < 240;
          if (!this._holding) {
            this._gatePosition = null;
            this._adaptive.gateTimeouts++;
          }
        }
      }
      this._clock += advanceMs;
      // Advance to the frame under the clock.
      while (this._index < this._frames.length && this._clock >= this._frames[this._index].ms) {
        this._clock -= this._frames[this._index].ms;
        this._index++;
      }
      this._targets.clear();
      if (this._index < this._frames.length) {
        const key = this._frames[this._index].key;
        if (key && !this._holding && !this._paused) this._targets.set(key, 1);
      } else {
        this.active = false;
      }
    }
    // Ease every known morph toward its target (HeadAudio-style), write out.
    const keys = new Set([...this._targets.keys(), ...this._current.keys()]);
    for (const key of keys) {
      const target = this._targets.get(key) ?? 0;
      const cur = this._current.get(key) ?? 0;
      // Simple linear ease toward target (rise fast, fall slower).
      // A closed-lip consonant must not retain an overlapping open vowel.
      const closingLips = this._targets.has("viseme_PP");
      const riseMs = key === "viseme_PP" ? 25 : 40;
      const fallMs = closingLips ? 25 : 65;
      const step = target > cur ? Math.min(target - cur, dtMs / riseMs) : Math.max(target - cur, -dtMs / fallMs);
      const value = cur + step;
      this._current.set(key, value);
      if (value > 0.001 || cur > 0.001) this._set(key, value);
      if (value <= 0.001 && target === 0) this._current.delete(key);
    }
  }

  _silence() {
    for (const key of [...this._current.keys()]) {
      this._current.set(key, 0);
      this._set(key, 0);
    }
    this._current.clear();
    this._targets.clear();
    this._startedAt = 0;
  }
}

// English ARPAbet pronunciations, loaded locally; no audio leaves the browser.
let pronunciations = Object.create(null);
export function setPronunciationDictionary(dictionary) {
  pronunciations = dictionary && typeof dictionary === "object" ? dictionary : Object.create(null);
}
export async function loadPronunciationDictionary() {
  try {
    const response = await fetch("vendor/cmudict.json", { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`dictionary HTTP ${response.status}`);
    setPronunciationDictionary(await response.json());
    return true;
  } catch (error) {
    console.warn("Pronunciation dictionary unavailable; using spelling fallback", error);
    return false;
  }
}
const PHONEMES = {
  AA: "aa", AE: "aa", AH: "aa", AO: "O", AW: "aa", AY: "aa",
  EH: "E", ER: "RR", EY: "E", IH: "I", IY: "I", OW: "O", OY: "O", UH: "U", UW: "U",
  B: "PP", P: "PP", M: "PP", F: "FF", V: "FF", TH: "TH", DH: "TH",
  T: "DD", D: "DD", N: "nn", NG: "nn", K: "kk", G: "kk",
  S: "SS", Z: "SS", SH: "CH", ZH: "CH", CH: "CH", JH: "CH",
  L: "DD", R: "RR", W: "U", Y: "I", HH: "aa",
};
const DIPHTHONGS = { AW: ["aa", "U"], AY: ["aa", "I"], EY: ["E", "I"], OW: ["O", "U"], OY: ["O", "I"] };
export function pronunciationFrames(word) {
  const raw = Object.hasOwn(pronunciations, word.toLowerCase()) ? pronunciations[word.toLowerCase()] : null;
  if (typeof raw !== "string") return null;
  const frames = [];
  for (const phone of raw.split("#")[0].trim().split(/\s+/)) {
    const sound = phone.replace(/[012]/g, "");
    const shape = PHONEMES[sound];
    if (!shape) return null;
    const vowel = /^[AEIOU]/.test(sound);
    const duration = vowel ? (/1/.test(phone) ? 115 : 85) : shape === "PP" ? 70 : 50;
    const sequence = DIPHTHONGS[sound] ?? [shape];
    for (const key of sequence) frames.push({ key: `viseme_${key}`, ms: duration / sequence.length });
  }
  return frames;
}

// ── Grapheme → viseme mapping (Oculus set, same keys HeadAudio emits) ──────
const VOWELS = {
  a: "viseme_aa", e: "viseme_E", i: "viseme_I", y: "viseme_I",
  o: "viseme_O", u: "viseme_U",
};
const CONSONANTS = {
  b: "viseme_PP", m: "viseme_PP", p: "viseme_PP",
  f: "viseme_FF", v: "viseme_FF",
  s: "viseme_SS", z: "viseme_SS", x: "viseme_SS",
  c: "viseme_SS", // default 'c' — close enough without a phonetic pass
  t: "viseme_DD", d: "viseme_DD", n: "viseme_nn", l: "viseme_RR",
  r: "viseme_RR", k: "viseme_kk", g: "viseme_kk", q: "viseme_kk",
  h: "viseme_aa", w: "viseme_U", j: "viseme_CH",
};
const DIGRAPHS = [
  ["th", "viseme_TH"], ["sh", "viseme_CH"], ["ch", "viseme_CH"],
  ["oo", "viseme_U"], ["ee", "viseme_E"], ["ea", "viseme_E"],
  ["ou", "viseme_U"], ["ai", "viseme_E"], ["ay", "viseme_E"],
  ["ph", "viseme_FF"], ["ng", "viseme_nn"],
];

/**
 * Ordered English spelling-to-mouth approximation, NOT a phoneme recognizer.
 * Preserve visible consonants instead of collapsing a syllable to its vowel.
 */
export function buildVisemeTimeline(text) {
  const frames = [];
  const words = String(text ?? "").match(/[a-z]+(?:'[a-z]+)*|[,.!?;:]+/gi) ?? [];
  for (const token of words) {
    if (/^[,.!?;:]/.test(token)) {
      frames.push({ key: null, ms: /[.!?]/.test(token) ? 150 : 85 });
      continue;
    }
    const word = token.toLowerCase();
    const phones = pronunciationFrames(word);
    if (phones) {
      frames.push(...phones, { key: null, ms: 35 });
      continue;
    }
    for (let i = 0; i < word.length;) {
      const ch = word[i];
      if (ch === "'") { i++; continue; }
      const pair = word.slice(i, i + 2);
      // Common silent letters. These are limited spelling rules, not a lexicon.
      if ((i === 0 && /^(kn|gn|wr)$/.test(pair)) ||
          (ch === "e" && i === word.length - 1 && word.length > 3 && !/le$/.test(word))) {
        i++; continue;
      }
      const digraph = DIGRAPHS.find(([letters]) => letters === pair);
      let key;
      let ms;
      if (digraph) {
        key = digraph[1];
        ms = /[aeiou]/.test(pair[0]) ? 105 : 65;
        i += 2;
      } else {
        key = VOWELS[ch] ?? CONSONANTS[ch];
        if (ch === "c") key = /[eiy]/.test(word[i + 1] ?? " ") ? "viseme_SS" : "viseme_kk";
        ms = ch in VOWELS ? 95 : key === "viseme_PP" ? 75 : 50;
        // A doubled consonant is one sustained articulation, not two closures.
        if (!(ch in VOWELS) && word[i + 1] === ch) { ms += 15; i++; }
        i++;
      }
      if (key) frames.push({ key, ms });
    }
    frames.push({ key: null, ms: 35 });
  }
  return frames;
}

// ── Speaking pipeline ─────────────────────────────────────────────────────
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
  _lips?.stop();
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

let utteranceSequence = 0;
function speechTrace(data) {
  try { globalThis.__gemmaTrace?.("demo-speech-timing", data); } catch { /* diagnostics must not affect speech */ }
}

function _speak(text) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    const voice = chooseDemoVoice(window.speechSynthesis.getVoices());
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = 1;
    u.pitch = 1;
    const id = ++utteranceSequence;
    let startedAt = null;
    let boundaryCount = 0;
    let pauseCount = 0;
    const samples = []; // bounded; metadata only, never utterance text or audio
    let finished = false;
    const report = (phase, extra = {}) => speechTrace({
      id, phase, voice: voice?.name ?? "browser-default", lang: voice?.lang ?? "",
      characters: text.length, ...extra,
    });
    const finish = (phase, extra = {}) => {
      if (finished) return;
      finished = true;
      report(phase, {
        durationMs: startedAt === null ? null : Math.round(performance.now() - startedAt),
        boundaryCount, pauseCount, samples, adaptive: _lips?.timingSummary() ?? null, ...extra,
      });
    };
    // The lip timeline is bracketed by the utterance's real boundaries, so
    // the mouth follows THIS sentence even when the queue is busy.
    u.onstart = () => {
      startedAt = performance.now();
      report("start");
      _lips?.start(text, voice?.voiceURI ?? "browser-default");
      try {
        _onSpeechStart?.();
      } catch {
        /* ignore */
      }
    };
    u.onboundary = event => {
      if (event.name !== "word") return;
      boundaryCount++;
      if (samples.length < 64) samples.push({
        charIndex: event.charIndex,
        engineElapsedRaw: Number.isFinite(event.elapsedTime) ? event.elapsedTime : null,
        receivedMs: startedAt === null ? null : Math.round(performance.now() - startedAt),
        driftMs: _lips?.boundaryDriftMs(event.charIndex) ?? null,
        animationRate: _lips?._rate ?? null,
      });
      _lips?.syncBoundary(event.charIndex, performance.now());
    };
    u.onpause = () => { pauseCount++; _lips?.pause(); };
    u.onresume = () => _lips?.resume();
    u.onend = () => { finish("end"); _lips?.endUtterance(); };
    u.onerror = event => { finish("error", { error: String(event.error ?? "unknown") }); _lips?.endUtterance(); };
    window.speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}
