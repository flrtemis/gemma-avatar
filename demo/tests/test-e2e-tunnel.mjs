// E2E over the HTTP tunnel — the exact path the preview browser takes:
// POST /api/session (frontend proxy) -> connect_url -> HttpTunnelSocket
// (the real shim from src/s2s/ws-tunnel.js) -> /rt-poll + /rt-send ->
// frontend tunnel -> WS bridge -> demo backend -> reply quoting the file.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HttpTunnelSocket } from "../../src/s2s/ws-tunnel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = process.env.TEST_BASE || "http://127.0.0.1:3000";
const ORIGIN = process.env.TEST_ORIGIN || new URL(BASE).origin;
const S2S_BASE = process.env.TEST_S2S_BASE || "http://127.0.0.1:8765";
function resolveProjectPath(value) {
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}
const BACKEND_CONVO_DIR = process.env.TEST_BACKEND_CONVO_DIR;
const INDEX_CONVO_DIR = process.env.TEST_INDEX_CONVO_DIR;
if (!BACKEND_CONVO_DIR || !INDEX_CONVO_DIR) {
  console.error("Set TEST_BACKEND_CONVO_DIR and TEST_INDEX_CONVO_DIR to an isolated shared directory before running this mutating E2E suite.");
  process.exit(2);
}
const BACKEND_CONVO_ROOT = resolveProjectPath(BACKEND_CONVO_DIR);
const INDEX_CONVO_ROOT = resolveProjectPath(INDEX_CONVO_DIR);
if (BACKEND_CONVO_ROOT !== INDEX_CONVO_ROOT) {
  console.error("The paired mock backend and index must share one isolated convo directory; pass the same path in both TEST_*_CONVO_DIR variables.");
  process.exit(2);
}
if (BACKEND_CONVO_ROOT === path.resolve(ROOT, ".convo")) {
  console.error("Refusing to mutate the repository .convo directory; use a temporary shared convo directory.");
  process.exit(2);
}
const INBOX = path.join(BACKEND_CONVO_ROOT, "inbox.jsonl");
const OUTBOX = path.join(BACKEND_CONVO_ROOT, "outbox.jsonl");
const INDEX_KEY = path.join(INDEX_CONVO_ROOT, "key.txt");

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

