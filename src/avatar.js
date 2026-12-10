import { readBodyState } from "./body-feedback.js";
// @ts-nocheck
/**
 * The avatar stage: a TalkingHead 3D avatar with real-time audio-driven
 * lip-sync (HeadAudio), plus the choreography that makes it feel present.
 *
 * How the mouth moves: the speech-to-speech backend sends raw PCM only — no
 * word timings, no visemes — so lip-sync is derived from the audio itself.
 * The s2s client's playback worklet is routed into TalkingHead's audio graph
 * (`audioAnalyzerNode → audioSpeechGainNode → reverb → speakers`), and the
 * HeadAudio worklet taps `audioSpeechGainNode`, classifying MFCC frames into
 * Oculus visemes (~50 ms behind the audio). Its `onvalue` callback writes the
 * viseme blendshapes straight into TalkingHead's morph-target state.
 *
 * Everything else — blinking, breathing, idle head sway, moods, gestures,
 * emojis — is TalkingHead's built-in animation system, steered from here.
 */

import { TalkingHead } from "@met4citizen/talkinghead";
import { AVATAR_GESTURES, performGesture } from "./gestures.js";
export { AVATAR_GESTURES } from "./gestures.js";
import { AVATAR_MOODS, AVATAR_EXPRESSIONS, AVATAR_GAZE_TARGETS, AVATAR_IDLE_STYLES } from "./avatar-control-config.js";
export { AVATAR_MOODS, AVATAR_EXPRESSIONS, AVATAR_GAZE_TARGETS, AVATAR_IDLE_STYLES } from "./avatar-control-config.js";
import { HeadAudio } from "./vendor/headaudio.min.mjs";

const HEADAUDIO_WORKLET_URL = "/vendor/headworklet.min.mjs";
const HEADAUDIO_MODEL_URL = "/vendor/model-en-mixed.bin";

export class AvatarStage {
  /** @param {HTMLElement} container */
  constructor(container) {
    this._container = container;
    /** @type {TalkingHead | null} */
    this.head = null;
    /** @type {any | null} */
    this._headaudio = null;
    /** @type {any | null} Demo lip driver (browser-spoken voice mode). */
    this._demoLips = null;
    this._captureLipSource = null;
    this._lastSpeechEnded = 0;
    this.lastGazeRequest = null;
    this.idleStyle = "attentive";
  }

  /**
   * Create the TalkingHead scene and load the avatar + lip-sync model.
   * @param {{ avatarUrl?: string, body?: "F" | "M", onprogress?: (ev: ProgressEvent) => void }} [opt]
   */
  async init(opt = {}) {
    // Lighting all zeroed: the scene is lit by TalkingHead's built-in
    // RoomEnvironment IBL, which reads better on skin than the default lights
    // (same setup as met4citizen's own realtime speech-to-speech demo).
    this.head = new TalkingHead(this._container, {
      ttsEndpoint: "N/A", // never used: speech comes from the s2s backend
      lipsyncModules: [], // never used: HeadAudio drives the visemes
      // Framing tuned by hand: close-up head-and-shoulders with ~7% headroom,
      // face centered (cameraX compensates the idle pose's slight lean). The
      // vertical FOV makes this framing hold across aspect ratios, so the same
      // values work for desktop and phones.
      cameraView: "upper", // options are: upper, full, but I haven't tested other options yet.
      cameraDistance: -1.4, // default -1.4 (highervalue=zoom in(eg: -2.4), lowervalue=zoom out (eg: -0.4))
      cameraY: 0, // default -0.15
      cameraX: 0, // default -0.18
      cameraRotateEnable: true, // default=false (setting it to default=true, enables orbit controls. click and hold down the left mouse button, then moving the mouse in a specific direction.)
      lightAmbientIntensity: 0,
      lightDirectIntensity: 0,
      lightSpotIntensity: 0,
      // modelPixelRatio is multiplied by devicePixelRatio internally — leave
      // it at 1 or retina displays get a 4x drawing buffer.
      avatarIdleEyeContact: 1, // default 0.3
      avatarSpeakingEyeContact: 1, // default 0.7
    });

    await this.head.showAvatar(
      {
        url: opt.avatarUrl ?? "/avatars/brunette.glb",
        body: opt.body ?? "F",
        avatarMood: "neutral",
      },
      opt.onprogress ?? null,
    );

    await this._initLipsync();
  }

