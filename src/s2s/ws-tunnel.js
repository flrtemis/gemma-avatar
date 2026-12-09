// @ts-nocheck
/**
 * HttpTunnelSocket — a WebSocket-shaped transport over plain HTTP, for
 * environments where WebSocket upgrades don't survive a proxy (e.g. some
 * sandbox previews). Downlink is a long-poll GET; uplink is a POST per
 * message. Implements just the WebSocket surface that s2s-ws-client.js uses:
 * addEventListener/removeEventListener, send, close, readyState, binaryType.
 */

/** @param {string} url */
function withSid(url, sid) {
  const base =
    (typeof globalThis.location !== "undefined" && globalThis.location.href) ||
    "http://localhost/";
  // The sid travels as a path segment (…/poll/<sid>), not a query string —
  // some proxies mangle query-string GETs.
  const u = new URL(url.replace(/\/+$/, "") + "/" + sid, base);
  return u;
}

export class HttpTunnelSocket {
  /** @param {string} url Base tunnel URL (http/https), e.g. "/api/rt/poll". */
  constructor(url) {
    this._sid = (crypto.randomUUID?.() ?? String(Math.random()).slice(2));
    this._pollUrl = withSid(url, this._sid).href;
    this._sendUrl = this._pollUrl.replace(/\/poll\//, "/send/");
    this._closeUrl = this._pollUrl.replace(/\/poll\//, "/close/");
    this._listeners = new Map();
    this._pending = Promise.resolve();
    this.readyState = HttpTunnelSocket.CONNECTING;
    this.binaryType = "blob"; // accepted for API compatibility (text only)
    this._closed = false;
    // First poll doubles as the "open" handshake.
    this._pollLoop().then(
      () => {
        if (this.readyState === HttpTunnelSocket.CONNECTING) {
          this.readyState = HttpTunnelSocket.OPEN;
          this._emit("open", {});
        }
      },
      (err) => {
        if (!this._closed) this._emit("error", { error: err });
      },
    );
  }

  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  _emit(type, event) {
    for (const fn of this._listeners.get(type) ?? []) {
      try {
        fn(event);
      } catch (err) {
        console.error(`[tunnel] ${type} listener failed`, err);
      }
    }
  }

  /** @param {string} data */
  send(data) {
    if (this.readyState !== HttpTunnelSocket.OPEN) return;
    // Serialize posts so message order is preserved.
    this._pending = this._pending.then(async () => {
      if (this._closed) return;
      try {
        await fetch(this._sendUrl, { method: "POST", body: data });
      } catch (err) {
        if (!this._closed) this._emit("error", { error: err });
      }
    });
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this.readyState = HttpTunnelSocket.CLOSING;
    fetch(this._closeUrl, { method: "POST" }).catch(() => {});
    this.readyState = HttpTunnelSocket.CLOSED;
    this._emit("close", { code: 1000, reason: "", wasClean: true });
  }

  /** Long-poll loop: each response carries zero or more server messages. */
  async _pollLoop() {
    let failures = 0;
    while (!this._closed) {
      let json;
      // While handshaking, a hung request must fail fast (the server answers an
      // idle poll within 25 s; once open, allow a little more than that).
      const timeoutMs = this.readyState === HttpTunnelSocket.CONNECTING ? 8000 : 30000;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(this._pollUrl, { signal: ctrl.signal });
        if (!resp.ok) throw new Error(`poll failed (${resp.status})`);
        json = await resp.json();
        failures = 0;
      } catch (err) {
        if (this._closed) return;
        failures += 1;
        // Fail fast while still handshaking so connect() can surface an error;
        // once open, transient hiccups just retry.
        if (this.readyState === HttpTunnelSocket.CONNECTING && failures >= 3) {
          this.readyState = HttpTunnelSocket.CLOSED;
          this._emit("error", { error: err });
          return;
        }
        await new Promise((r) => setTimeout(r, 750));
        continue;
      } finally {
        clearTimeout(timer);
      }
      if (this._closed) return;
      if (this.readyState === HttpTunnelSocket.CONNECTING) {
        this.readyState = HttpTunnelSocket.OPEN;
        this._emit("open", {});
      }
      for (const msg of json?.messages ?? []) {
        this._emit("message", { data: String(msg) });
      }
      if (json?.ended && !this._closed) {
        this._closed = true;
        this.readyState = HttpTunnelSocket.CLOSED;
        this._emit("close", { code: 1000, reason: "upstream closed", wasClean: true });
        return;
      }
    }
  }
}
