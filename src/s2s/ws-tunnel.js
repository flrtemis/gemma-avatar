// @ts-nocheck
/**
 * HttpTunnelSocket — a WebSocket-shaped transport over short, plain-HTTP
 * requests, for proxies that drop WebSocket upgrades and mishandle
 * long-hanging or query-string requests.
 *
 * All traffic hits one 2-segment path (`/rt/<sid>`) — the same request shape
 * as ordinary API calls that survive such proxies:
 *   GET    /rt/<sid>  -> poll: returns immediately with queued messages
 *   POST   /rt/<sid>  -> send one client message upstream
 *   DELETE /rt/<sid>  -> close the session
 *
 * Implements just the WebSocket surface that s2s-ws-client.js uses:
 * addEventListener/removeEventListener, send, close, readyState, binaryType.
 */

export class HttpTunnelSocket {
  /** @param {string} url Base tunnel URL (http/https), e.g. "/rt". */
  constructor(url) {
    this._sid = (crypto.randomUUID?.() ?? String(Math.random()).slice(2));
    const base =
      (typeof globalThis.location !== "undefined" && globalThis.location.href) ||
      "http://localhost/";
    this._url = new URL(url.replace(/\/+$/, "") + "/" + this._sid, base).href;
    this._listeners = new Map();
    this._pending = Promise.resolve();
    this.readyState = HttpTunnelSocket.CONNECTING;
    this.binaryType = "blob"; // accepted for API compatibility (text only)
    this._closed = false;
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
        await fetch(this._url, { method: "POST", body: data });
      } catch (err) {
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
        if (!resp.ok) throw new Error(`poll failed (${resp.status})`);
        json = await resp.json();
        failures = 0;
      } catch (err) {
        clearTimeout(timer);
        if (this._closed) return;
        failures += 1;
        // Fail fast while handshaking so connect() surfaces a visible error;
        // once open, transient hiccups just retry.
        if (this.readyState === HttpTunnelSocket.CONNECTING && failures >= 3) {
          this.readyState = HttpTunnelSocket.CLOSED;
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
        this._emit("open", {});
      }
      for (const msg of json?.messages ?? []) {
        this._emit("message", { data: String(msg) });
      }
      if (json?.ended) {
        this._closed = true;
        this.readyState = HttpTunnelSocket.CLOSED;
        this._emit("close", { code: 1000, reason: "upstream closed", wasClean: true });
        return;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }
}