  async _initLipsync() {
    const head = /** @type {TalkingHead} */ (this.head);
    await head.audioCtx.audioWorklet.addModule(HEADAUDIO_WORKLET_URL);
    const headaudio = new HeadAudio(head.audioCtx);
    await headaudio.loadModel(HEADAUDIO_MODEL_URL);

    // Tap the speech path for viseme detection. The audible path continues
    // through TalkingHead's own graph untouched.
    head.audioSpeechGainNode.connect(headaudio);

    // Detected visemes → morph targets, applied inside the render loop.
    // When the demo lip engine is active (browser-spoken voice mode) it owns
    // the mouth — HeadAudio's input would be silence there anyway.
    headaudio.onvalue = (key, value) => {
      if (!this._captureLipSource && this._demoLips?.active) return;
      const mt = head.mtAvatar?.[key];
      if (mt) Object.assign(mt, { newvalue: value, needsUpdate: true });
    };
    head.opt.update = (dt) => {
      headaudio.update(dt);
      if (!this._captureLipSource) this._demoLips?.update(dt);
    };

    // Utterance boundaries: after a real pause, re-engage the user — eye
    // contact plus conversational hand movement (same trick as the demo).
    headaudio.onended = () => {
      this._lastSpeechEnded = Date.now();
    };
    headaudio.onstarted = () => {
      if (Date.now() - this._lastSpeechEnded > 150) {
        head.lookAtCamera(500);
        head.speakWithHands();
      }
    };

    this._headaudio = headaudio;
  }

  /** Verified tab-audio analysis only: never connect captured audio to speakers. */
  attachCapturedLipAudio(source) {
    if (!this._headaudio || this._captureLipSource) throw new Error("Audio mouth detector not ready or already attached");
    this.head.audioSpeechGainNode.disconnect(this._headaudio);
    try {
      source.connect(this._headaudio); // HeadAudio has zero outputs: no echo path.
      this._captureLipSource = source;
      this._demoLips?._silence();
    } catch (error) {
      this.head.audioSpeechGainNode.connect(this._headaudio);
      throw error;
    }
  }

  detachCapturedLipAudio() {
    if (!this._captureLipSource) return;
    try { this._captureLipSource.disconnect(this._headaudio); } catch { /* ended source */ }
    this._captureLipSource = null;
    this.head.audioSpeechGainNode.connect(this._headaudio);
    this._headaudio.visemeActive = -1;
    this._headaudio.visemeAlphas.fill(0);
    for (const key of this._headaudio.visemeNames) this.writeViseme(key, 0);
  }

  /** The shared AudioContext everything (mic, playback, lip-sync) runs on. */
  get audioCtx() {
    return this.head?.audioCtx ?? null;
  }

  /** Where the s2s client should route the TTS playback signal. */
  get voiceSink() {
    return this.head?.audioAnalyzerNode ?? null;
  }

  /** Write one viseme morph target (used by the demo lip-sync engine). */
  writeViseme(key, value) {
    const mt = this.head?.mtAvatar?.[key];
    if (mt) Object.assign(mt, { newvalue: value, needsUpdate: true });
  }

  /** Attach the demo lip driver; while it is active it owns the mouth. */
  attachDemoLips(lips) {
    this._demoLips = lips;
  }

  /** Resume audio + animation from within a user gesture (iOS requirement). */
  resume() {
    this.head?.start();
    if (this.head && this.head.audioCtx.state === "suspended") {
      this.head.audioCtx.resume().catch(() => {});
    }
  }

