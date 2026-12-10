// @ts-nocheck
/**
 * App wiring: the avatar stage + the speech-to-speech session.
 *
 * A session is one tap away: tap the button → mic → same-origin `/api/session`
 * handshake → WebSocket to the granted compute → talk. The avatar carries all
 * conversational state (listening, thinking, speaking) with its body; the
 * caption under it is a quiet machine-voice echo of the same state.
 */

/** @typedef {any} HTMLElement */
/** @typedef {any} HTMLButtonElement */
/** @typedef {any} HTMLInputElement */
/** @typedef {any} HTMLDialogElement */
/** @typedef {any} HTMLSelectElement */
/** @typedef {any} HTMLTextAreaElement */
/** @typedef {any} AudioContext */

import { S2sWsRealtimeClient } from "./s2s/s2s-ws-client.js";
import { createSingleFlight } from "./single-flight.js";
import { mountGestureControls } from "./gestures.js";
import { TabAudioExperiment } from "./tab-audio-experiment.js";
import { MicrophoneMuteControl } from "./microphone-mute.js";
import { LipProfileStore } from "./lip-profile-store.js";
import { AvatarStage, AVATAR_MOODS, AVATAR_EXPRESSIONS, AVATAR_GESTURES, AVATAR_GAZE_TARGETS, AVATAR_IDLE_STYLES } from "./avatar.js";
import { PointerAttention } from "./attention.js";
import { DemoLips, setDemoLips, setSpeechStartHook, setDemoVoice, rankDemoVoices, chooseDemoVoice, loadPronunciationDictionary } from "./demo-voice.js";
import { TranscriptHistory, mountTranscriptPanel } from "./transcript-history.js";

const VOICES = [
  "Aiden",
  "Ryan",
  "Dylan",
  "Eric",
  "Ono_Anna",
  "Serena",
  "Sohee",
  "Uncle_Fu",
  "Vivian",
];
const DEFAULT_VOICE = "Ono_Anna";

const DEFAULT_INSTRUCTIONS = [
  "You are a friendly voice assistant with a visible, human-like 3D avatar: the user",
  "sees you as a person on their screen. This is a spoken conversation: keep replies",
  "short, natural and warm, never list-like.",
  "You can control your avatar with tools: set_mood changes its overall mood,",
  "set_idle_style adjusts idle eye contact and head motion, look_at directs head and eyes,",
  "make_hand_gesture plays a named pose/gesture, and make_facial_expression makes a brief",
  "expression from a face emoji. Choose these naturally and sparingly to support what you say;",
  "do not imply that an animation is a feeling or perception.",
  "Use get_avatar_state for current engine body feedback. A gesture request is not proof",
  "of visible movement. This tool does not supply visual or audio perception; never",
  "claim to see or hear a gesture from runtime status alone. Report limitations honestly when asked.",
].join(" ");

const STORAGE_KEYS = {
  voice: "avatar.voice",
  instructions: "avatar.instructions",
  directUrl: "avatar.directUrl",
  subtitles: "avatar.subtitles",
  pointerAttention: "avatar.pointerAttention",
};

/** Function tools declared to the backend: the model plays the avatar. */
/** @type {import("./s2s/s2s-ws-client.js").ToolDef[]} */
const TOOL_DEFS = [
  {
    type: /** @type {"function"} */ ("function"),
    name: "get_avatar_state",
    description: "Read engine readiness, active gesture flags, last gaze/gesture requests, idle style and framing. This is runtime state, not visual/audio perception; inactivity does not prove completion.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: /** @type {"function"} */ ("function"),
    name: "set_mood",
    description: "Change your avatar's overall mood/emotional state.",
    parameters: {
      type: "object",
      properties: {
        mood: { type: "string", enum: AVATAR_MOODS, description: "Mood name." },
      },
      required: ["mood"],
    },
  },
  {
    type: /** @type {"function"} */ ("function"),
    name: "set_idle_style",
    description: "Adjust the avatar's ongoing idle eye contact and head movement. Applies to subsequent idle animation cycles.",
    parameters: {
      type: "object",
      properties: {
        style: { type: "string", enum: Object.keys(AVATAR_IDLE_STYLES), description: "Idle movement preset." },
      },
      required: ["style"],
    },
  },
  {
    type: /** @type {"function"} */ ("function"),
    name: "look_at",
    description: "Direct the avatar's head and eyes toward a named target for a short time.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", enum: AVATAR_GAZE_TARGETS, description: "Look target relative to the avatar panel." },
        duration: { type: "number", minimum: 0.5, maximum: 6, description: "Duration in seconds (default 1.5)." },
      },
      required: ["target"],
    },
  },
  {
    type: /** @type {"function"} */ ("function"),
    name: "make_hand_gesture",
    description: "Make a named pose or gesture with your avatar.",
    parameters: {
      type: "object",
      properties: {
        gesture: { type: "string", enum: AVATAR_GESTURES, description: "Gesture name; nod/shake move the head, others pose hands." },
        duration: { type: "number", minimum: 1, maximum: 6, description: "Duration in seconds (default 3)." },
        mirror: { type: "boolean", description: "Mirror a hand gesture (default false)." },
      },
      required: ["gesture"],
    },
  },
  {
    type: /** @type {"function"} */ ("function"),
    name: "make_facial_expression",
    description: "Make a quick facial expression with your avatar, given as a single face emoji (e.g. 😊, 😮, 🤔).",
    parameters: {
      type: "object",
      properties: {
        emoji: { type: "string", enum: AVATAR_EXPRESSIONS, description: "A supported face emoji." },
      },
      required: ["emoji"],
    },
  },
];

