/**
 * Gemma Avatar — realtime voice chat with a 3D talking-head avatar.
 *
 * Same AI stack as the smolagents/hf-realtime-voice Space
 * (silero-VAD → parakeet STT → Gemma on Cerebras → Qwen3-TTS, spoken over the
 * OpenAI Realtime WebSocket protocol), but the orb is replaced by a
 * TalkingHead 3D avatar with real-time audio-driven lip-sync (HeadAudio).
 *
 * The browser never sees the speech-to-speech backend address: it POSTs the
 * same-origin `/api/session`, we forward the handshake server-side, and only
 * the per-session compute `connect_url` the backend hands back reaches the
 * client (which must dial it directly).
 *
 * Backend selection (first match wins):
 *   LOAD_BALANCER_URL   – a speech-to-speech load balancer (`<lb>/session`).
 *   SESSION_PROXY_URL   – another deployment's session API to piggyback on,
 *                         e.g. https://smolagents-hf-realtime-voice.hf.space/api
 *                         (handy for development; it is metered + queued).
 *   (neither)           – direct mode: the user pastes a realtime WS URL in
 *                         Settings and the browser dials it, no proxy.
 */

import index from "./index.html";
import { BackendRouter } from "./src/backend-router.js";
import { AVATAR_GESTURES } from "./src/gestures.js";
import { AVATAR_MOODS, AVATAR_EXPRESSIONS, AVATAR_GAZE_TARGETS, AVATAR_IDLE_STYLES } from "./src/avatar-control-config.js";
import { inspectUploadPayload, MAX_REALTIME_MESSAGE_BYTES, validateRealtimeUploadMessage } from "./src/upload-guards.js";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ── Conversation relay (llm-bridge "Common Ground" methods) ─────────────────
// observe: GET /api/convo-state — revision, recent events, session presence.
// act:     POST /api/convo-action — validated, revisioned agent actions.
// Auth mirrors runtime-key.txt: the key lives in .convo/key.txt.
// Resolve from the app, not process.cwd(), so a relaunch from another directory
// still shares the same relay state and key with demo/convoctl.py.
const PROJECT_ROOT = dirname(fileURLToPath(import.meta.url));
const CONVO = resolve(PROJECT_ROOT, Bun.env.CONVO_DIR?.trim() || ".convo");
const INBOX = resolve(CONVO, "inbox.jsonl");
const OUTBOX = resolve(CONVO, "outbox.jsonl");
const CONVO_GESTURES = new Set(AVATAR_GESTURES);
const CONVO_MOODS = new Set(AVATAR_MOODS);
const CONVO_EXPRESSIONS = new Set(AVATAR_EXPRESSIONS);
const CONVO_GAZE_TARGETS = new Set(AVATAR_GAZE_TARGETS);
const CONVO_IDLE_STYLES = new Set(Object.keys(AVATAR_IDLE_STYLES));

function convoKey(): string {
  try {
    return readFileSync(`${CONVO}/key.txt`, "utf8").trim();
  } catch {
    const k = crypto.randomUUID();
    writeFileSync(`${CONVO}/key.txt`, k);
    return k;
  }
}