// 1) Session handshake exactly as the browser does it
const resp = await fetch(`${BASE}/api/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: ORIGIN },
  body: "{}",
});
check("POST /api/session -> 200", resp.status === 200);
const grant = await resp.json();
console.log("      grant:", JSON.stringify(grant));
check("grant points at the HTTP tunnel (relative /api/rt)",
  grant.connect_url === "/api/rt", grant.connect_url);
check("grant announces the demo voice (demo_voice: true)", grant.demo_voice === true, JSON.stringify(grant));

// 1b) Standalone paperclip: conversation-style upload over proven relative POSTs
const af = await fetch(`${BASE}/api/analyze-file`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: ORIGIN },
  body: JSON.stringify({
    filename: "notes.txt",
    mime_type: "text/plain",
    file_data: Buffer.from("The secret code is BLUEBERRY-42.").toString("base64"),
  }),
});
check("POST /api/analyze-file -> 200", af.status === 200);
const afJson = await af.json();
check("STANDALONE PAPERCLIP: silent receipt, no canned reply (zero filler)",
  afJson.received === true && afJson.reply === undefined,
  JSON.stringify(afJson));

// 1c) Trace endpoint swallows events (flight recorder channel)
const tr = await fetch(`${BASE}/api/trace`, {
  method: "POST",
  headers: { "X-Trace-Tag": "selftest", Origin: ORIGIN },
});
check("POST /api/trace -> 200", tr.status === 200);

// 2) Drive the REAL HttpTunnelSocket against the in-sandbox equivalent URL
async function tunnelSession(steps, base = `${BASE}/api/rt`) {
  const events = [];
  const sock = new HttpTunnelSocket(base);
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), 20000);
    sock.addEventListener("message", (e) => {
      const ev = JSON.parse(e.data);
      events.push(ev);
      if (ev.type === "response.done") { clearTimeout(timer); resolve("done"); }
    });
    sock.addEventListener("error", () => { clearTimeout(timer); resolve("error"); });
    sock.addEventListener("close", () => { clearTimeout(timer); resolve("close"); });
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("tunnel open timeout")), 8000);
    sock.addEventListener("open", () => { clearTimeout(t); resolve(); });
    sock.addEventListener("error", (e) => { clearTimeout(t); reject(e.error ?? new Error("tunnel error")); });
  });
  for (const msg of steps) sock.send(JSON.stringify(msg));
  const result = await done;
  sock.close();
  return { result, events };
}

const fileMsgs = [
  { type: "session.update", session: { type: "realtime", voice: "af_bella", instructions: "hi", tools: [] } },
  {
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
  },
  { type: "response.create" },
];
const { result, events } = await tunnelSession(fileMsgs);
check("tunnel session ran to response.done", result === "done", result);
const types = events.map((e) => e.type);
check("session.created arrives over the tunnel", types.includes("session.created"));
check("session.update acknowledged (session.updated)", types.includes("session.updated"));
check("response.created present (client create-in-flight guard)", types.includes("response.created"));
check("relay.received receipt arrives (visual ack, no speech)", types.includes("relay.received"));
const transcript = events
  .filter((e) => e.type === "response.audio_transcript.delta")
  .map((e) => e.delta).join("");
check("ZERO FILLER: file upload gets no canned reply (silent response)",
  transcript === "" && !events.some((e) => e.type === "response.output_audio.delta"), transcript);
const doneEv = events.find((e) => e.type === "response.done");
check("silent response.done is completed with empty output",
  doneEv?.response?.status === "completed" && (doneEv?.response?.output ?? []).length === 0,
  JSON.stringify(doneEv?.response));

// 3) Typed message
const { result: r2, events: e2 } = await tunnelSession([
  { type: "session.update", session: {} },
  { type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "hello there" }] } },
  { type: "response.create" },
]);
const t2 = e2.filter((e) => e.type === "response.audio_transcript.delta").map((e) => e.delta).join("");
check("ZERO FILLER: typed message stays silent (relayed to inbox only)", r2 === "done" && t2 === "", t2);

// 4) Garbage upload survives
const { result: r3 } = await tunnelSession([
  { type: "session.update", session: {} },
  { type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_file", filename: "bad.zip", file_data: "not-base64!!!", mime_type: "application/zip" }] } },
  { type: "response.create" },
]);
check("garbage upload handled gracefully over the tunnel", r3 === "done", r3);

// 5) DIRECT-MODE tunnel: the same shim against the demo backend itself, as if
// the settings dialog pointed at https://<demo-host>/v1/realtime through a
// proxy that drops WebSockets. No session POST — the tunnel IS the endpoint.
const { result: r4, events: e4 } = await tunnelSession(
  [
    { type: "session.update", session: { type: "realtime", voice: "af_bella" } },
    { type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "direct mode hello" }] } },
    { type: "response.create" },
  ],
  `${S2S_BASE}/v1/realtime`,
);
const sc = e4.find((e) => e.type === "session.created");
check("direct-mode tunnel: session.created announces demo_voice",
  sc?.session?.demo_voice === true, JSON.stringify(sc?.session ?? {}));
const t4 = e4.filter((e) => e.type === "response.audio_transcript.delta").map((e) => e.delta).join("");
check("direct-mode tunnel: silent relay ack flows without any session POST",
  r4 === "done" && t4 === "" && e4.some((e) => e.type === "relay.received"), `${r4} ${t4}`);

// 6) AGENT RELAY: user words land in .convo/inbox.jsonl; agent replies in
// .convo/outbox.jsonl are spoken as follow-up responses on live sessions.
{
  const fs = await import("node:fs");
  const inboxRaw = fs.existsSync(INBOX) ? fs.readFileSync(INBOX, "utf8") : "";
  check("relay: uploaded file text reaches the agent inbox",
    inboxRaw.includes("BLUEBERRY-42"), "inbox lacks the upload");

  const events = [];
  const sock = new HttpTunnelSocket(`${BASE}/api/rt`);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("tunnel open timeout")), 8000);
    sock.addEventListener("open", () => { clearTimeout(t); resolve(); });
    sock.addEventListener("error", (e) => { clearTimeout(t); reject(e.error ?? new Error("tunnel error")); });
  });
  sock.addEventListener("message", (e) => events.push(JSON.parse(e.data)));
  sock.send(JSON.stringify({ type: "session.update", session: {} }));
  const marker = "The handler read your notes.txt file and it says: The secret code is BLUEBERRY-42.";
  fs.appendFileSync(OUTBOX, JSON.stringify({ text: marker }) + "\n");
  const deadline = Date.now() + 10000;
  const transcriptOf = (ev) => ev.response?.output?.[0]?.content?.[0]?.transcript ?? "";
  const spokenTranscript = () => events
    .filter((ev) => ev.type === "response.audio_transcript.delta")
    .map((ev) => ev.delta).join("");
  while (Date.now() < deadline && !spokenTranscript().includes("BLUEBERRY-42")) {
    await new Promise((r) => setTimeout(r, 250));
  }
  check("AGENT REPLY QUOTES THE UPLOADED FILE CONTENTS (spoken, end-to-end)",
    spokenTranscript().includes("notes.txt") && spokenTranscript().includes("BLUEBERRY-42"),
    spokenTranscript());
  check("audio deltas delivered over the tunnel for the agent reply",
    events.some((ev) => ev.type === "response.output_audio.delta"));
  const hit = events.find((ev) => ev.type === "response.done" && transcriptOf(ev).includes("BLUEBERRY-42"));
  check("relay: response.done carries the full agent transcript", Boolean(hit),
    JSON.stringify(events.map((ev) => ev.type).slice(-8)));
  sock.close();

  // 7) COMMON GROUND METHOD: observe + validated/revisioned agent actions.
  {
    const key = fs.readFileSync(INDEX_KEY, "utf8").trim();
    const st = await fetch(`${BASE}/api/convo-state`, { headers: { "X-Convo-Key": key } });
    const stJson = await st.json();
    check("convoctl observe: revision + events + presence",
      st.status === 200 && typeof stJson.revision === "number" &&
      Array.isArray(stJson.events) && typeof stJson.presence?.activeSessions === "number",
      JSON.stringify(stJson).slice(0, 140));
    const bad = await fetch(`${BASE}/api/convo-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Convo-Key": "wrong" },
      body: JSON.stringify({ action: "say", text: "x" }),
    });
    check("convo-action rejects a bad key", bad.status === 403);
    const ok = await fetch(`${BASE}/api/convo-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Convo-Key": key },
      body: JSON.stringify({ action: "say", text: "CONVOCTL SELF TEST", expectedRevision: stJson.revision }),
    });
    const okJson = await ok.json();
    check("convo-action say: validated + revisioned",
      ok.status === 200 && okJson.revision === stJson.revision + 1, JSON.stringify(okJson));
    const stale = await fetch(`${BASE}/api/convo-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Convo-Key": key },
      body: JSON.stringify({ action: "say", text: "stale write", expectedRevision: stJson.revision }),
    });
    check("convo-action rejects stale expectedRevision with 409", stale.status === 409);

    const invalidGesture = await fetch(`${BASE}/api/convo-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Convo-Key": key },
      body: JSON.stringify({ action: "gesture", gesture: "teleport" }),
    });
    check("convo-action rejects gestures outside the avatar catalog", invalidGesture.status === 400);

    const actionSocket = new HttpTunnelSocket(`${BASE}/api/rt`);
    const actionEvents = [];
    actionSocket.addEventListener("message", (event) => actionEvents.push(JSON.parse(event.data)));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("gesture tunnel open timeout")), 8000);
      actionSocket.addEventListener("open", () => { clearTimeout(timer); resolve(); });
      actionSocket.addEventListener("error", (event) => { clearTimeout(timer); reject(event.error ?? new Error("gesture tunnel error")); });
    });
    actionSocket.send(JSON.stringify({ type: "session.update", session: { type: "realtime", tools: [] } }));
    let revision = okJson.revision;
    const submitToolAction = async ({ label, action, payload, toolName, expectedArgs }) => {
      const priorCalls = actionEvents.filter((event) => event.type === "response.function_call_arguments.done").length;
      const response = await fetch(`${BASE}/api/convo-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Convo-Key": key },
        body: JSON.stringify({ action, ...payload, expectedRevision: revision }),
      });
      const json = await response.json();
      check(`${label}: validated + revisioned`, response.status === 200 && json.revision === revision + 1, JSON.stringify(json));
      if (response.status !== 200) return;
      revision = json.revision;

      const deadline = Date.now() + 10000;
      let call;
      while (Date.now() < deadline) {
        const calls = actionEvents.filter((event) => event.type === "response.function_call_arguments.done").slice(priorCalls);
        call = calls.find((event) => event.name === toolName);
        const done = call && actionEvents.some((event) => event.type === "response.done" && event.response?.id === call.response_id);
        if (done) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      let callArgs = {};
      try { callArgs = JSON.parse(call?.arguments ?? "{}"); } catch { /* reported below */ }
      const argsMatch = Object.entries(expectedArgs).every(([key, value]) => callArgs[key] === value);
      check(`${label}: relayed as ${toolName} through the live tunnel`, call?.name === toolName && argsMatch,
        JSON.stringify(call ?? null));
      check(`${label}: visual-only, no fabricated speech`,
        !actionEvents.some((event) => event.response_id === call?.response_id &&
          (event.type === "response.audio_transcript.delta" || event.type === "response.output_audio.delta")));
    };

    await submitToolAction({ label: "gesture wave", action: "gesture", payload: { gesture: "wave", duration: 2.5, mirror: false },
      toolName: "make_hand_gesture", expectedArgs: { gesture: "wave", duration: 2.5 } });
    await submitToolAction({ label: "new curious pose", action: "gesture", payload: { gesture: "curious", duration: 2.5, mirror: true },
      toolName: "make_hand_gesture", expectedArgs: { gesture: "curious", duration: 2.5, mirror: true } });
    await submitToolAction({ label: "mood", action: "mood", payload: { mood: "happy" },
      toolName: "set_mood", expectedArgs: { mood: "happy" } });
    await submitToolAction({ label: "facial expression", action: "expression", payload: { emoji: "😊" },
      toolName: "make_facial_expression", expectedArgs: { emoji: "😊" } });
    await submitToolAction({ label: "gaze", action: "gaze", payload: { target: "left", duration: 1.5 },
      toolName: "look_at", expectedArgs: { target: "left", duration: 1.5 } });
    await submitToolAction({ label: "idle motion", action: "idle", payload: { style: "subtle" },
      toolName: "set_idle_style", expectedArgs: { style: "subtle" } });

    const invalidExpression = await fetch(`${BASE}/api/convo-action`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Convo-Key": key },
      body: JSON.stringify({ action: "expression", emoji: "🚀" }),
    });
    check("relay rejects facial expressions outside its safe catalog", invalidExpression.status === 400);

    // Restore the preview's baseline settings after exercising the controls.
    await submitToolAction({ label: "mood reset", action: "mood", payload: { mood: "neutral" },
      toolName: "set_mood", expectedArgs: { mood: "neutral" } });
    await submitToolAction({ label: "gaze reset", action: "gaze", payload: { target: "camera", duration: 1.5 },
      toolName: "look_at", expectedArgs: { target: "camera", duration: 1.5 } });
    await submitToolAction({ label: "idle reset", action: "idle", payload: { style: "attentive" },
      toolName: "set_idle_style", expectedArgs: { style: "attentive" } });
    actionSocket.close();
  }
}

// 8) ZERO-JUNK: scrub this suite's fingerprints from the relay inbox.
{
  const fs2 = await import("node:fs");
  const FP = ["BLUEBERRY-42", "hello there", "bad.zip", "direct mode hello",
    "RELAY SELF TEST", "CONVOCTL SELF TEST", "The secret code is"];
  let scrubbed = 0;
  try {
    const kept = fs2.readFileSync(INBOX, "utf8").split("\n").filter(Boolean)
      .filter((l) => {
        const hit = FP.some((f) => l.includes(f));
        if (hit) scrubbed++;
        return !hit;
      });
    fs2.writeFileSync(INBOX, kept.length ? kept.join("\n") + "\n" : "");
  } catch {
    /* no inbox yet */
  }
  check(`test fingerprints scrubbed from the relay inbox (${scrubbed} lines)`, scrubbed > 0);
}

console.log(`\nTunnel E2E tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