// ── DOM ──────────────────────────────────────────────────────────────────
/** @param {string} sel */
const $ = (sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const stageNode = $("#stage");
const mainBtn = /** @type {HTMLButtonElement} */ ($("#main-btn"));
const mainBtnLabel = $("#main-btn-label");
const attachBtn = /** @type {HTMLButtonElement} */ ($("#attach-btn"));
const muteBtn = /** @type {HTMLButtonElement} */ ($("#mute-btn"));
const uploadInput = /** @type {HTMLInputElement} */ ($("#upload-input"));
const promptForm = /** @type {HTMLFormElement} */ ($("#prompt-form"));
const promptInput = /** @type {HTMLTextAreaElement} */ ($("#prompt-input"));
const promptSend = /** @type {HTMLButtonElement} */ ($("#prompt-send"));
const caption = $("#caption");
const subtitles = $("#subtitles");
const loading = $("#loading");
const settingsBtn = /** @type {HTMLButtonElement} */ ($("#settings-btn"));
const shotBtn = /** @type {HTMLButtonElement} */ ($("#shot-btn"));
const settingsDialog = /** @type {HTMLDialogElement} */ ($("#settings"));
const inputVoice = /** @type {HTMLSelectElement} */ ($("#voice"));
const inputInstructions = /** @type {HTMLTextAreaElement} */ ($("#instructions"));
const inputDirectUrl = /** @type {HTMLInputElement} */ ($("#direct-url"));
const inputSubtitles = /** @type {HTMLInputElement} */ ($("#subtitles-toggle"));
const inputPointerAttention = /** @type {HTMLInputElement} */ ($("#pointer-attention-toggle"));
const directUrlRow = $("#direct-url-row");
const inputLb = /** @type {HTMLInputElement} */ ($("#lb-toggle"));
const lbRow = $("#lb-row");

// ── Flight recorder ───────────────────────────────────────────────────────
// Ship client-side events to the server log (fire-and-forget over the same
// relative-URL channel as every other working request), so proxied-preview
// failures are diagnosable from the server side.
function trace(tag, data = {}) {
  try {
    const entry = { t: new Date().toISOString().slice(11, 23), tag, ...data };
    console.log("[trace]", tag, data);
    fetch("api/trace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    }).catch(() => {});
  } catch {
    // tracing must never break the app
  }
}
globalThis.__gemmaTrace = trace;
window.addEventListener("error", (e) =>
  trace("window-error", { msg: String(e.message), src: String(e.filename || ""), line: e.lineno }));
window.addEventListener("unhandledrejection", (e) =>
  trace("unhandled-rejection", { msg: String(e.reason) }));
trace("boot", { href: location.href, origin: location.origin, ua: navigator.userAgent.slice(0, 120) });

// ── State ────────────────────────────────────────────────────────────────
const stage = new AvatarStage(stageNode);
/** @type {S2sWsRealtimeClient | null} */
let client = null;
const runSessionStart = createSingleFlight();
const microphoneMute = new MicrophoneMuteControl(muteBtn, () => client);
let subtitleTimer = 0;

// ── Conversation history ─────────────────────────────────────────────────
// Bounded, local-only record of what was said (see transcript-history.js).
// Session scrollback is always on; storage persistence is opt-in. Published
// on globalThis so the standalone-upload path (extracted by tests) can record
// its reply without importing anything: same pattern as __gemmaTrace.
const transcriptHistory = new TranscriptHistory(localStorage);
transcriptHistory.hydrate();
globalThis.__gemmaHistory = transcriptHistory;
/** @type {{ lb: boolean, allowDirect: boolean, demo?: boolean }} */
let config = { lb: false, allowDirect: true, demo: false };

function loadSettings() {
  return {
    voice: localStorage.getItem(STORAGE_KEYS.voice) || DEFAULT_VOICE,
    instructions: localStorage.getItem(STORAGE_KEYS.instructions) || "",
    directUrl:
      localStorage.getItem(STORAGE_KEYS.directUrl) ||
      "ws://localhost:8765/v1/realtime",
    subtitles: localStorage.getItem(STORAGE_KEYS.subtitles) !== "0",
    // Default ON: the idle avatar follows the pointer and reaches on tap.
    pointerAttention: localStorage.getItem(STORAGE_KEYS.pointerAttention) !== "0",
  };
}
let settings = loadSettings();
// Apply the persisted pointer-attention choice before any input arrives.
stage.setPointerAttentionEnabled(settings.pointerAttention);

function saveSettings() {
  localStorage.setItem(STORAGE_KEYS.voice, settings.voice);
  localStorage.setItem(STORAGE_KEYS.instructions, settings.instructions);
  localStorage.setItem(STORAGE_KEYS.directUrl, settings.directUrl);
  localStorage.setItem(STORAGE_KEYS.subtitles, settings.subtitles ? "1" : "0");
  localStorage.setItem(STORAGE_KEYS.pointerAttention, settings.pointerAttention ? "1" : "0");
}

/** Persona + whatever extra guidance the user typed in Settings. */
function effectiveInstructions() {
  const extra = settings.instructions.trim();
  return extra ? `${DEFAULT_INSTRUCTIONS}\n\nAdditional instructions from the user:\n${extra}` : DEFAULT_INSTRUCTIONS;
}

// ── Captions / subtitles ─────────────────────────────────────────────────
/** @param {string} text @param {""|"live"|"error"} [kind] */
function setCaption(text, kind = "") {
  caption.textContent = text;
  caption.className = kind;
}

/** @param {string} text */
function showSubtitles(text) {
  if (!settings.subtitles) return;
  clearTimeout(subtitleTimer);
  subtitles.textContent = text;
  subtitles.classList.add("visible");
}

function fadeSubtitles(delayMs = 2600) {
  clearTimeout(subtitleTimer);
  subtitleTimer = window.setTimeout(() => subtitles.classList.remove("visible"), delayMs);
}

/** @param {File} file */
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const out = String(reader.result || "");
      const base64 = out.includes(",") ? out.slice(out.indexOf(",") + 1) : out;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("file read failed"));
    reader.readAsDataURL(file);
  });
}


