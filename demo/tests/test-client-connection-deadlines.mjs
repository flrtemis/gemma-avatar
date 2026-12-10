import assert from "node:assert/strict";
import { S2sWsRealtimeClient } from "../../src/s2s/s2s-ws-client.js";

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const originalAudioWorkletNode = globalThis.AudioWorkletNode;
const originalWindow = globalThis.window;

function response(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function pendingUntilAbort(onStarted = () => {}) {
  return (_url, options = {}) => new Promise((_, reject) => {
    const signal = options.signal;
    onStarted(signal);
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

class FakeWebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    super();
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.binaryType = "blob";
    this.closeCalls = [];
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  send(value) {
    this.sent.push(value);
  }

  message(value) {
    const event = new Event("message");
    Object.defineProperty(event, "data", { value });
    this.dispatchEvent(event);
  }

  close(code = 1000, reason = "") {
    this.closeCalls.push({ code, reason });
    this._dispatchClose(code, reason);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  fail() {
    this.dispatchEvent(new Event("error"));
  }

  remoteClose(code = 1006, reason = "") {
    this._dispatchClose(code, reason);
  }

  _dispatchClose(code, reason) {
    this.readyState = FakeWebSocket.CLOSED;
    const event = new Event("close");
    Object.defineProperties(event, {
      code: { value: code },
      reason: { value: reason },
    });
    this.dispatchEvent(event);
  }
}

class FakeAudioContext {
  constructor() {
    this.state = "running";
    this.destination = {};
    this.audioWorklet = { addModule: async () => {} };
  }

  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
}

class FakeAudioWorkletNode {
  constructor() {
    this.port = { onmessage: null, postMessage() {}, close() {} };
  }

  connect() {}
  disconnect() {}
}

function client(options = {}) {
  return new S2sWsRealtimeClient({ sessionUrl: "/api/session", ...options });
}

async function testSessionRequestTimeoutAbortsFetch() {
  let requestSignal;
  globalThis.fetch = pendingUntilAbort((signal) => { requestSignal = signal; });
  const c = client({ requestTimeoutMs: 20 });
  try {
    await assert.rejects(c.connect(), (error) => error.code === "timeout");
    assert.equal(requestSignal?.aborted, true, "timed-out session fetch is aborted");
  } finally {
    await c.close();
  }
}

async function testSessionRequestSucceedsWithinDeadline() {
  globalThis.fetch = async () => response(200, {
    session_id: "session-granted",
    connect_url: "wss://backend.example.test/realtime",
    websocket_url: "wss://backend.example.test/realtime",
    session_token: "test-only",
    pending_timeout_s: 60,
  });
  const c = client({ requestTimeoutMs: 1_000 });
  try {
    const result = await c._postSession();
    assert.equal(result.state, "granted");
    assert.equal(result.grant.sessionId, "session-granted");
  } finally {
    await c.close();
  }
}

async function testCloseCancelsSessionRequestImmediately() {
  let requestSignal;
  let requestStarted;
  const started = new Promise((resolve) => { requestStarted = resolve; });
  globalThis.fetch = pendingUntilAbort((signal) => {
    requestSignal = signal;
    requestStarted();
  });
  const c = client({ requestTimeoutMs: 10_000 });
  const connecting = c.connect();
  const rejected = assert.rejects(connecting, (error) => error.code === "aborted");
  await started;
  await c.close();
  await rejected;
  assert.equal(requestSignal?.aborted, true, "close aborts the active session fetch");
}

async function testLateMicGrantIsStoppedAfterClose() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  let resolveMic;
  const mic = new Promise((resolve) => { resolveMic = resolve; });
  let stopped = false;
  const c = new S2sWsRealtimeClient({
    directUrl: "wss://backend.example.test/realtime",
    acquireMic: () => mic,
  });
  const connecting = c.connect();
  const rejected = assert.rejects(connecting, (error) => error.code === "aborted");
  await c.close();
  resolveMic({ getTracks: () => [{ stop: () => { stopped = true; } }] });
  await rejected;
  assert.equal(stopped, true, "late microphone permission does not leak a live track");
  assert.equal(FakeWebSocket.instances.length, 0, "cancelled setup never dials the backend");
}

async function testCloseCancelsQueuePoll() {
  let calls = 0;
  let pollSignal;
  let pollStarted;
  const started = new Promise((resolve) => { pollStarted = resolve; });
  globalThis.fetch = (url, options = {}) => {
    calls += 1;
    if (calls === 1) return Promise.resolve(response(200, {
      state: "queued", queue_id: "q-test", position: 1, poll_interval_s: 1,
    }));
    pollSignal = options.signal;
    pollStarted();
    return pendingUntilAbort()(url, options);
  };
  const c = client({ requestTimeoutMs: 10_000 });
  c._queueSleep = async () => {};
  const connecting = c.connect();
  const rejected = assert.rejects(connecting, (error) => error.code === "aborted");
  await started;
  await c.close();
  await rejected;
  assert.equal(pollSignal?.aborted, true, "close aborts the active queue fetch");
}

async function testQueuePollTimeoutRetriesWithoutLosingTicket() {
  let calls = 0;
  let firstSignal;
  globalThis.fetch = (_url, options = {}) => {
    calls += 1;
    if (calls === 1) {
      firstSignal = options.signal;
      return pendingUntilAbort()(_url, options);
    }
    return Promise.resolve(response(200, {
      session_id: "session-test",
      connect_url: "wss://backend.example.test/realtime",
      websocket_url: "wss://backend.example.test/realtime",
      session_token: "test-only",
      pending_timeout_s: 60,
    }));
  };
  const c = client({ requestTimeoutMs: 20 });
  c._queueSleep = async () => {};
  try {
    const grant = await c._pollQueue({ queueId: "q-test", position: 1, pollIntervalS: 1 });
    assert.equal(grant.sessionId, "session-test");
    assert.equal(calls, 2, "a timed-out poll is retried once");
    assert.equal(firstSignal?.aborted, true, "timed-out queue fetch is aborted");
  } finally {
    await c.close();
  }
}

async function testWebSocketOpeningDeadlineClosesSocket() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  const c = client({ webSocketOpenTimeoutMs: 20 });
  try {
    await assert.rejects(
      c._openWebSocket("wss://backend.example.test/realtime"),
      (error) => error.code === "timeout",
    );
    assert.equal(FakeWebSocket.instances[0].closeCalls.length, 1, "timed-out socket is closed");
  } finally {
    await c.close();
  }
}

async function testConnectWaitsForSessionCreated() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  globalThis.window = { location: { href: "https://preview.example.test/" } };
  const c = new S2sWsRealtimeClient({
    directUrl: "wss://backend.example.test/realtime",
    micStream: {},
    audioContext: new FakeAudioContext(),
    sessionReadyTimeoutMs: 100,
  });
  try {
    const connecting = c.connect();
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message(JSON.stringify({ type: "session.created", session: {} }));
    await connecting;
    assert.equal(c.status, "connected", "connect resolves after the server session is ready");
    assert.ok(ws.sent.some((value) => JSON.parse(value).type === "session.update"));
  } finally {
    await c.close();
  }
}

async function testMissingSessionCreatedTimesOutAndClosesSocket() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  globalThis.window = { location: { href: "https://preview.example.test/" } };
  const c = new S2sWsRealtimeClient({
    directUrl: "wss://backend.example.test/realtime",
    micStream: {},
    audioContext: new FakeAudioContext(),
    webSocketOpenTimeoutMs: 1_000,
    sessionReadyTimeoutMs: 20,
  });
  try {
    const connecting = c.connect();
    const rejected = assert.rejects(connecting, (error) => error.code === "timeout");
    FakeWebSocket.instances[0].open();
    await rejected;
    assert.equal(
      FakeWebSocket.instances[0].closeCalls[0]?.reason,
      "session handshake timed out",
      "a transport with no server hello is closed",
    );
  } finally {
    await c.close();
  }
}