  /**
   * Conversation-state choreography. Statuses come from the s2s client.
   * @param {string} status
   */
  setConversationState(status) {
    const head = this.head;
    if (!head) return;
    switch (status) {
      case "user-speaking":
        // The user started talking (this is also the barge-in moment — the
        // playback buffer was just cleared, so HeadAudio hears silence and
        // the mouth settles on its own). Give them the avatar's attention.
        head.isSpeaking = false;
        head.lookAtCamera(800);
        break;
      case "ai-speaking":
        head.isSpeaking = true;
        break;
      case "processing":
        head.isSpeaking = false;
        break;
      case "closed":
      case "error":
      case "idle":
        head.isSpeaking = false;
        head.stopGesture(300);
        break;
      default:
        head.isSpeaking = false;
    }
  }

  /** Shared by direct preview controls and backend tools. Never synthesizes speech. */
  playGesture(id, options = {}) {
    const result = performGesture(this.head, id, options);
    this.lastGestureRequest = { id, duration: options.duration ?? 2.5, mirror: options.mirror ?? false, acceptedAt: new Date().toISOString() };
    return result;
  }

  getBodyState() {
    return {
      ...readBodyState(this.head, this.lastGestureRequest),
      gaze: { lastAcceptedRequest: this.lastGazeRequest },
      idleStyle: this.idleStyle,
    };
  }

  /**
   * Execute an avatar-control tool called by the model.
   * @param {string} name @param {Record<string, unknown>} args
   * @returns {string | null} Result text for the model, or null if `name`
   *   isn't an avatar tool.
   */
  runTool(name, args) {
    if (name === "get_avatar_state") return JSON.stringify(this.getBodyState());
    const head = this.head;
    if (!head) return null;
    if (name === "set_idle_style") {
      const style = typeof args.style === "string" ? args.style : "";
      const settings = AVATAR_IDLE_STYLES[style];
      if (!settings) return `Unknown idle style: ${style}`;
      head.opt.avatarIdleEyeContact = settings.eyeContact;
      head.opt.avatarIdleHeadMove = settings.headMove;
      this.idleStyle = style;
      return `Idle motion set to ${style}.`;
    }
    if (name === "look_at") {
      const target = typeof args.target === "string" ? args.target : "";
      const duration = args.duration ?? 1.5;
      if (!AVATAR_GAZE_TARGETS.includes(target)) return `Unknown gaze target: ${target}`;
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0.5 || duration > 6) {
        return "Gaze duration must be between 0.5 and 6 seconds.";
      }
      const milliseconds = Math.round(duration * 1000);
      if (target === "camera") {
        head.lookAtCamera(milliseconds);
      } else if (target === "ahead") {
        head.lookAhead(milliseconds);
      } else {
        const rect = (head.nodeAvatar ?? this._container).getBoundingClientRect();
        const x = rect.left + rect.width * (target === "left" ? 0.18 : target === "right" ? 0.82 : 0.5);
        const y = rect.top + rect.height * (target === "up" ? 0.2 : target === "down" ? 0.8 : 0.45);
        head.lookAt(x, y, milliseconds);
      }
      this.lastGazeRequest = { target, duration, acceptedAt: new Date().toISOString() };
      return `Looking ${target} · ${duration.toFixed(1)}s.`;
    }
    if (name === "set_mood") {
      const mood = typeof args.mood === "string" ? args.mood : "";
      if (!AVATAR_MOODS.includes(mood)) return `Unknown mood: ${mood}`;
      head.setMood(mood);
      return `Mood set to ${mood}.`;
    }
    if (name === "make_hand_gesture") {
      const gesture = typeof args.gesture === "string" ? args.gesture : "";
      if (!AVATAR_GESTURES.includes(gesture)) return `Unknown gesture: ${gesture}`;
      try {
        return this.playGesture(gesture, { duration: args.duration ?? 3, mirror: args.mirror ?? false });
      } catch (error) { return error.message; }
    }
    if (name === "make_facial_expression") {
      const emoji = typeof args.emoji === "string" ? args.emoji.trim() : "";
      if (!AVATAR_EXPRESSIONS.includes(emoji)) return `Unknown expression: ${emoji || "(empty)"}`;
      head.speakEmoji(emoji);
      return `Expressing ${emoji}.`;
    }
    return null;
  }
}