// Text-like extensions the local backend reads as plain text. Keep in sync with
// `text_exts` in local_s2s_launcher.py (which already supports these uploads).
const TEXT_UPLOAD_EXTS = new Set([
  ".txt", ".md", ".py", ".js", ".ts", ".tsx", ".jsx",
  ".json", ".yaml", ".yml", ".csv", ".html", ".css", ".sh",
]);

// Per-kind upload caps in bytes. Evidence, not habit: the WebSocket stack
// used to close uploads around 12 MB raw (Bun's default 16 MiB message cap,
// now lifted to 128 MiB server-side), and base64 inflates 4/3 in the tab —
// these keep every browser-side payload well under the stack ceiling and
// bound memory. Backends truncate text at 16,000 chars anyway, so a huge
// text file buys nothing.
const UPLOAD_LIMITS = Object.freeze({
  text: 1 * 1024 * 1024,
  image: 25 * 1024 * 1024,
  video: 64 * 1024 * 1024,
});

/**
 * Classify an upload the same way the backend does: image/video by MIME,
 * text by MIME (`text/*`) or by file extension (browsers often report no MIME
 * for .md, .py, .json, …).
 * @param {File} file
 * @returns {"image" | "video" | "text" | null}
 */
function uploadKind(file) {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  const dot = file.name.lastIndexOf(".");
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
  if (mime.startsWith("text/") || TEXT_UPLOAD_EXTS.has(ext)) return "text";
  return null;
}

/** @param {File} file */
async function analyzeUpload(file) {
  const kind = uploadKind(file);
  if (!kind) {
    setCaption("ONLY IMAGE, VIDEO, OR TEXT FILES ARE SUPPORTED", "error");
    return;
  }
  // Reject oversized files before reading a single byte into the tab.
  const limit = UPLOAD_LIMITS[kind];
  if (typeof file.size === "number" && file.size > limit) {
    setCaption(`FILE TOO LARGE — MAX ${limit / 1048576} MB`, "error");
    return;
  }
  // When the browser reports no MIME type for a text-like extension, send
  // text/plain so the backend (or any direct server) treats it as text.
  const mime = file.type || (kind === "text" ? "text/plain" : "application/octet-stream");

  const live = client && client.status !== "closed" && client.status !== "error";
  attachBtn.disabled = true;

  try {
    const base64 = await readFileAsBase64(file);
    if (live) {
      client.sendUserFile(base64, file.name, mime);
      client.requestResponse();
      return;
    }
    // No live session: analyze the file standalone over plain HTTP — the
    // conversation-style paperclip. Backends without this endpoint (e.g. a
    // local copy without a session) fall back to the classic guidance below.
    const resp = await fetch("api/analyze-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, mime_type: mime, file_data: base64 }),
    });
    if (resp.ok) {
      const json = await resp.json().catch(() => null);
      const reply = json?.reply ?? "";
      if (reply) {
        // Legacy backends that answer inline: subtitles only — never spoken
        // (zero-filler rule applies everywhere).
        setCaption("FILE READ — RESPONSE IN SUBTITLES", "live");
        showSubtitles(reply);
        fadeSubtitles(14000);
        // Recorded for the local history panel (globalThis pattern keeps this
        // extracted block import-free for the upload-gate tests).
        globalThis.__gemmaHistory?.append("assistant", reply);
        return;
      }
      if (json?.received) {
        // Zero-filler relay: the handler's own reply will speak shortly.
        setCaption("FILE RECEIVED — HANDLER WILL RESPOND", "live");
        return;
      }
    }
    setCaption("START TALKING FIRST, THEN ATTACH A FILE", "error");
  } catch (err) {
    console.error("upload analysis failed", err);
    setCaption("UPLOAD FAILED, TRY ANOTHER FILE", "error");
  } finally {
    attachBtn.disabled = false;
  }
}