function readConvoLines(path: string): any[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function convoRev(): number {
  try {
    return JSON.parse(readFileSync(`${CONVO}/state.json`, "utf8")).rev ?? 0;
  } catch {
    return 0;
  }
}

mkdirSync(CONVO, { recursive: true });
convoKey(); // generate .convo/key.txt eagerly — the runtime-key.txt pattern

const LOAD_BALANCER_URL = (Bun.env.LOAD_BALANCER_URL ?? "").trim().replace(/\/$/, "");
const SESSION_PROXY_URL = (Bun.env.SESSION_PROXY_URL ?? "").trim().replace(/\/$/, "");
const UPSTREAM = LOAD_BALANCER_URL || SESSION_PROXY_URL;
/** Optional WebSocket upstream bridged at /rt (e.g. ws://127.0.0.1:8765/v1/realtime),
 *  so a browser reaching this server over https/wss can talk to a local s2s backend. */
const UPSTREAM_WS = (Bun.env.UPSTREAM_WS ?? "").trim();
const backendRouter = new BackendRouter();
const BACKEND_ROUTER_KEY = (Bun.env.BACKEND_ROUTER_KEY ?? "").trim();
const PORT = Number(Bun.env.PORT ?? 3000);

/** Keep request telemetry useful without recording query secrets or tunnel capabilities. */
function safeRequestPath(pathname: string): string {
  return pathname
    .replace(/\/api\/(?:rt|r[a-f0-9]{32})-[a-z0-9]+\.json/gi, "/api/<tunnel>.json")
    .replace(/\/rt\/[^/]+/g, "/rt/<session>");
}

function logReq(tag: string, req: Request) {
  const u = new URL(req.url);
  console.log(`[http] ${tag} ${req.method} ${safeRequestPath(u.pathname)}`);
}

/**
 * The upstream (Space proxy mode) meters anonymous users by cookie. Pass each
 * visitor's cookies through both ways so every browser keeps its own identity
 * and daily budget upstream — a shared server-side jar would fold all visitors
 * into one anonymous user.
 */
function sanitizeSetCookie(sc: string): string {
  // The upstream's cookie must re-bind to OUR host, so drop any Domain attr.
  return sc
    .split(";")
    .map((p) => p.trim())
    .filter((p) => !/^domain=/i.test(p))
    .join("; ");
}

/** Forward a JSON call upstream with the visitor's cookies; relay the JSON
 *  body, status, and (re-bound) cookies back — never other upstream headers. */
async function proxy(path: string, req: Request, init: RequestInit = {}): Promise<Response> {
  logReq("proxy", req);
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  const cookie = req.headers.get("cookie");
  if (cookie) headers.set("Cookie", cookie);
  // Let the upstream build externally-reachable URLs (e.g. a connect_url) from
  // the origin the browser actually used, not our internal hop.
  const origin = req.headers.get("origin") ?? "";
  let host = req.headers.get("host") ?? "";
  let proto = "http";
  try {
    if (origin) {
      const u = new URL(origin);
      host = u.host || host;
      proto = u.protocol.replace(":", "");
    }
  } catch {
    // keep host/proto defaults
  }
  if (host) headers.set("X-Forwarded-Host", host);
  headers.set("X-Forwarded-Proto", proto);
  const resp = await fetch(`${UPSTREAM}${path}`, { ...init, headers });
  const body = await resp.text();
  const out = new Response(body, {
    status: resp.status,
    headers: { "Content-Type": "application/json" },
  });
  const setCookies =
    resp.headers.getSetCookie?.() ??
    (resp.headers.get("set-cookie") ? [resp.headers.get("set-cookie") as string] : []);
  for (const sc of setCookies) out.headers.append("Set-Cookie", sanitizeSetCookie(sc));
  return out;
}

/**
 * Long-poll HTTP tunnel (survives proxies that drop WebSocket upgrades):
 * GET /rt-poll?sid=… hangs until a server message arrives (≤25 s), POST
 * /rt-send?sid=… forwards one client message upstream. Same upstream as /rt.
 */
const tunnels = new Map();

function getTunnel(sid: string, target = UPSTREAM_WS) {
  let t = tunnels.get(sid);
  if (t) return t;
  t = { up: null, queue: [], out: [], ended: false, waiter: null };
  tunnels.set(sid, t);
  const up = new WebSocket(target);
  up.binaryType = "arraybuffer";
  t.up = up;
  up.addEventListener("open", () => {
    for (const m of t.out) up.send(m);
    t.out = [];
  });
  up.addEventListener("message", (e) => {
    const msg = typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data);
    if (t.waiter) {
      const w = t.waiter;
      t.waiter = null;
      w({ messages: [msg], ended: false });
    } else {
      t.queue.push(msg);
    }
  });
  up.addEventListener("close", () => {
    t.ended = true;
    if (t.waiter) {
      const w = t.waiter;
      t.waiter = null;
      w({ messages: t.queue.splice(0), ended: true });
    }
    tunnels.delete(sid);
  });
  up.addEventListener("error", () => {
    // close follows; the poller observes `ended`
  });
  return t;
}

/** Tunnel verbs on /api/rt-<sid>.json: GET= poll, POST= send, DELETE= close. */
type RouteRequest = Request & { params: Record<string, string> };