async function testServerCloseAfterOpenRejectsReadiness() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  globalThis.window = { location: { href: "https://preview.example.test/" } };
  const c = new S2sWsRealtimeClient({
    directUrl: "wss://backend.example.test/realtime",
    micStream: {},
    audioContext: new FakeAudioContext(),
    webSocketOpenTimeoutMs: 1_000,
    sessionReadyTimeoutMs: 10_000,
  });
  try {
    const connecting = c.connect();
    const rejected = assert.rejects(connecting, (error) => error.code === "connect-failed");
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.remoteClose(1011, "no session hello");
    await rejected;
  } finally {
    await c.close();
  }
}

async function testCloseCancelsSessionReadyWait() {
  const c = client({ sessionReadyTimeoutMs: 10_000 });
  const waiting = c._waitForSessionCreated();
  const rejected = assert.rejects(waiting, (error) => error.code === "aborted");
  await c.close();
  await rejected;
}

async function testSocketCloseBeforeOpenRejectsAndClientCloseCancels() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  const c = client({ webSocketOpenTimeoutMs: 10_000 });
  const opening = c._openWebSocket("wss://backend.example.test/realtime");
  const rejected = assert.rejects(opening, (error) => error.code === "aborted");
  await c.close();
  await rejected;
  assert.equal(FakeWebSocket.instances[0].closeCalls.length, 1, "client close closes the pending socket");
}