// ── Button ───────────────────────────────────────────────────────────────
/** @type {"start" | "join" | "stop" | "busy"} */
let mainAction = "start";

/** @param {"start" | "join" | "stop" | "busy"} action @param {string} label */
function setMainButton(action, label) {
  mainAction = action;
  mainBtnLabel.textContent = label;
  mainBtn.disabled = action === "busy";
  mainBtn.classList.toggle("live", action === "stop");
  muteBtn.hidden = action !== "stop";
}

// ── Status handling ──────────────────────────────────────────────────────
/** @type {Record<string, string>} */
const CAPTIONS = {
  idle: "TAP TO TALK",
  "creating-session": "REQUESTING A SLOT…",
  queued: "WAITING IN LINE…",
  "your-turn": "YOUR TURN, TAP TO JOIN",
  connecting: "CONNECTING…",
  connected: "GO AHEAD, I'M LISTENING",
  "user-speaking": "LISTENING",
  processing: "THINKING…",
  "ai-speaking": "SPEAKING",
  closed: "TAP TO TALK",
  error: "SOMETHING BROKE, TAP TO RETRY",
};

/** @param {string} status */
function onStatus(status) {
  stage.setConversationState(status);
  setCaption(CAPTIONS[status] ?? status, status === "error" ? "error" : status === "idle" || status === "closed" ? "" : "live");

  switch (status) {
    case "idle":
    case "closed":
      setMainButton("start", "Start talking");
      break;
    case "error":
      setMainButton("start", "Retry");
      break;
    case "creating-session":
    case "connecting":
      setMainButton("busy", "Connecting…");
      break;
    case "queued":
      setMainButton("stop", "Leave queue");
      break;
    case "your-turn":
      setMainButton("join", "Join now");
      break;
    default:
      // connected / user-speaking / processing / ai-speaking
      setMainButton("stop", "End conversation");
      break;
  }

  if (status === "user-speaking") {
    subtitles.classList.remove("visible");
  }
}

// ── Tool executor ────────────────────────────────────────────────────────
/** @param {string} name @param {string} argsJson @param {string} callId */
function runTool(name, argsJson, callId) {
  if (!client) return;
  /** @type {Record<string, unknown>} */
  let args = {};
  try {
    args = JSON.parse(argsJson || "{}");
  } catch {
    // keep {}
  }
  const result = stage.runTool(name, args) ?? `Unknown tool: ${name}`;
  client.sendToolOutput(callId, result);
  // The turn continues after a tool call only when we ask for the follow-up.
  client.requestResponse();
}

// ── Session lifecycle ────────────────────────────────────────────────────
function startSession() {
  // Share the entire permission + handshake attempt. The main button is
  // disabled immediately, and a typed prompt can await the same attempt
  // instead of creating a second microphone stream or backend session.
  return runSessionStart(async () => {
    if (client && client.status !== "closed" && client.status !== "error") return;
    setMainButton("busy", "Requesting microphone…");
    setCaption("REQUESTING MICROPHONE…", "live");
    try {
      await startSessionAttempt();
    } catch (error) {
      console.error("session startup failed:", error);
      setCaption("COULD NOT CONNECT, TAP TO RETRY", "error");
    } finally {
      if ((!client || client.status === "closed" || client.status === "error") && mainAction === "busy") {
        setMainButton("start", "Start talking");
      }
    }
  });
}

