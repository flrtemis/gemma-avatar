/**
 * Demo speech-to-speech backend for the gemma-avatar preview.
 *
 * Speaks the same protocol slice as the real local_s2s_launcher.py backend,
 * plus two preview-friendly extras:
 *   POST /analyze-file  -> standalone upload analysis (session-less paperclip)
 * Upload handling mirrors _file_to_supported_parts in local_s2s_launcher.py.
 */
import { classifyUpload, inspectUploadPayload, MAX_REALTIME_MESSAGE_BYTES, validateRealtimeUploadEvent } from "../src/upload-guards.js";

const PORT = Number(process.env.PORT || 8765);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ── Agent relay ────────────────────────────────────────────────────────────
// Everything the user says in the preview lands in .convo/inbox.jsonl (where
// the human agent reads it); whatever the agent appends to
// .convo/outbox.jsonl is spoken as a follow-up response on live sessions.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONVO_DIR = path.resolve(PROJECT_ROOT, process.env.CONVO_DIR || ".convo");
const INBOX = path.join(CONVO_DIR, "inbox.jsonl");
const OUTBOX = path.join(CONVO_DIR, "outbox.jsonl");
const RELAY_TOOL_NAMES = new Set([
  "make_hand_gesture", "set_mood", "make_facial_expression", "look_at", "set_idle_style",
]);
fs.mkdirSync(CONVO_DIR, { recursive: true });

