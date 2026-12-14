// @ts-nocheck
/**
 * HttpTunnelSocket — a WebSocket-shaped transport over short, plain-HTTP
 * requests, for proxies that drop WebSocket upgrades and mishandle
 * long-hanging or query-string requests.
 *
 * All traffic hits one URL shaped exactly like ordinary API calls that
 * survive such proxies — `<base>-<sid>.json`, e.g. `/api/rt-s1a2b.json`:
 *   GET    -> poll: returns immediately with queued messages
 *   POST   -> send one client message upstream
 *   DELETE -> close the session
 *
 * Implements just the WebSocket surface that s2s-ws-client.js uses:
 * addEventListener/removeEventListener, send, close, readyState, binaryType.
 */

/** @param {string} tag @param {object} [data] */
function trace(tag, data) {
  try {
    globalThis.__gemmaTrace?.(tag, data ?? {});
  } catch {
    // never let tracing break the transport
  }
}

export class HttpTunnelSocket {
  /** @param {string} url Base tunnel URL (http/https), e.g. "/api/rt". */
  constructor(url) {
    // Tunnel paths are bearer capabilities: anyone who guesses an active ID
    // can read or inject its conversation traffic. Use the full CSPRNG output,
    // not Math.random() or a short identifier (which also risks collisions at
    // scale). The server accepts alphanumeric suffixes, so lowercase hex keeps
    // the existing URL shape unchanged.
    const random = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
    this._sid = "s" + id;
    const base =
      (typeof globalThis.location !== "undefined" && globalThis.location.href) ||
      "http://localhost/";
    this._url = new URL(
      url.replace(/\/+$/, "").replace(/\.json$/, "") + "-" + this._sid + ".json",
      base,
    ).href;
    this._listeners = new Map();
    this._pending = Promise.resolve();
    this.readyState = HttpTunnelSocket.CONNECTING;
    this.binaryType = "blob"; // accepted for API compatibility (text only)
    this._closed = false;
    this._polls = 0;
    // The tunnel path carries a bearer capability; do not include it in traces.
    trace("tunnel-new", {});
    this._loop();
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
        console.error(`[tunnel] ${type} listener failed (${err?.name ?? "Error"})`);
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
        const resp = await fetch(this._url, { method: "POST", body: data });
        if (!resp.ok) trace("tunnel-send-failed", { status: resp.status });
      } catch (err) {
        trace("tunnel-send-error", { errorName: err?.name ?? "Error" });
        if (!this._closed) this._emit("error", { error: err });
      }
    });
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this.readyState = HttpTunnelSocket.CLOSING;
    fetch(this._url, { method: "DELETE" }).catch(() => {});
    this.readyState = HttpTunnelSocket.CLOSED;
    trace("tunnel-close", { polls: this._polls });
    this._emit("close", { code: 1000, reason: "", wasClean: true });
  }

  /**
   * Fast-poll loop: every request is short-lived (returns immediately with
   * whatever is queued) so no proxy request timeout can eat the session.
   */
  async _loop() {
    let failures = 0;
    while (!this._closed) {
      let json;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const resp = await fetch(this._url, { signal: ctrl.signal });
        if (!resp.ok) throw new Error(`poll failed (HTTP ${resp.status})`);
        json = await resp.json();
        failures = 0;
        this._polls += 1;
      } catch (err) {
        clearTimeout(timer);
        if (this._closed) return;
        failures += 1;
        trace("tunnel-poll-fail", { errorName: err?.name ?? "Error", failures });
        // Fail fast while handshaking so connect() surfaces a visible error;
        // once open, transient hiccups just retry.
        if (this.readyState === HttpTunnelSocket.CONNECTING && failures >= 3) {
          this.readyState = HttpTunnelSocket.CLOSED;
          trace("tunnel-give-up", { failures });
          this._emit("error", { error: err });
          return;
        }
        await new Promise((r) => setTimeout(r, 750));
        continue;
      }
      clearTimeout(timer);
      if (this._closed) return;
      if (this.readyState === HttpTunnelSocket.CONNECTING) {
        this.readyState = HttpTunnelSocket.OPEN;
        trace("tunnel-open", { polls: this._polls });
        this._emit("open", {});
      }
      for (const msg of json?.messages ?? []) {
        this._emit("message", { data: String(msg) });
      }
      if (json?.ended) {
        this._closed = true;
        this.readyState = HttpTunnelSocket.CLOSED;
        trace("tunnel-ended", { polls: this._polls });
        this._emit("close", { code: 1000, reason: "upstream closed", wasClean: true });
        return;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }
}