async function startSessionAttempt() {
  // Everything audible hangs off the avatar's AudioContext; resume it inside
  // the tap gesture or iOS keeps it suspended (silent).
  stage.resume();

  let micStream;
  if (new URLSearchParams(location.search).has("fakemic")) {
    // Dev/testing hook: a silent synthetic mic, so the session can be driven
    // end-to-end (handshake, WS, TTS playback, lip-sync) without a real mic
    // or a native permission prompt.
    const ctx = /** @type {AudioContext} */ (stage.audioCtx);
    micStream = ctx.createMediaStreamDestination().stream;
  } else {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      // Mic unavailable (denied permission or an embedded preview without mic
      // access): fall back to a silent synthetic stream so the session can
      // still run — same trick as the ?fakemic dev hook above.
      const ctx = /** @type {AudioContext} */ (stage.audioCtx);
      if (!ctx) {
        setCaption("AVATAR AUDIO NOT READY YET, TAP TO RETRY", "error");
        return;
      }
      micStream = ctx.createMediaStreamDestination().stream;
      setCaption("MIC UNAVAILABLE — USING SILENT DEMO MIC", "live");
    }
  }

  const audioCtx = stage.audioCtx;
  const voiceSink = stage.voiceSink;
  if (!audioCtx || !voiceSink) return;

  const c = new S2sWsRealtimeClient({
    ...(config.lb ? { sessionUrl: "api/session" } : { directUrl: settings.directUrl }),
    voice: settings.voice,
    instructions: effectiveInstructions(),
    micStream,
    audioContext: audioCtx,
    outputNode: voiceSink,
    workletBaseUrl: "/worklets/",
    tools: TOOL_DEFS,
  });
  client = c;

  trace("start-session", { mode: config.lb ? "proxy" : "direct" });
  c.addEventListener("session", (e) =>
    trace("grant", { info: /** @type {CustomEvent} */ (e).detail.info }));
  c.addEventListener("server-error", (e) =>
    trace("server-error", { error: String(/** @type {CustomEvent} */ (e).detail.error) }));

  c.addEventListener("status", (e) => {
    const status = /** @type {CustomEvent} */ (e).detail.status;
    onStatus(status);
    if (status === "closed" || status === "error") {
      tabAudioExperiment.stop();
      microphoneMute.reset();
      // A normal server-side close does not emit the separate `error` event.
      // Tear down its mic tracks as well, but don't recurse when endSession()
      // itself is the code that closed this client.
      if (status === "closed" && client === c) void endSession(true);
    }
  });

  c.addEventListener("queue", (e) => {
    const { position } = /** @type {CustomEvent} */ (e).detail;
    setCaption(position > 0 ? `#${position} IN LINE…` : "ALMOST THERE…", "live");
  });

  c.addEventListener("transcript", (e) => {
    const { role, text, partial } = /** @type {CustomEvent} */ (e).detail;
    if (role === "assistant" && text) showSubtitles(text);
    // History records only FINAL user transcripts (partial deltas are the
    // same utterance re-sent cumulatively). Assistant text is captured once,
    // consolidated, on response-finished below.
    if (role === "user" && text && !partial) transcriptHistory.append("user", text);
  });

  c.addEventListener("response-finished", (e) => {
    const { status, audible, transcript } = /** @type {CustomEvent} */ (e).detail;
    fadeSubtitles();
    // Keep what the listener actually heard: a completed reply, or a barge-in
    // that played before cancellation. A speculative response that never
    // sounded is not part of the conversation.
    if (transcript && (status === "completed" || audible)) {
      transcriptHistory.append("assistant", transcript);
    }
  });

  // Visual-only receipt for relayed messages (zero filler: nothing spoken).
  c.addEventListener("server-event", (e) => {
    if (/** @type {CustomEvent} */ (e).detail?.type === "relay.received") {
      setCaption("MESSAGE RECEIVED — HANDLER WILL RESPOND", "live");
    }
  });

  c.addEventListener("toolcall", (e) => {
    const { name, arguments: args, callId } = /** @type {CustomEvent} */ (e).detail;
    trace("avatar-toolcall", { name, callId });
    runTool(name, args, callId);
  });

  c.addEventListener("server-error", (e) => {
    const error = /** @type {CustomEvent} */ (e).detail.error;
    console.warn("server error:", error);
  });

  c.addEventListener("error", () => {
    void endSession();
  });

  try {
    await c.connect();
  } catch (err) {
    const code = /** @type {Error & {code?: string}} */ (err)?.code;
    if (code === "limit") {
      setCaption("DAILY CONVERSATION LIMIT REACHED, TRY AGAIN TOMORROW", "error");
    } else if (code === "queue-full") {
      setCaption("EVERY SEAT IS TAKEN, TRY AGAIN SHORTLY", "error");
    } else if (code === "join-expired") {
      setCaption("YOUR SPOT EXPIRED, TAP TO TRY AGAIN", "error");
    } else if (code !== "aborted") {
      console.error(err);
      setCaption("COULD NOT CONNECT, TAP TO RETRY", "error");
    }
    await endSession(true);
    return;
  }
}

/** @param {boolean} [silent] Keep the current caption (e.g. an error). */
async function endSession(silent = false) {
  const c = client;
  client = null;
  microphoneMute.reset();
  if (c) {
    for (const track of c.options.micStream?.getTracks() ?? []) track.stop();
    await c.close().catch(() => {});
  }
  stage.setConversationState("idle");
  subtitles.classList.remove("visible");
  if (!silent) setCaption(CAPTIONS.idle);
  setMainButton("start", "Start talking");
}

// ── Text messaging ───────────────────────────────────────────────────────
async function sendTypedPrompt() {
  const text = promptInput.value.trim();
  if (!text) return;

  if (!client || client.status === "closed" || client.status === "error") {
    await startSession();
    if (!client || client.status === "closed" || client.status === "error") {
      return;
    }
  }

  promptInput.value = "";
  promptInput.style.height = "auto";
  transcriptHistory.append("user", text);
  client.sendUserText(text);
  client.requestResponse();
}

// ── UI events ────────────────────────────────────────────────────────────
promptForm?.addEventListener("submit", (e) => {
  e.preventDefault();
  void sendTypedPrompt();
});

promptInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void sendTypedPrompt();
  }
});

promptInput?.addEventListener("input", () => {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 120)}px`;
});

mainBtn.addEventListener("click", () => {
  if (mainAction === "start") void startSession();
  else if (mainAction === "join") {
    stage.resume(); // fresh gesture: re-arm audio before dialing
    client?.join();
  } else if (mainAction === "stop") void endSession();
});

muteBtn.addEventListener("click", () => microphoneMute.toggle());

attachBtn.addEventListener("click", () => {
  uploadInput.click();
});

uploadInput.addEventListener("change", () => {
  const file = uploadInput.files?.[0];
  if (file) void analyzeUpload(file);
  uploadInput.value = "";
});

// ── Screenshot channel (lets the agent see the avatar) ────────────────────
let lastAutoShot = 0;
function captureShot(auto = false) {
  try {
    const canvas = /** @type {HTMLCanvasElement | null} */ (document.querySelector("canvas"));
    const head = stage.head;
    if (!canvas || !head?.renderer) return;
    // WebGL without preserveDrawingBuffer: render a fresh frame, then copy
    // it over an opaque backdrop so the PNG is readable outside the page.
    head.renderer.render(head.scene, head.camera);
    const out = document.createElement("canvas");
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#12121a";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, 0, 0);
    const png = out.toDataURL("image/png");
    fetch("api/shot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ png }),
    })
      .then((r) => {
        if (!auto) setCaption(r.ok ? "SCREENSHOT SENT TO THE LOG" : "SCREENSHOT FAILED", r.ok ? "live" : "error");
      })
      .catch(() => {
        if (!auto) setCaption("SCREENSHOT FAILED", "error");
      });
  } catch {
    if (!auto) setCaption("SCREENSHOT FAILED", "error");
  }
}

shotBtn.addEventListener("click", () => captureShot(false));
mountGestureControls({
  root: document.querySelector("#gesture-panel"),
  toggle: document.querySelector("#gesture-btn"),
  stage, report: trace,
});
mountTranscriptPanel({
  root: document.querySelector("#transcript-panel"),
  toggle: document.querySelector("#transcript-btn"),
  history: transcriptHistory,
  report: trace,
});

// Pointer attention: the idle avatar follows the real cursor with its eyes
// and reaches toward it when you tap the stage (drag still orbits the camera).
// See ATTENTION.md — pointer events + engine ray cast, never camera sensing.
const pointerAttention = new PointerAttention({ stage, report: trace });
pointerAttention.attach(window, stageNode);


const captureStart = document.querySelector("#capture-start");
const captureUse = document.querySelector("#capture-use");
const captureStop = document.querySelector("#capture-stop");
const captureStatus = document.querySelector("#capture-status");
const captureConsent = document.querySelector("#capture-selected-tab");
const capturePolicy = document.permissionsPolicy ?? document.featurePolicy;
const capturePolicyAllowed = capturePolicy?.allowsFeature?.("display-capture") ?? null;
trace("capture-capability", {
  topLevel: window.top === window.self,
  displayMediaAvailable: !!navigator.mediaDevices?.getDisplayMedia,
  displayCapturePolicyAllowed: capturePolicyAllowed,
});
const tabAudioExperiment = new TabAudioExperiment({
  attachAudio: source => {
    stage.attachCapturedLipAudio(source);
    document.querySelector("#lip-approve").disabled = true;
  },
  detachAudio: () => {
    stage.detachCapturedLipAudio();
    document.querySelector("#lip-approve").disabled = false;
  },
  onStatus: message => {
    captureStatus.textContent = message;
    captureUse.disabled = !tabAudioExperiment.signalSeen || tabAudioExperiment.attached;
    captureStop.disabled = !tabAudioExperiment.stream && !tabAudioExperiment.requesting;
  },
  onStop: () => { captureUse.disabled = true; captureStop.disabled = true; },
});
captureStart.addEventListener("click", async () => {
  captureStart.disabled = true; captureStop.disabled = false;
  try {
    if (capturePolicyAllowed === false) throw new Error("Arena’s embedding policy blocks display capture in this preview. This requires host permission delegation, not a browser setting you can fix.");
    await tabAudioExperiment.start(stage.audioCtx, { allowSelectedBrowserTab: captureConsent.checked });
    trace("capture-result", { active: !!tabAudioExperiment.stream, selectedTabMode: tabAudioExperiment.selectedTabMode });
  }
  catch (error) {
    captureStatus.textContent = error.name === "NotAllowedError"
      ? "Capture was denied or blocked by browser/embedding policy. No audio is being processed."
      : error.message;
    trace("capture-result", { active: false, errorName: error.name, message: captureStatus.textContent });
  }
  finally { captureStart.disabled = false; captureStop.disabled = !tabAudioExperiment.stream; }
});
captureUse.addEventListener("click", () => {
  try { tabAudioExperiment.useAudio(); captureUse.disabled = true; }
  catch (error) { captureStatus.textContent = error.message; }
});
captureStop.addEventListener("click", () => tabAudioExperiment.stop());
window.addEventListener("pagehide", () => tabAudioExperiment.stop());

const lipProfileStore = new LipProfileStore(localStorage);
let learningLips = null;
let reviewedLipVoice = "";
let reviewedLipCandidates = new Map();
const lipWords = document.querySelector("#lip-words");
const lipEvidence = document.querySelector("#lip-evidence");
const lipSaveStatus = document.querySelector("#lip-save-status");
function selectedLipWords() { return [...lipWords.selectedOptions].map(o => o.value); }
function showLipEvidence() {
  try {
    const saved = new Map(lipProfileStore.list(reviewedLipVoice).map(r => [r.word, r]));
    lipEvidence.textContent = selectedLipWords().map(word => {
      const candidate = reviewedLipCandidates.get(word);
      const approved = saved.get(word);
      return `${word}: ${candidate ? `candidate speed ×${candidate.rate.toFixed(3)}, ${candidate.samples.length} observations; ratios ${candidate.samples.map(n => n.toFixed(3)).join(", ")}` : "no candidate for this voice"}`
        + (approved ? `\nSaved revision ${approved.revision}, ${approved.approvedAt}, speed ×${approved.rate.toFixed(3)}\nHow: ${approved.method}\nWhy: ${approved.why}` : "\nNot saved");
    }).join("\n\n");
  } catch (error) { lipSaveStatus.textContent = `Cannot read saved learning: ${error}`; }
}
function reviewLipLearning() {
  const actual = chooseDemoVoice(window.speechSynthesis?.getVoices() ?? [], preferredDemoVoice);
  reviewedLipVoice = actual?.voiceURI ?? "";
  reviewedLipCandidates = new Map((learningLips?._voiceKey === reviewedLipVoice ? learningLips.candidateProfiles() : []).map(r => [r.word, r]));
  lipWords.replaceChildren();
  try {
    const saved = lipProfileStore.list(reviewedLipVoice);
    const words = [...new Set([...reviewedLipCandidates.keys(), ...saved.map(r => r.word)])].sort();
    for (const word of words) {
      const candidate = reviewedLipCandidates.get(word);
      lipWords.append(new Option(`${word}${candidate ? ` · ×${candidate.rate.toFixed(3)} · ${candidate.samples.length} observations` : ""}${saved.some(r => r.word === word) ? " · saved" : " · unsaved"}`, word));
    }
    lipSaveStatus.textContent = learningLips?._profileError
      ? `Saved learning could not be restored: ${learningLips._profileError}`
      : `${saved.length} approved words for this voice. ${reviewedLipCandidates.size} reviewable candidates. Select words to see evidence. Nothing is saved without confirmation.`;
  } catch (error) { lipSaveStatus.textContent = `Cannot read saved learning: ${error}`; }
  lipEvidence.textContent = "";
}
lipWords.addEventListener("change", showLipEvidence);
document.querySelector("#lip-refresh").addEventListener("click", reviewLipLearning);
document.querySelector("#lip-approve").addEventListener("click", () => {
  try {
    if (tabAudioExperiment.attached) throw new Error("Stop the audio-driven experiment before approving text-timing profiles");
    const selected = selectedLipWords();
    const snapshots = selected.map(word => {
      const snapshot = reviewedLipCandidates.get(word);
      if (!snapshot) throw new Error(`No reviewable candidate for ${word}`);
      return snapshot;
    });
    lipProfileStore.approve(reviewedLipVoice, snapshots, document.querySelector("#lip-reason").value);
    reviewLipLearning();
    lipSaveStatus.textContent = `Saved your approved snapshots for: ${selected.join(", ")}. Later learning needs a new confirmation.`;
    document.querySelector("#lip-reason").value = "";
  } catch (error) { lipSaveStatus.textContent = `Not saved: ${error}`; }
});
document.querySelector("#lip-forget").addEventListener("click", () => {
  try {
    const selected = selectedLipWords();
    if (!selected.length) throw new Error("Select saved words to forget");
    lipProfileStore.remove(reviewedLipVoice, selected);
    // Also discard the matching live candidates so they cannot masquerade as restored approvals.
    if (learningLips?._voiceKey === reviewedLipVoice) for (const word of selected) {
      learningLips._wordRates.delete(word); learningLips._wordSamples.delete(word);
    }
    reviewLipLearning();
    lipSaveStatus.textContent = `Forgot saved timing for: ${selected.join(", ")}. Future use can learn new candidates.`;
  } catch (error) { lipSaveStatus.textContent = `Could not forget learning: ${error}`; }
});

document.querySelector("#lip-export").addEventListener("click", () => {
  try {
    const profiles = lipProfileStore.read();
    const blob = new Blob([JSON.stringify({ version: 1, profiles }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "approved-lip-timing.json";
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    lipSaveStatus.textContent = "Downloaded approved profiles only, including your notes. No unapproved observations included.";
  } catch (error) { lipSaveStatus.textContent = `Could not export profiles: ${error}`; }
});

const demoVoiceSelect = document.querySelector("#demo-voice");
const demoVoiceNote = document.querySelector("#demo-voice-note");
const RECOMMENDED_DEMO_VOICE = "Microsoft Ava Multilingual Online (Natural) - English (United States)";
let preferredDemoVoice = localStorage.getItem("avatar.demoVoice") ?? RECOMMENDED_DEMO_VOICE;
setDemoVoice(preferredDemoVoice);
function refreshDemoVoices() {
  const voices = rankDemoVoices(window.speechSynthesis?.getVoices() ?? []);
  demoVoiceSelect.replaceChildren(new Option("Automatic — best available English voice", ""));
  for (const voice of voices) {
    demoVoiceSelect.append(new Option(`${voice.name} · ${voice.lang}${voice.localService ? " · device" : " · online"}`, voice.voiceURI));
  }
  if (preferredDemoVoice && !voices.some(v => v.voiceURI === preferredDemoVoice)) {
    demoVoiceSelect.append(new Option("Preferred voice unavailable — using automatic", preferredDemoVoice));
  }
  demoVoiceSelect.value = preferredDemoVoice;
  const actual = chooseDemoVoice(voices, preferredDemoVoice);
  demoVoiceNote.textContent = actual
    ? `Current choice: ${actual.name}. Demo only; voice availability and quality depend on your browser.`
    : "No voices reported yet. The browser default will be used if available.";
}
demoVoiceSelect.addEventListener("change", () => {
  preferredDemoVoice = demoVoiceSelect.value;
  localStorage.setItem("avatar.demoVoice", preferredDemoVoice);
  setDemoVoice(preferredDemoVoice);
  refreshDemoVoices();
  reviewLipLearning();
});
window.speechSynthesis?.addEventListener("voiceschanged", refreshDemoVoices);
refreshDemoVoices();

settingsBtn.addEventListener("click", () => {
  refreshDemoVoices();
  reviewLipLearning();
  inputVoice.value = settings.voice;
  inputInstructions.value = settings.instructions;
  inputDirectUrl.value = settings.directUrl;
  inputSubtitles.checked = settings.subtitles;
  inputPointerAttention.checked = settings.pointerAttention;
  inputLb.checked = config.lb;
  lbRow.hidden = !config.allowDirect;
  settingsDialog.showModal();
});

settingsDialog.addEventListener("close", () => {
  settings = {
    voice: inputVoice.value || DEFAULT_VOICE,
    instructions: inputInstructions.value,
    directUrl: inputDirectUrl.value.trim(),
    subtitles: inputSubtitles.checked,
    pointerAttention: inputPointerAttention.checked,
  };
  saveSettings();
  // Routing choice applies to the next session start.
  config.lb = inputLb.checked;
  if (!settings.subtitles) subtitles.classList.remove("visible");
  stage.setPointerAttentionEnabled(settings.pointerAttention);
  // Voice/instructions apply live to an ongoing session.
  client?.updateSession({ voice: settings.voice, instructions: effectiveInstructions() });
});

window.addEventListener("beforeunload", () => {
  client?.close();
});

// ── Boot ─────────────────────────────────────────────────────────────────
async function boot() {
  for (const v of VOICES) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v.replaceAll("_", " ");
    inputVoice.append(o);
  }

  try {
    const resp = await fetch("api/config");
    if (resp.ok) config = { ...config, ...(await resp.json()) };
  } catch {
    // defaults keep direct mode available
  }
  trace("config", config);
  directUrlRow.hidden = !config.allowDirect;

  // Load real English pronunciations before enabling a conversation.
  const pronunciationReady = loadPronunciationDictionary();
  setCaption("WAKING HER UP…");
  setMainButton("busy", "Loading…");
  // Demo lip-sync engine: drives the mouth from the words the browser voice
  // is speaking (speechSynthesis audio cannot feed HeadAudio through the
  // Web Audio graph, so the visemes are computed from text instead).
  const demoLips = new DemoLips((k, v) => stage.writeViseme(k, v), { profileStore: lipProfileStore });
  learningLips = demoLips;
  stage.attachDemoLips(demoLips);
  setDemoLips(demoLips);
  // Auto-screenshot mid-speech (throttled) so the agent can see the mouth
  // in motion without asking.
  setSpeechStartHook(() => {
    const now = Date.now();
    if (now - lastAutoShot > 10000) {
      lastAutoShot = now;
      setTimeout(() => captureShot(true), 1200);
    }
  });
  try {
    await stage.init({
      onprogress: (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
          loading.textContent = `Loading avatar ${pct}%`;
        }
      },
    });
  } catch (err) {
    console.error(err);
    loading.textContent = "The avatar failed to load. Check the console and reload.";
    setCaption("AVATAR FAILED TO LOAD", "error");
    return;
  }
  await pronunciationReady;
  loading.classList.add("done");
  setCaption(CAPTIONS.idle);
  setMainButton("start", "Start talking");
  attachBtn.disabled = false;

  // Debug handles
  Object.assign(window, { stage, pointerAttention, getClient: () => client });
}

void boot();