function logInbox(entry) {
  try {
    fs.appendFileSync(INBOX, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
    log(`inbox <- ${entry.kind}`);
  } catch (e) {
    log("inbox write failed:", e?.name ?? "Error");
  }
}

function grantFor() {
  // Relative connect_url: the client's tunnel resolves it against the page's
  // own origin, riding the same proxied channel as every working request.
  const url = process.env.DEMO_CONNECT_URL || "/api/rt";
  return {
    session_id: `demo-${Date.now()}`,
    connect_url: url,
    websocket_url: url,
    session_token: "demo-token",
    pending_timeout_s: 60,
    tier: "pro",
    limited: false,
    heartbeatSec: 0,
    remainingSec: 86400,
    // Announces the demo stand-in so the client adds a browser-spoken voice
    // over the hum (real backends never send this).
    demo_voice: true,
  };
}

/** Mirror of _decode_upload_payload + _file_to_supported_parts (text branch). */
function decodeUpload(part) {
  const name = String(part.filename || "upload");
  const mime = String(part.mime_type || "application/octet-stream").toLowerCase();
  let raw = part.file_data;
  if (typeof raw !== "string" || !raw) return null;
  if (raw.startsWith("data:") && raw.includes(",")) raw = raw.split(",", 2)[1];
  let data;
  try { data = Buffer.from(raw, "base64"); } catch { return null; }
  return { name, mime, data };
}

function fileToText(upload) {
  if (classifyUpload(upload.name, upload.mime) !== "text") return null;
  let text = new TextDecoder("utf-8").decode(upload.data); // U+FFFD replaces bad bytes
  if (text.length > 16000) text = text.slice(0, 16000) + "\n\n[truncated]";
  return text;
}

/**
 * Zero-filler rule: the avatar NEVER speaks canned text. A user message gets
 * a silent protocol ack (the UI shows a caption; nothing is read aloud) —
 * the handler's outbox reply is the ONLY voice.
 */
function silentAck(conn, state) {
  const rid = `resp_${Date.now()}`;
  conn.send(JSON.stringify({ type: "relay.received" }));
  conn.send(JSON.stringify({ type: "response.created", response: { id: rid, status: "in_progress", output: [] } }));
  conn.send(JSON.stringify({
    type: "response.done",
    response: { id: rid, status: "completed", output: [] },
  }));
  kick(state); // an already-queued handler reply follows immediately
}

/** Quiet speech-like babble: PCM16 little-endian mono @ 16 kHz (OUTPUT_SAMPLE_RATE). */
function babbleB64(frames, phase) {
  const buf = new ArrayBuffer(frames * 2);
  const v = new DataView(buf);
  let ph = phase;
  for (let i = 0; i < frames; i++) {
    const env = Math.min(1, i / 320) * Math.min(1, (frames - i) / 320);
    const f = 208 + 10 * Math.sin(2 * Math.PI * 4.7 * (ph / 16000));
    const s = 0.55 * Math.sin(2 * Math.PI * f * (ph / 16000))
            + 0.3 * Math.sin(2 * Math.PI * 2 * f * (ph / 16000))
            + 0.15 * Math.sin(2 * Math.PI * 3 * f * (ph / 16000));
    v.setInt16(i * 2, Math.round(s * env * 1500), true);
    ph++;
  }
  return { b64: Buffer.from(buf).toString("base64"), phase: ph };
}

function streamReply(ws, state, reply) {
  const rid = `resp_${Date.now()}`;
  const itemId = `item_${Date.now()}`;
  log(`reply (${rid}): ${reply.length} characters`);
  ws.send(JSON.stringify({ type: "response.created", response: { id: rid, status: "in_progress", output: [] } }));
  ws.send(JSON.stringify({
    type: "response.output_item.added", response_id: rid, output_index: 0,
    item: { id: itemId, type: "message", role: "assistant", content: [] },
  }));
  ws.send(JSON.stringify({
    type: "response.content_part.added", response_id: rid, item_id: itemId,
    output_index: 0, content_index: 0,
    part: { type: "output_audio", transcript: "" },
  }));

  const chunks = reply.match(/\S+\s*/g) ?? [reply];
  const BATCH = 3; // words per tick
  let i = 0, phase = 0;
  const timer = setInterval(() => {
    const batch = chunks.slice(i, i + BATCH).join("");
    i += BATCH;
    if (batch) {
      ws.send(JSON.stringify({
        type: "response.audio_transcript.delta", response_id: rid, item_id: itemId,
        output_index: 0, content_index: 0, delta: batch,
      }));
      const audio = babbleB64(1760, phase); // ~110 ms
      phase = audio.phase;
      ws.send(JSON.stringify({ type: "response.output_audio.delta", response_id: rid, delta: audio.b64 }));
    }
    if (i >= chunks.length) {
      clearInterval(timer);
      ws.send(JSON.stringify({
        type: "response.done",
        response: {
          id: rid, status: "completed",
          output: [{ id: itemId, type: "message", role: "assistant",
            content: [{ type: "output_audio", transcript: reply }] }],
        },
      }));
      state.busy = false;
      kick(state);
    }
  }, 110);
}

/** Invoke one app-declared avatar tool from an authorized relay action. */
function emitToolCall(conn, name, toolArgs) {
  const responseId = `resp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const itemId = `item_${Date.now()}`;
  const args = JSON.stringify(toolArgs);
  const item = { id: itemId, type: "function_call", call_id: callId, name, arguments: args };
  conn.send(JSON.stringify({ type: "response.created", response: { id: responseId, status: "in_progress", output: [] } }));
  conn.send(JSON.stringify({ type: "response.output_item.added", response_id: responseId, output_index: 0, item: { ...item, arguments: "" } }));
  conn.send(JSON.stringify({ type: "response.function_call_arguments.done", response_id: responseId, item_id: itemId,
    output_index: 0, call_id: callId, name, arguments: args }));
  conn.send(JSON.stringify({ type: "response.output_item.done", response_id: responseId, output_index: 0, item }));
  conn.send(JSON.stringify({ type: "response.done", response: { id: responseId, status: "completed", output: [item] } }));
}

// ── Reply pump: one spoken response at a time per session ──────────────────
// Sources: handler outbox replies ONLY — the avatar speaks the handler's
// words or stays silent (zero-filler rule). Explicit avatar-control actions use
// declared frontend tools without fabricating a spoken model response.
const liveConns = new Set(); // { conn, state }

function queueReply(state, text) {
  if (typeof text === "string" && text.trim()) state.pendingReplies.push(text);
}

function kick(state) {
  for (const e of liveConns) {
    if (e.state !== state) continue;
    if (state.busy || !state.pendingReplies.length) continue;
    const text = state.pendingReplies.shift();
    state.busy = true;
    streamReply(e.conn, state, text);
    break;
  }
}

// Watch the agent's outbox; new lines are spoken on every live session.
let outboxServed = 0;
try {
  outboxServed = fs.readFileSync(OUTBOX, "utf8").split("\n").filter(Boolean).length;
} catch {
  outboxServed = 0;
}
setInterval(() => {
  let raw = "";
  try { raw = fs.readFileSync(OUTBOX, "utf8"); } catch { return; }
  const lines = raw.split("\n").filter(Boolean);
  if (lines.length <= outboxServed) return;
  // Hold replies until a session is connected — nothing gets lost while
  // the user is away; it speaks when they come back.
  if (liveConns.size === 0) return;
  for (const line of lines.slice(outboxServed)) {
    try {
      const obj = JSON.parse(line);
      const toolArgs = obj.toolArgs && typeof obj.toolArgs === "object" && !Array.isArray(obj.toolArgs)
        ? obj.toolArgs : null;
      if (RELAY_TOOL_NAMES.has(obj.toolName) && toolArgs) {
        log(`agent tool -> avatar: ${obj.toolName}`);
        for (const e of liveConns) emitToolCall(e.conn, obj.toolName, toolArgs);
      } else if (obj.action === "gesture" && typeof obj.gesture === "string") {
        // Compatibility with older outbox entries created before toolName/toolArgs.
        const args = { gesture: obj.gesture, duration: obj.duration ?? 2.5, mirror: obj.mirror ?? false };
        log("agent tool -> avatar: make_hand_gesture");
        for (const e of liveConns) emitToolCall(e.conn, "make_hand_gesture", args);
      } else if (typeof obj.text === "string" && obj.text.trim()) {
        log(`agent reply -> speaking (${obj.text.length} characters)`);
        for (const e of liveConns) {
          queueReply(e.state, obj.text);
          kick(e.state);
        }
      }
    } catch {
      /* skip malformed line */
    }
  }
  outboxServed = lines.length;
}, 700);

/** Shared per-message handling for the WS path and the HTTP tunnel path. */
function handleClientMessage(conn, state, ev) {
  if (!ev || typeof ev !== "object" || Array.isArray(ev) || typeof ev.type !== "string") return;
  switch (ev.type) {
    case "session.update":
      conn.send(JSON.stringify({ type: "session.updated", session: ev.session ?? {} }));
      break;
    case "conversation.item.create": {
      const item = ev.item;
      if (item && item.role === "user") {
        state.items.push(item);
        const content = Array.isArray(item.content) ? item.content : [];
        const allowedTypes = new Set(["input_text", "input_file", "input_image", "input_audio"]);
        const kinds = content.map((part) =>
          allowedTypes.has(part?.type) ? part.type : "other",
        ).join(",").slice(0, 128);
        log(`item.create: role=user parts=[${kinds}]`);
        // Relay what was said (and any attached file's text) to the agent.
        for (const part of content) {
          if (!part || typeof part !== "object" || Array.isArray(part)) continue;
          if (part.type === "input_text" && typeof part.text === "string" && part.text) {
            logInbox({ kind: "text", text: part.text });
          } else if (part.type === "input_file") {
            const up = decodeUpload(part);
            const ftext = up ? fileToText(up) : null;
            logInbox({ kind: "file", filename: up?.name ?? "upload",
              text: ftext ?? "(binary or unreadable)" });
          }
        }
      }
      break;
    }
    case "input_audio_buffer.append":
      state.appends++;
      break;
    case "response.create": {
      silentAck(conn, state);
      break;
    }
    default:
      log("ignore unrecognized client event");
  }
}

const SESSION_CREATED = (id) => JSON.stringify({
  type: "session.created",
  session: { id, modalities: ["text", "audio"], demo_voice: true },
});

// ── HTTP tunnel (direct-URL mode through proxies that drop WebSockets) ──
// Same protocol as the frontend's HttpTunnelSocket: GET polls queued
// messages, POST feeds one client message, DELETE closes. The sid appears in
// the path (`/v1/realtime-<sid>.json`) — no query string.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
  "access-control-allow-headers": "content-type",
};
const tunnels = new Map(); // sid -> { outbox, ended, state }

function tunnelSession(sid) {
  let t = tunnels.get(sid);
  if (!t) {
    t = { outbox: [], ended: false, state: { items: [], appends: 0, busy: false, pendingReplies: [] } };
    t.conn = { send: (s) => { if (!t.ended) t.outbox.push(s); } };
    tunnels.set(sid, t);
    t.outbox.push(SESSION_CREATED(`demo-${sid}`));
    log("HTTP tunnel opened");
    liveConns.add({ conn: t.conn, state: t.state });
  }
  return t;
}

function tunnelHttp(req, url) {
  const m = url.pathname.match(/^\/v1\/realtime-([A-Za-z0-9]+)\.json$/);
  if (!m) return null;
  const t = tunnelSession(m[1]);
  if (req.method === "GET") {
    return Response.json({ messages: t.outbox.splice(0), ended: t.ended }, { headers: CORS });
  }
  if (req.method === "POST") {
    return req.text().then((raw) => {
      let ev;
      try { ev = JSON.parse(raw); }
      catch { return Response.json({ error: "invalid realtime message" }, { status: 400, headers: CORS }); }
      const uploadCheck = validateRealtimeUploadEvent(ev);
      if (!uploadCheck.ok) return Response.json({ error: uploadCheck.error }, { status: uploadCheck.status, headers: CORS });
      if (!t.ended) handleClientMessage(t.conn, t.state, ev);
      return Response.json({ ok: true }, { headers: CORS });
    });
  }
  if (req.method === "DELETE") {
    t.ended = true;
    log("HTTP tunnel closed");
    for (const e of liveConns) if (e.conn === t.conn) liveConns.delete(e);
    setTimeout(() => tunnels.delete(m[1]), 30000);
    return Response.json({ ok: true }, { headers: CORS });
  }
  return Response.json({ error: "method" }, { status: 405, headers: CORS });
}

Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  maxRequestBodySize: MAX_REALTIME_MESSAGE_BYTES,
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/realtime" && server.upgrade(req)) return;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const tunneled = tunnelHttp(req, url);
    if (tunneled) return tunneled;
    if (url.pathname === "/session" && req.method === "POST") {
      const grant = grantFor();
      log("POST /session -> granted");
      return Response.json(grant, { headers: CORS });
    }
    if (url.pathname === "/analyze-file" && req.method === "POST") {
      return req.json().then((body) => {
        const uploadCheck = inspectUploadPayload(body);
        if (!uploadCheck.ok) return Response.json({ error: uploadCheck.error }, { status: uploadCheck.status, headers: CORS });
        // Relay the attachment (with its text) to the agent; zero filler —
        // the only spoken reply will be the handler's own words.
        const up = decodeUpload(body);
        const ftext = up ? fileToText(up) : null;
        log("POST /analyze-file -> relayed");
        logInbox({ kind: "file", filename: body.filename ?? "upload", text: ftext ?? "(binary or unreadable)" });
        return Response.json({ received: true }, { headers: CORS });
      }).catch(() => Response.json({ error: "invalid upload JSON" }, { status: 400, headers: CORS }));
    }
    if (url.pathname.startsWith("/queue/")) {
      const grant = grantFor();
      if (req.method === "DELETE") return Response.json({ ok: true }, { headers: CORS });
      log("GET /queue -> granted");
      return Response.json(grant, { headers: CORS });
    }
    return Response.json({ ok: true, service: "demo-s2s", ws: "/v1/realtime", tunnel: "/v1/realtime-<sid>.json" }, { headers: CORS });
  },
  websocket: {
    // Match the router's aggregate cap; per-file limits are checked before
    // base64 decoding in both the realtime and standalone-upload paths.
    maxPayloadLength: MAX_REALTIME_MESSAGE_BYTES,
    open(ws) {
      ws.data = { items: [], appends: 0, busy: false, pendingReplies: [] };
      log("ws: client connected");
      ws.send(SESSION_CREATED("demo"));
      liveConns.add({ conn: ws, state: ws.data });
    },
    message(ws, msg) {
      let ev;
      try { ev = JSON.parse(typeof msg === "string" ? msg : new TextDecoder().decode(msg)); } catch { return; }
      const uploadCheck = validateRealtimeUploadEvent(ev);
      if (!uploadCheck.ok) {
        ws.close(uploadCheck.status === 413 ? 1009 : 1008, uploadCheck.error);
        return;
      }
      handleClientMessage(ws, ws.data, ev);
    },
    close(ws) {
      log("ws: client disconnected");
      for (const e of liveConns) if (e.conn === ws) liveConns.delete(e);
    },
  },
});

log(`demo s2s backend listening on 0.0.0.0:${PORT} (ws: /v1/realtime)`);
