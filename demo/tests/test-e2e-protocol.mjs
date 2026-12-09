// E2E protocol test: exercises the same path the browser will —
// POST /api/session through the frontend proxy, dial the granted WS URL's
// in-sandbox equivalent (/rt bridge), upload a text file, expect a reply
// that quotes its contents.
const BASE = "http://127.0.0.1:3000";
const ORIGIN = "https://3000-iincsnl5c45rkt7z5tose.e2b.app"; // as the preview browser sends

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
const ws = new WebSocket("ws://127.0.0.1:3000/rt");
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
check("transcript deltas streamed (drives subtitles)",
  types.some((t) => t === "response.audio_transcript.delta"));
const transcript = events
  .filter((e) => e.type === "response.audio_transcript.delta")
  .map((e) => e.delta).join("");
console.log("      transcript:", JSON.stringify(transcript));
check("REPLY QUOTES THE UPLOADED FILE CONTENTS (end-to-end proof)",
  transcript.includes("notes.txt") && transcript.includes("BLUEBERRY-42"), transcript);
const doneEv = events.find((e) => e.type === "response.done");
check("response.done carries full transcript (extractResponseTranscript)",
  doneEv?.response?.output?.[0]?.content?.[0]?.transcript === transcript.trim() ||
  (doneEv?.response?.output?.[0]?.content?.[0]?.transcript ?? "").includes("BLUEBERRY-42"),
  JSON.stringify(doneEv?.response?.output?.[0]?.content?.[0]));
check("audio deltas sent (PCM16 base64)", events.some((e) => e.type === "response.output_audio.delta"));

// 3) Typed-message path (prompt box)
const ws2 = new WebSocket("ws://127.0.0.1:3000/rt");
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
check("typed message gets a spoken reply", t2.includes("hello there"), t2);
ws2.close();

// 4) Regression: empty/invalid uploads don't crash the mock
const ws3 = new WebSocket("ws://127.0.0.1:3000/rt");
const events3 = [];
const done3 = new Promise((resolve) => {
  const timer = setTimeout(() => resolve("timeout"), 15000);
  ws3.addEventListener("message", (e) => {
    const ev = JSON.parse(e.data);
    events3.push(ev);
    if (ev.type === "response.done") { clearTimeout(timer); resolve("done"); }
  });
});
await new Promise((r) => ws3.addEventListener("open", r, { once: true }));
ws3.send(JSON.stringify({ type: "session.update", session: {} }));
ws3.send(JSON.stringify({
  type: "conversation.item.create",
  item: { type: "message", role: "user", content: [{ type: "input_file", filename: "bad.zip", file_data: "not-base64!!!", mime_type: "application/zip" }] },
}));
ws3.send(JSON.stringify({ type: "response.create" }));
check("binary/garbage upload handled gracefully", (await done3) === "done");
ws3.close();

ws.close();
console.log(`\nE2E protocol tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
