/** Transport-only backend registry. No model, persona or inference knowledge. */
export class BackendRouter {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.backends = new Map();
    this.grants = new Map();
    this.sequence = 0;
  }

  register(input) {
    const { id, realtimeUrl, demoVoice = false, ttlSeconds = 60 } = input ?? {};
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error("invalid backend id");
    const url = new URL(realtimeUrl);
    if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error("realtimeUrl must be ws(s), without embedded credentials or fragment");
    }
    if (typeof demoVoice !== "boolean") throw new Error("demoVoice must be boolean");
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 10 || ttlSeconds > 300) throw new Error("ttlSeconds must be 10–300");
    this.prune();
    if (!this.backends.has(id) && this.backends.size >= 32) throw new Error("registry full");
    this.backends.set(id, { id, realtimeUrl: url.href, demoVoice, order: ++this.sequence, expiresAt: this.now() + ttlSeconds * 1000 });
    return { id, expiresAt: this.backends.get(id).expiresAt };
  }

  prune() {
    for (const [id, b] of this.backends) if (b.expiresAt <= this.now()) this.backends.delete(id);
    for (const [id, g] of this.grants) if (g.expiresAt <= this.now()) this.grants.delete(id);
  }

  available() {
    this.prune();
    return this.backends.size > 0;
  }

  grant() {
    this.prune();
    // Most recently announced/renewed backend wins for NEW sessions only.
    const b = [...this.backends.values()].sort((a, b) => b.order - a.order)[0];
    if (!b) return null;
    if (this.grants.size >= 1024) throw new Error("too many pending sessions");
    const token = "r" + crypto.randomUUID().replaceAll("-", "");
    this.grants.set(token, { ...b, expiresAt: this.now() + 60000 });
    return { connect_url: `/api/${token}`, demo_voice: b.demoVoice };
  }

  claim(token) {
    this.prune();
    const grant = this.grants.get(token);
    this.grants.delete(token);
    return grant?.realtimeUrl ?? null;
  }
}
