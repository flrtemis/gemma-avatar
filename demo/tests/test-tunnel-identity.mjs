import assert from "node:assert/strict";
import { HttpTunnelSocket } from "../../src/s2s/ws-tunnel.js";

const originalFetch = globalThis.fetch;
const originalLocation = globalThis.location;
const originalRandom = Math.random;
const originalTrace = globalThis.__gemmaTrace;
const requestedUrls = [];
const traces = [];

globalThis.__gemmaTrace = (tag, data) => traces.push({ tag, data });
globalThis.location = { href: "https://preview.example.test/" };
Object.defineProperty(globalThis, "fetch", {
  configurable: true,
  value: async (url, options = {}) => {
    requestedUrls.push({ url: String(url), method: options.method ?? "GET" });
    return { ok: true, json: async () => ({ messages: [], ended: false }) };
  },
});
// A broken/non-cryptographic generator should not make IDs repeat.
Math.random = () => 0;

try {
  const first = new HttpTunnelSocket("/api/rt");
  const second = new HttpTunnelSocket("/api/rt");
  const urls = [first._url, second._url];

  assert.match(new URL(urls[0]).pathname, /^\/api\/rt-s[0-9a-f]{32}\.json$/);
  assert.match(new URL(urls[1]).pathname, /^\/api\/rt-s[0-9a-f]{32}\.json$/);
  assert.notEqual(urls[0], urls[1], "simultaneous tunnel IDs must be distinct");
  assert.equal(first._sid.length, 33, "ID uses 128 random bits plus the route-safe prefix");
  assert.equal(JSON.stringify(traces).includes(first._sid), false, "trace data never contains the bearer SID");
  assert.equal(JSON.stringify(traces).includes(first._url), false, "trace data never contains the tunnel URL");

  first.close();
  second.close();
  console.log("Tunnel identity tests: 6 assertions passed");
} finally {
  globalThis.fetch = originalFetch;
  if (originalLocation === undefined) delete globalThis.location;
  else globalThis.location = originalLocation;
  if (originalTrace === undefined) delete globalThis.__gemmaTrace;
  else globalThis.__gemmaTrace = originalTrace;
  Math.random = originalRandom;
}
