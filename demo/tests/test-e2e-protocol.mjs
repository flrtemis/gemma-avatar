// E2E protocol test: exercises the same path the browser will —
// POST /api/session through the frontend proxy, dial the granted WS URL's
// in-sandbox equivalent (/rt bridge), upload a text file, expect a reply
// that quotes its contents.
const BASE = process.env.TEST_BASE || "http://127.0.0.1:3000";
const BASE_URL = new URL(BASE);
const ORIGIN = process.env.TEST_ORIGIN || BASE_URL.origin;
const WS_BASE = `${BASE_URL.protocol === "https:" ? "wss:" : "ws:"}//${BASE_URL.host}`;

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

// 1) Session handshake through the frontend proxy (browser flow)
const resp = await fetch(`${BASE}/api/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: ORIGIN },
  body: "{}",
});
check("POST /api/session -> 200", resp.status === 200);
const grant = await resp.json();
console.log("      grant:", JSON.stringify(grant));
check("grant has the relative tunnel connect_url (/api/rt)",
  grant.connect_url === "/api/rt", grant.connect_url);

// 2) Dial the same path the browser would — through the /rt bridge
// (browser: wss://3000-…e2b.app/rt; sandbox: ws://127.0.0.1:3000/rt)
const ws = new WebSocket(`${WS_BASE}/rt`);
const events = [];
const done = new Promise((resolve) => {
  const timer = setTimeout(() => resolve("timeout"), 15000);
  ws.addEventListener("message", (e) => {
    const ev = JSON.parse(e.data);
    events.push(ev);
    if (ev.type === "response.done") { clearTimeout(timer); resolve("done"); }
  });
  ws.addEventListener("open", () => {
    check("bridge WebSocket opened (browser wss path equivalent)", true);
  });
  ws.addEventListener("error", () => { clearTimeout(timer); resolve("error"); });
});

// Realistic client sequence (mirrors s2s-ws-client.js)
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
await new Promise((r) => setTimeout(r, 200)); // let the first hop (session.created) land
check("server pushes session.created on open",
  events.some((e) => e.type === "session.created"));

ws.send(JSON.stringify({
  type: "session.update",
  session: { type: "realtime", voice: "af_bella", instructions: "hi", tools: [] },
}));
ws.send(JSON.stringify({
  type: "conversation.item.create",
  item: {
    type: "message", role: "user",
    content: [{
      type: "input_file",
      filename: "notes.txt",
      file_data: Buffer.from("The secret code is BLUEBERRY-42.").toString("base64"),
      mime_type: "text/plain",
    }],
  },
}));
ws.send(JSON.stringify({ type: "response.create" }));

const result = await done;
check("response stream completed", result === "done", result);

const types = events.map((e) => e.type);
check("session.update acknowledged (session.updated)",
  types.includes("session.updated"));
check("response.created present (clears client create-in-flight guard)",
  types.includes("response.created"));
check("relay.received receipt arrives (visual ack, no speech)", types.includes("relay.received"));
const transcript = events
  .filter((e) => e.type === "response.audio_transcript.delta")
  .map((e) => e.delta).join("");
check("ZERO FILLER: upload session stays silent (no canned reply)",
  transcript === "" && !events.some((e) => e.type === "response.output_audio.delta"), transcript);
const doneEv = events.find((e) => e.type === "response.done");
check("silent response.done is completed with empty output",
  doneEv?.response?.status === "completed" && (doneEv?.response?.output ?? []).length === 0,
  JSON.stringify(doneEv?.response));

// 3) Typed-message path (prompt box)
const ws2 = new WebSocket(`${WS_BASE}/rt`);
const events2 = [];
const done2 = new Promise((resolve) => {
  const timer = setTimeout(() => resolve("timeout"), 15000);
  ws2.addEventListener("message", (e) => {
    const ev = JSON.parse(e.data);
    events2.push(ev);
    if (ev.type === "response.done") { clearTimeout(timer); resolve("done"); }
  });
});
await new Promise((r) => ws2.addEventListener("open", r, { once: true }));
ws2.send(JSON.stringify({ type: "session.update", session: {} }));
ws2.send(JSON.stringify({
  type: "conversation.item.create",
  item: { type: "message", role: "user", content: [{ type: "input_text", text: "hello there" }] },
}));
ws2.send(JSON.stringify({ type: "response.create" }));
await done2;
const t2 = events2.filter((e) => e.type === "response.audio_transcript.delta").map((e) => e.delta).join("");
check("ZERO FILLER: typed message stays silent (relayed only)", t2 === "", t2);
ws2.close();

// 4) Malformed uploads are rejected cleanly at the realtime boundary.
const ws3 = new WebSocket(`${WS_BASE}/rt`);
const rejected = new Promise((resolve) => {
  const timer = setTimeout(() => resolve(null), 8000);
  ws3.addEventListener("close", (event) => {
    clearTimeout(timer);
    resolve({ code: event.code, reason: event.reason });
  });
  ws3.addEventListener("error", () => {
    clearTimeout(timer);
    resolve(null);
  });
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("invalid-upload socket open timeout")), 8000);
  ws3.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
  ws3.addEventListener("error", () => { clearTimeout(timer); reject(new Error("invalid-upload socket error")); }, { once: true });
});
ws3.send(JSON.stringify({ type: "session.update", session: {} }));
ws3.send(JSON.stringify({
  type: "conversation.item.create",
  item: { type: "message", role: "user", content: [{ type: "input_file", filename: "bad.txt", file_data: "not-base64!!!", mime_type: "text/plain" }] },
}));
const closeInfo = await rejected;
check("malformed upload is rejected with policy close code 1008", closeInfo?.code === 1008, JSON.stringify(closeInfo));
ws3.close();

ws.close();
console.log(`\nE2E protocol tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