async function tunnelHttp(req: Request, body = "") {
  const name = (req as RouteRequest).params.name ?? "";
  const m = /^(rt|r[a-f0-9]{32})-([A-Za-z0-9]+)\.json$/.exec(name);
  if (!m) return Response.json({ error: "Not found" }, { status: 404 });
  logReq("tunnel-" + req.method.toLowerCase(), req);
  const sid = `${m[1]}-${m[2]}`;
  let t = tunnels.get(sid);
  if (!t) {
    // A grant is single-use; a closed session cannot be silently resurrected.
    const target = m[1] === "rt" ? UPSTREAM_WS : backendRouter.claim(m[1]);
    if (!target) return Response.json({ error: "Backend grant expired or unavailable." }, { status: 410 });
    t = getTunnel(sid, target);
  }
  if (req.method === "GET") {
    return Response.json({ messages: t.queue.splice(0), ended: t.ended });
  }
  if (req.method === "POST") {
    const uploadCheck = validateRealtimeUploadMessage(body);
    if (!uploadCheck.ok) return Response.json({ error: uploadCheck.error }, { status: uploadCheck.status });
    if (t.up && t.up.readyState === WebSocket.OPEN) t.up.send(body);
    else t.out.push(body);
    return Response.json({ ok: true });
  }
  // DELETE
  try {
    t.up?.close();
  } catch {
    // already gone
  }
  if (t.waiter) {
    const w = t.waiter;
    t.waiter = null;
    w({ messages: t.queue.splice(0), ended: true });
  }
  tunnels.delete(sid);
  return Response.json({ ok: true });
}

function staticFile(dir: string, name: string): Response {
  // Route params never contain "/", so `name` is a single path segment.
  const file = Bun.file(`${import.meta.dir}/public/${dir}/${name}`);
  return new Response(file);
}

