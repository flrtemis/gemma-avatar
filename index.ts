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

const LOAD_BALANCER_URL = (Bun.env.LOAD_BALANCER_URL ?? "").trim().replace(/\/$/, "");
const SESSION_PROXY_URL = (Bun.env.SESSION_PROXY_URL ?? "").trim().replace(/\/$/, "");
const UPSTREAM = LOAD_BALANCER_URL || SESSION_PROXY_URL;
/** Optional WebSocket upstream bridged at /rt (e.g. ws://127.0.0.1:8765/v1/realtime),
 *  so a browser reaching this server over https/wss can talk to a local s2s backend. */
const UPSTREAM_WS = (Bun.env.UPSTREAM_WS ?? "").trim();
const PORT = Number(Bun.env.PORT ?? 3000);

/** One line per request so proxied traffic is observable while debugging. */
function logReq(tag: string, req: Request) {
  const u = new URL(req.url);
  console.log(`[http] ${tag} ${req.method} ${u.pathname}${u.search}`);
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

function getTunnel(sid: string) {
  let t = tunnels.get(sid);
  if (t) return t;
  t = { up: null, queue: [], out: [], ended: false, waiter: null };
  tunnels.set(sid, t);
  const up = new WebSocket(UPSTREAM_WS);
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

function staticFile(dir: string, name: string): Response {
  // Route params never contain "/", so `name` is a single path segment.
  const file = Bun.file(`${import.meta.dir}/public/${dir}/${name}`);
  return new Response(file);
}

const server = Bun.serve({
  port: PORT,
  routes: {
    "/": index,

    "/api/config": {
      GET: (req) => {
        logReq("config", req);
        return Response.json({
          lb: Boolean(UPSTREAM),
          allowDirect: !UPSTREAM,
        });
      },
    },

    "/api/session": {
      POST: async (req) => {
        if (!UPSTREAM) return Response.json({ error: "Not configured." }, { status: 404 });
        try {
          return await proxy("/session", req, { method: "POST", body: "{}" });
        } catch (err) {
          console.warn("session handshake failed:", err);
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

    // WebSocket bridge to a local s2s realtime backend (see UPSTREAM_WS).
    "/rt": (req, server) => {
      logReq("rt-ws", req);
      if (!UPSTREAM_WS) return Response.json({ error: "UPSTREAM_WS not configured." }, { status: 502 });
      if (server.upgrade(req, { data: {} })) return;
      return new Response("WebSocket upgrade required", { status: 426 });
    },

    // Long-poll tunnel variant of the bridge (works through any HTTP proxy).
    // Sid is a path segment — some proxies mangle query-string GETs.
    "/api/rt/poll/:sid": async (req) => {
      logReq("tunnel-poll", req);
      if (!UPSTREAM_WS) return Response.json({ error: "UPSTREAM_WS not configured." }, { status: 502 });
      const t = getTunnel(req.params.sid);
      if (t.queue.length > 0 || t.ended) {
        return Response.json({ messages: t.queue.splice(0), ended: t.ended });
      }
      const payload = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (t.waiter) {
            t.waiter = null;
            resolve({ messages: [], ended: t.ended });
          }
        }, 25000);
        t.waiter = (p) => {
          clearTimeout(timer);
          resolve(p);
        };
      });
      return Response.json(payload);
    },
    "/api/rt/send/:sid": async (req) => {
      logReq("tunnel-send", req);
      const t = getTunnel(req.params.sid);
      const text = await req.text();
      if (t.up && t.up.readyState === WebSocket.OPEN) t.up.send(text);
      else t.out.push(text);
      return Response.json({ ok: true });
    },
    "/api/rt/close/:sid": (req) => {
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

    // Runtime-loaded assets that must NOT go through the bundler:
    // AudioWorklet modules, the HeadAudio viseme model, and the avatar GLB.
    "/worklets/:name": (req) => staticFile("worklets", req.params.name),
    "/vendor/:name": (req) => staticFile("vendor", req.params.name),
    "/avatars/:name": (req) => staticFile("avatars", req.params.name),
  },

  websocket: {
    open: (ws) => {
      // Dial the upstream s2s backend and bridge frames both ways.
      const up = new WebSocket(UPSTREAM_WS);
      up.binaryType = "arraybuffer";
      ws.data.up = up;
      ws.data.pending = [];
      up.addEventListener("open", () => {
        for (const m of ws.data.pending ?? []) up.send(typeof m === "string" ? m : new TextDecoder().decode(m));
        ws.data.pending = [];
      });
      up.addEventListener("message", (e) => ws.send(e.data));
      up.addEventListener("close", () => ws.close());
      up.addEventListener("error", () => ws.close());
    },
    message: (ws, msg) => {
      const up = /** @type {WebSocket} */ (ws.data.up);
      if (!up) return;
      if (up.readyState === WebSocket.OPEN) up.send(typeof msg === "string" ? msg : new TextDecoder().decode(msg));
      else (ws.data.pending ??= []).push(msg);
    },
    close: (ws) => {
      try {
        /** @type {WebSocket} */ (ws.data.up)?.close();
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
    ? `session backend: ${LOAD_BALANCER_URL ? "load balancer" : "session proxy"} (${UPSTREAM})`
    : "session backend: none — direct mode (set LOAD_BALANCER_URL or SESSION_PROXY_URL)",
);