async function testRemoteCloseBeforeOpenRejects() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  const c = client({ webSocketOpenTimeoutMs: 10_000 });
  try {
    const opening = c._openWebSocket("wss://backend.example.test/realtime");
    FakeWebSocket.instances[0].remoteClose(1011, "backend unavailable");
    await assert.rejects(opening, (error) => error.code === "connect-failed");
  } finally {
    await c.close();
  }
}

async function testSocketErrorBeforeOpenClosesSocket() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  const c = client({ webSocketOpenTimeoutMs: 10_000 });
  const originalConsoleError = console.error;
  console.error = () => {}; // the fake error is expected in this scenario
  try {
    const opening = c._openWebSocket("wss://backend.example.test/realtime");
    FakeWebSocket.instances[0].fail();
    await assert.rejects(opening, /WebSocket failed to open/);
    assert.equal(FakeWebSocket.instances[0].closeCalls.length, 1, "failed opening is torn down");
  } finally {
    console.error = originalConsoleError;
    await c.close();
  }
}

async function testOpenClearsDeadline() {
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  const c = client({ webSocketOpenTimeoutMs: 20 });
  const opening = c._openWebSocket("wss://backend.example.test/realtime");
  FakeWebSocket.instances[0].open();
  await opening;
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(FakeWebSocket.instances[0].closeCalls.length, 0, "successful open clears its deadline");
  await c.close();
}

try {
  await testSessionRequestTimeoutAbortsFetch();
  await testSessionRequestSucceedsWithinDeadline();
  await testCloseCancelsSessionRequestImmediately();
  await testLateMicGrantIsStoppedAfterClose();
  await testCloseCancelsQueuePoll();
  await testQueuePollTimeoutRetriesWithoutLosingTicket();
  await testWebSocketOpeningDeadlineClosesSocket();
  await testConnectWaitsForSessionCreated();
  await testMissingSessionCreatedTimesOutAndClosesSocket();
  await testServerCloseAfterOpenRejectsReadiness();
  await testCloseCancelsSessionReadyWait();
  await testSocketCloseBeforeOpenRejectsAndClientCloseCancels();
  await testRemoteCloseBeforeOpenRejects();
  await testSocketErrorBeforeOpenClosesSocket();
  await testOpenClearsDeadline();
  console.log("Connection deadline tests: 15 scenarios passed");
} finally {
  globalThis.fetch = originalFetch;
  if (originalWebSocket === undefined) delete globalThis.WebSocket;
  else globalThis.WebSocket = originalWebSocket;
  if (originalAudioWorkletNode === undefined) delete globalThis.AudioWorkletNode;
  else globalThis.AudioWorkletNode = originalAudioWorkletNode;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
}