const server = Bun.serve({
  hostname: "0.0.0.0",
  port: PORT,
  // Base64 expands the 64 MiB video cap to <86 MiB. This aggregate ceiling
  // leaves JSON headroom and bounds every request before route-level parsing.
  maxRequestBodySize: MAX_REALTIME_MESSAGE_BYTES,
  routes: {
    "/": index,

    "/api/config": {
      GET: (req) => {
        logReq("config", req);
        return Response.json({
          lb: Boolean(UPSTREAM) || Boolean(BACKEND_ROUTER_KEY),
          // Direct mode stays available: the settings dialog can point at any
          // reachable realtime endpoint (ws(s):// or, through hostile proxies,
          // http(s):// which rides the HTTP tunnel automatically).
          allowDirect: true,
          // This server + the demo backend are a matched pair: standalone
          // paperclip replies come from the demo backend only, so the demo
          // voice flag is safe here (real backends never serve /analyze-file).
          demo: true,
        });
      },
    },

    // Operator-authenticated announcements; never accept browser-supplied targets.
    "/api/backend": {
      POST: async (req) => {
        if (!BACKEND_ROUTER_KEY || req.headers.get("X-Backend-Key") !== BACKEND_ROUTER_KEY) {
          return Response.json({ error: "backend key required" }, { status: 403 });
        }
        try {
          return Response.json(backendRouter.register(await req.json()));
        } catch (error) {
          return Response.json({ error: String(error) }, { status: 400 });
        }
      },
    },

    "/api/session": {
      POST: async (req) => {
        try {
          const grant = backendRouter.grant();
          if (grant) return Response.json(grant);
        } catch {
          return Response.json({ error: "Router busy." }, { status: 503 });
        }
        if (!UPSTREAM) return Response.json({ error: "No backend available. Waiting for an announcement." }, { status: 503 });
        try {
          return await proxy("/session", req, { method: "POST", body: "{}" });
        } catch (err) {
          console.warn("session handshake failed:", err instanceof Error ? err.name : "Error");
          return Response.json({ error: "Speech service unreachable." }, { status: 502 });
        }
      },
    },

    "/api/queue/:id": {
      GET: async (req) => {
        if (!UPSTREAM) return Response.json({ error: "Not configured." }, { status: 404 });
        try {
          return await proxy(`/queue/${encodeURIComponent(req.params.id)}`, req);
        } catch {
          return Response.json({ error: "Speech service unreachable." }, { status: 502 });
        }
      },
      DELETE: async (req) => {
        if (!UPSTREAM) return Response.json({ error: "Not configured." }, { status: 404 });
        try {
          return await proxy(`/queue/${encodeURIComponent(req.params.id)}`, req, { method: "DELETE" });
        } catch {
          return Response.json({ error: "Speech service unreachable." }, { status: 502 });
        }
      },
    },

    // Log only an allowlisted-length event tag; never persist arbitrary client trace data.
    "/api/trace": {
      POST: (req) => {
        const rawTag = req.headers.get("X-Trace-Tag") ?? "unknown";
        const tag = /^[a-z0-9_.-]{1,64}$/i.test(rawTag) ? rawTag : "invalid";
        console.log(`[trace] ${tag}`);
        return Response.json({ ok: true });
      },
    },

    // Standalone file analysis (the conversation-style paperclip): works with
    // no live session; forwarded to the upstream demo/real backends.
    "/api/analyze-file": {
      POST: async (req) => {
        logReq("analyze-file", req);
        if (backendRouter.available()) return Response.json({ error: "Start a session to send files to the selected backend." }, { status: 409 });
        if (!UPSTREAM) return Response.json({ error: "Not configured." }, { status: 404 });
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return Response.json({ error: "invalid upload JSON" }, { status: 400 });
        }
        const uploadCheck = inspectUploadPayload(body);
        if (!uploadCheck.ok) {
          return Response.json({ error: uploadCheck.error }, { status: uploadCheck.status });
        }
        // Per-kind caps are checked on encoded lengths before any backend
        // decoding or forwarding; Bun's 90 MiB body ceiling is the earlier
        // aggregate guard for declared and streamed bodies.
        return await proxy("/analyze-file", req, {
          method: "POST",
          body: JSON.stringify(body),
        });
      },
    },

    // Screenshot channel: the app sends a captured frame (PNG data URL) and
    // it lands in shots/ where the agent can look at it.
    "/api/shot": {
      POST: async (req) => {
        logReq("shot", req);
        try {
          const body = await req.json() as { png?: unknown };
          const data = String(body?.png ?? "");
          const idx = data.indexOf("base64,");
          const b64 = idx >= 0 ? data.slice(idx + 7) : data;
          const buf = Buffer.from(b64, "base64");
          if (buf.length < 100) return Response.json({ error: "empty frame" }, { status: 400 });
          const name = `shots/shot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
          await Bun.write(name, buf);
          console.log(`[shot] saved ${name} (${buf.length} bytes)`);
          return Response.json({ ok: true, file: name });
        } catch (e) {
          return Response.json({ error: String(e) }, { status: 400 });
        }
      },
    },

    // observe (Common Ground method): one call = full relay context.
    "/api/convo-state": {
      GET: (req) => {
        if (req.headers.get("X-Convo-Key") !== convoKey()) {
          return Response.json({ error: "key required" }, { status: 403 });
        }
        const inbox = readConvoLines(INBOX).map((l) => ({ ...l, side: "user" }));
        const outbox = readConvoLines(OUTBOX).map((l) => ({ ...l, side: "agent" }));
        const events = [...inbox, ...outbox]
          .filter((e) => e.ts)
          .sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
          .slice(-40);
        return Response.json({
          revision: convoRev(),
          events,
          presence: { activeSessions: [...tunnels.values()].filter((t) => !t.ended).length },
          agentRepliesLogged: outbox.length,
        });
      },
    },

    // act (Common Ground method): validated + revisioned, 409 on stale writes.
    "/api/convo-action": {
      POST: async (req) => {
        logReq("convo-action", req);
        if (req.headers.get("X-Convo-Key") !== convoKey()) {
          return Response.json({ error: "key required" }, { status: 403 });
        }
        try {
          const body = await req.json() as Record<string, unknown>;
          const action = String(body.action ?? "");
          const actor = String(body?.actor ?? "assistant").slice(0, 64);
          let entry: Record<string, unknown>;
          let summary: string;
          if (action === "say") {
            const text = String(body?.text ?? "");
            if (!text.trim() || text.length > 4000) return Response.json({ error: "invalid text" }, { status: 400 });
            entry = { text };
            summary = `${text.length} characters`;
          } else if (action === "gesture") {
            const gesture = String(body?.gesture ?? "");
            const duration = body?.duration ?? 2.5;
            const mirror = body?.mirror ?? false;
            if (!CONVO_GESTURES.has(gesture)) return Response.json({ error: "invalid gesture" }, { status: 400 });
            if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 1 || duration > 6) {
              return Response.json({ error: "duration must be 1–6 seconds" }, { status: 400 });
            }
            if (typeof mirror !== "boolean") return Response.json({ error: "mirror must be boolean" }, { status: 400 });
            entry = { gesture, duration, mirror, toolName: "make_hand_gesture", toolArgs: { gesture, duration, mirror } };
            summary = `${gesture} · ${duration}s${mirror ? " · mirrored" : ""}`;
          } else if (action === "mood") {
            const mood = String(body?.mood ?? "");
            if (!CONVO_MOODS.has(mood)) return Response.json({ error: "invalid mood" }, { status: 400 });
            entry = { mood, toolName: "set_mood", toolArgs: { mood } };
            summary = `mood ${mood}`;
          } else if (action === "expression") {
            const emoji = String(body?.emoji ?? "").trim();
            if (!CONVO_EXPRESSIONS.has(emoji)) return Response.json({ error: "invalid expression" }, { status: 400 });
            entry = { emoji, toolName: "make_facial_expression", toolArgs: { emoji } };
            summary = `expression ${emoji}`;
          } else if (action === "gaze") {
            const target = String(body?.target ?? "");
            const duration = body?.duration ?? 1.5;
            if (!CONVO_GAZE_TARGETS.has(target)) return Response.json({ error: "invalid gaze target" }, { status: 400 });
            if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0.5 || duration > 6) {
              return Response.json({ error: "gaze duration must be 0.5–6 seconds" }, { status: 400 });
            }
            entry = { target, duration, toolName: "look_at", toolArgs: { target, duration } };
            summary = `gaze ${target} · ${duration}s`;
          } else if (action === "idle") {
            const style = String(body?.style ?? "");
            if (!CONVO_IDLE_STYLES.has(style)) return Response.json({ error: "invalid idle style" }, { status: 400 });
            entry = { style, toolName: "set_idle_style", toolArgs: { style } };
            summary = `idle ${style}`;
          } else {
            return Response.json({ error: "unknown action" }, { status: 400 });
          }
          const rev = convoRev();
          if (body?.expectedRevision != null && body.expectedRevision !== rev) {
            return Response.json({ error: "revision conflict", revision: rev }, { status: 409 });
          }
          writeFileSync(`${CONVO}/state.json`, JSON.stringify({ rev: rev + 1 }));
          appendFileSync(OUTBOX, JSON.stringify({ ts: new Date().toISOString(), rev: rev + 1, actor, action, ...entry }) + "\n");
          console.log(`[convo] rev ${rev + 1} ${action}: ${summary}`);
          return Response.json({ ok: true, revision: rev + 1 });
        } catch (e) {
          return Response.json({ error: String(e) }, { status: 400 });
        }
      },
    },

    // Tunnel endpoints in the most proxy-friendly shape possible:
    // /api/rt-<sid>.json — two segments, /api prefix, file extension, no
    // query string, every response short-lived (GET= poll, POST= send,
    // DELETE= close). Static /api routes above take matching precedence.
    "/api/:name": {
      GET: (req) => tunnelHttp(req),
      POST: async (req) => tunnelHttp(req, await req.text().catch(() => "")),
      DELETE: (req) => tunnelHttp(req),
    },

    // WebSocket bridge to a local s2s realtime backend (see UPSTREAM_WS).
    "/rt": (req, server) => {
      logReq("rt-ws", req);
      if (!UPSTREAM_WS) return Response.json({ error: "UPSTREAM_WS not configured." }, { status: 502 });
      if (server.upgrade(req, { data: {} as unknown as undefined })) return;
      return new Response("WebSocket upgrade required", { status: 426 });
    },

    // Fast-poll HTTP tunnel for the s2s realtime protocol — survives proxies
    // that drop WebSocket upgrades and mishandle long-hanging or query-string
    // requests (every request here is a short, 2-segment, query-free exchange,
    // like any ordinary API call). GET returns immediately with whatever is
    // queued upstream; POST sends upstream; DELETE closes.
    "/rt/:sid": {
      GET: (req) => {
        logReq("tunnel-poll", req);
        if (!UPSTREAM_WS) return Response.json({ error: "UPSTREAM_WS not configured." }, { status: 502 });
        const t = getTunnel(req.params.sid);
        return Response.json({ messages: t.queue.splice(0), ended: t.ended });
      },
      POST: async (req) => {
        logReq("tunnel-send", req);
        if (!UPSTREAM_WS) return Response.json({ error: "UPSTREAM_WS not configured." }, { status: 502 });
        const text = await req.text();
        const uploadCheck = validateRealtimeUploadMessage(text);
        if (!uploadCheck.ok) return Response.json({ error: uploadCheck.error }, { status: uploadCheck.status });
        const t = getTunnel(req.params.sid);
        if (t.up && t.up.readyState === WebSocket.OPEN) t.up.send(text);
        else t.out.push(text);
        return Response.json({ ok: true });
      },
      DELETE: (req) => {
        logReq("tunnel-close", req);
        const t = tunnels.get(req.params.sid);
        if (t) {
          try {
            t.up?.close();
          } catch {
            // already gone
          }
          if (t.waiter) {
            const w = t.waiter;
            t.waiter = null;
            w({ messages: t.queue.splice(0), ended: true });
          }
          tunnels.delete(req.params.sid);
        }
        return Response.json({ ok: true });
      },
    },


    // Runtime-loaded assets that must NOT go through the bundler:
    // AudioWorklet modules, the HeadAudio viseme model, and the avatar GLB.
    "/worklets/:name": (req) => staticFile("worklets", req.params.name),
    "/vendor/:name": (req) => staticFile("vendor", req.params.name),
    "/avatars/:name": (req) => staticFile("avatars", req.params.name),
  },

  websocket: {
    // Base64 expands the 64 MiB video cap to <86 MiB. Keep WS frames within
    // the same aggregate ceiling as HTTP and enforce the per-kind caps below.
    maxPayloadLength: MAX_REALTIME_MESSAGE_BYTES,
    open: (ws) => {
      // Dial the upstream s2s backend and bridge frames both ways.
      const state = (ws as unknown as { data: { up?: WebSocket; pending?: (string | ArrayBuffer | Uint8Array)[] } }).data;
      const up = new WebSocket(UPSTREAM_WS);
      up.binaryType = "arraybuffer";
      state.up = up;
      state.pending = [];
      up.addEventListener("open", () => {
        for (const m of state.pending ?? []) up.send(typeof m === "string" ? m : new TextDecoder().decode(m));
        state.pending = [];
      });
      up.addEventListener("message", (e) => ws.send(e.data));
      up.addEventListener("close", () => ws.close());
      up.addEventListener("error", () => ws.close());
    },
    message: (ws, msg) => {
      const state = (ws as unknown as { data: { up?: WebSocket; pending?: (string | ArrayBuffer | Uint8Array)[] } }).data;
      const up = state.up;
      if (!up) return;
      const text = typeof msg === "string" ? msg : new TextDecoder().decode(msg);
      const uploadCheck = validateRealtimeUploadMessage(text);
      if (!uploadCheck.ok) {
        ws.close(uploadCheck.status === 413 ? 1009 : 1008, uploadCheck.error);
        return;
      }
      if (up.readyState === WebSocket.OPEN) up.send(text);
      else (state.pending ??= []).push(text);
    },
    close: (ws) => {
      try {
        const state = (ws as unknown as { data: { up?: WebSocket } }).data;
        state.up?.close();
      } catch {
        // already gone
      }
    },
  },

  development:
    Bun.env.NODE_ENV === "production"
      ? false
      : {
          hmr: true,
          console: true,
        },
});

console.log(`gemma-avatar listening on ${server.url}`);
console.log(
  UPSTREAM
    ? `session backend: ${LOAD_BALANCER_URL ? "load balancer" : "session proxy"} configured`
    : BACKEND_ROUTER_KEY
      ? "session backend: router waiting for backend announcements"
      : "session backend: none — direct mode (or set BACKEND_ROUTER_KEY to enable announcements)",
);
if (process.env.NODE_ENV !== "production") {
  console.warn(
    "⚠️  NODE_ENV is not 'production' — Bun's dev server rejects proxied Host headers " +
      "and the preview will show a white screen. Start with NODE_ENV=production.",
  );
}
