// Tests the REAL code extracted from src/app.js (upload gate) and
// src/s2s/s2s-ws-client.js (sendUserFile) — not copies.
import fs from "node:fs";

const appSrc = fs.readFileSync("/home/user/gemma-avatar/src/app.js", "utf8");
const start = appSrc.indexOf("const TEXT_UPLOAD_EXTS");
const end = appSrc.indexOf("// \u2500\u2500 Button");
if (start < 0 || end <= start) {
  console.error("FAIL: could not locate changed block in src/app.js");
  process.exit(1);
}
const code = appSrc.slice(start, end);
console.log(`[setup] extracted ${code.length} chars of REAL src/app.js upload-gate code`);

// ---- mocks (browser API stand-ins) ----
let captions = [];
let sends = [];
let requestCount = 0;
let readShouldFail = false;
const attachBtn = { disabled: false };
function setCaption(text, kind = "") { captions.push({ text, kind }); }
function readFileAsBase64(file) {
  if (readShouldFail) return Promise.reject(new Error("file read failed"));
  return Promise.resolve("QUJD");
}

const factory = new Function(
  "setCaption", "readFileAsBase64", "attachBtn", "fetch", "showSubtitles", "fadeSubtitles",
  "config", "speakDemoText",
  `let client = null;\n${code}\nreturn { TEXT_UPLOAD_EXTS, uploadKind, analyzeUpload, setClient(c) { client = c; } };`
);
let shown = [];
let fadeCalls = 0;
let spoken = [];
const configObj = { demo: false };
let fetchReply = null; // null -> 404 (no standalone endpoint), string -> {reply}
const fetchStub = async () =>
  fetchReply === null
    ? { ok: false, status: 404, json: async () => ({}) }
    : { ok: true, status: 200, json: async () => ({ reply: fetchReply }) };
const gate = factory(setCaption, readFileAsBase64, attachBtn, fetchStub,
  (text) => shown.push(text), () => fadeCalls++, configObj, (text) => spoken.push(text));

function mockClient(status = "connected") {
  return {
    status,
    sendUserFile(base64, filename, mime) {
      sends.push({ base64, filename, mime, attachDisabledDuringSend: attachBtn.disabled });
    },
    requestResponse() { requestCount++; },
  };
}
function reset() { captions = []; sends = []; requestCount = 0; readShouldFail = false; attachBtn.disabled = false; shown = []; fadeCalls = 0; fetchReply = null; }
async function run(file, client) {
  reset();
  gate.setClient(client);
  await gate.analyzeUpload(file);
}

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
}

// ---- session precondition (unchanged behavior) ----
await run({ name: "notes.txt", type: "text/plain" }, null);
check("no client -> 'START TALKING FIRST' error, nothing sent",
  captions[0]?.text === "START TALKING FIRST, THEN ATTACH A FILE" && captions[0]?.kind === "error" && sends.length === 0 && requestCount === 0,
  JSON.stringify({ captions, sends }));

await run({ name: "notes.txt", type: "text/plain" }, mockClient("closed"));
check("closed client -> 'START TALKING FIRST' error, nothing sent",
  captions[0]?.text === "START TALKING FIRST, THEN ATTACH A FILE" && sends.length === 0);

await run({ name: "notes.txt", type: "text/plain" }, mockClient("error"));
check("error client -> 'START TALKING FIRST' error, nothing sent",
  captions[0]?.text === "START TALKING FIRST, THEN ATTACH A FILE" && sends.length === 0);

// ---- regression: images and videos unchanged ----
for (const f of [{ name: "photo.jpg", type: "image/jpeg" }, { name: "clip.mp4", type: "video/mp4" }, { name: "a.webp", type: "image/webp" }]) {
  await run(f, mockClient());
  const oldMime = f.type || "application/octet-stream"; // what pre-change code sent
  check(`regression ${f.name}: sends base64 w/ original mime (${oldMime}), response requested`,
    sends.length === 1 && sends[0].base64 === "QUJD" && sends[0].filename === f.name && sends[0].mime === oldMime && requestCount === 1 && captions.length === 0,
    JSON.stringify({ sends, captions, requestCount }));
}
await run({ name: "photo.jpg", type: "image/jpeg" }, mockClient());
check("attachBtn disabled during send, re-enabled after",
  sends[0]?.attachDisabledDuringSend === true && attachBtn.disabled === false);

// ---- NEW: text files accepted ----
await run({ name: "notes.txt", type: "text/plain" }, mockClient());
check("text/plain .txt -> sent as text/plain",
  sends.length === 1 && sends[0].mime === "text/plain" && requestCount === 1 && captions.length === 0, JSON.stringify(sends));

await run({ name: "notes.txt", type: "" }, mockClient());
check("empty-MIME .txt -> fallback text/plain (browser quirk)",
  sends.length === 1 && sends[0].mime === "text/plain", JSON.stringify(sends));

await run({ name: "README.md", type: "" }, mockClient());
check("empty-MIME .md -> fallback text/plain",
  sends.length === 1 && sends[0].mime === "text/plain", JSON.stringify(sends));

await run({ name: "script.py", type: "" }, mockClient());
check("empty-MIME .py -> fallback text/plain",
  sends.length === 1 && sends[0].mime === "text/plain", JSON.stringify(sends));

await run({ name: "data.json", type: "application/json" }, mockClient());
check("application/json .json -> accepted via extension, original mime kept",
  sends.length === 1 && sends[0].mime === "application/json", JSON.stringify(sends));

await run({ name: "README.md", type: "text/markdown" }, mockClient());
check("text/markdown .md -> sent as-is",
  sends.length === 1 && sends[0].mime === "text/markdown", JSON.stringify(sends));

await run({ name: "data.csv", type: "text/csv" }, mockClient());
check("text/csv .csv -> accepted",
  sends.length === 1 && sends[0].mime === "text/csv", JSON.stringify(sends));

await run({ name: "WEIRD.TXT", type: "" }, mockClient());
check("uppercase .TXT extension handled",
  sends.length === 1 && sends[0].mime === "text/plain", JSON.stringify(sends));

// ---- still rejected (unchanged) ----
for (const f of [{ name: "archive.zip", type: "application/zip" }, { name: "doc.pdf", type: "application/pdf" }, { name: "photo.png", type: "" }, { name: "Makefile", type: "" }]) {
  await run(f, mockClient());
  check(`rejected ${f.name} (${f.type || "no-MIME"}) -> error caption, nothing sent`,
    captions.length === 1 && captions[0].text === "ONLY IMAGE, VIDEO, OR TEXT FILES ARE SUPPORTED" && captions[0].kind === "error" && sends.length === 0 && requestCount === 0 && attachBtn.disabled === false,
    JSON.stringify({ captions, sends }));
}

// ---- failure path ----
readShouldFail = true;
reset(); readShouldFail = true;
gate.setClient(mockClient());
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("read failure -> 'UPLOAD FAILED' caption, button re-enabled",
  captions[0]?.text === "UPLOAD FAILED, TRY ANOTHER FILE" && attachBtn.disabled === false, JSON.stringify(captions));

// ---- uploadKind unit edge cases ----
check("uploadKind: LICENSE + text/plain -> text", gate.uploadKind({ name: "LICENSE", type: "text/plain" }) === "text");
check("uploadKind: no-ext + no-MIME -> null", gate.uploadKind({ name: "Makefile", type: "" }) === null);
check("uploadKind: .sh empty-MIME -> text", gate.uploadKind({ name: "run.sh", type: "" }) === "text");
check("uploadKind: .yaml -> text", gate.uploadKind({ name: "cfg.yaml", type: "" }) === "text");

// ---- standalone paperclip (no session): conversation-style upload ----
fetchReply = "I can see your file \"notes.txt\"! …";
reset(); fetchReply = "I can see your file \"notes.txt\"! …";
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("no session + standalone endpoint -> reply shown in subtitles",
  captions[0]?.text === "FILE READ — RESPONSE IN SUBTITLES" && captions.length === 1 &&
  shown.length === 1 && shown[0].includes("notes.txt") && fadeCalls === 1 && attachBtn.disabled === false,
  JSON.stringify({ captions, shown, fadeCalls }));

// demo voice ON: the standalone reply is also spoken (preview demo backend)
configObj.demo = true;
spoken.length = 0;
reset(); fetchReply = "Hello from the file.";
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("demo voice ON -> standalone reply spoken via speakDemoText",
  spoken.length === 1 && spoken[0] === "Hello from the file." && captions.length === 1,
  JSON.stringify({ spoken, captions }));
configObj.demo = false;

fetchReply = null; // endpoint absent -> classic behavior preserved
reset();
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("no session + no standalone endpoint -> classic 'START TALKING FIRST'",
  captions[0]?.text === "START TALKING FIRST, THEN ATTACH A FILE" && shown.length === 0,
  JSON.stringify(captions));

// ---- REAL sendUserFile (from s2s-ws-client.js) produces the wire payload ----
const wsSrc = fs.readFileSync("/home/user/gemma-avatar/src/s2s/s2s-ws-client.js", "utf8");
const m = wsSrc.match(/ {2}sendUserFile\(fileBase64, filename, mimeType\) \{[\s\S]*?\n {2}\}/);
if (!m) { check("locate real sendUserFile in s2s-ws-client.js", false); }
else {
  let captured = null;
  const obj = new Function("_send", `return { _send, ${m[0]} };`)((msg) => { captured = msg; });
  obj.sendUserFile("QUJD", "notes.txt", "text/plain");
  check("real sendUserFile -> conversation.item.create / input_file",
    captured?.type === "conversation.item.create" &&
    captured.item.type === "message" && captured.item.role === "user" &&
    captured.item.content[0].type === "input_file" &&
    captured.item.content[0].filename === "notes.txt" &&
    captured.item.content[0].file_data === "QUJD" &&
    captured.item.content[0].mime_type === "text/plain",
    JSON.stringify(captured));
  fs.writeFileSync("/tmp/gemma-tests/ws_payload.json", JSON.stringify(captured));
  console.log("[setup] wrote real wire payload to /tmp/gemma-tests/ws_payload.json for the backend test");
}

// ── Demo voice module: graceful no-op outside a browser ────────────────────
{
  const dv = await import("/home/user/gemma-avatar/src/demo-voice.js");
  check("demo-voice: demoSpeechAvailable() is false in Node (no speechSynthesis)",
    dv.demoSpeechAvailable() === false);
  let threw = false;
  try {
    dv.speakDemoDelta("Hello there. More words");
    dv.flushDemoSpeech();
    dv.stopDemoSpeech();
    dv.speakDemoText("A whole block.");
  } catch {
    threw = true;
  }
  check("demo-voice: all entry points are safe no-ops without speechSynthesis", !threw);

  // ── DemoLips: text-to-viseme lip-sync engine ──────────────────────────
  const tl = dv.buildVisemeTimeline("Hello there, world! 42");
  check("DemoLips: timeline has viseme frames + word gaps",
    tl.length > 5 && tl.some((f) => f.key === null) && tl.every((f) => f.ms > 0 && (f.key === null || f.key.startsWith("viseme_"))),
    JSON.stringify(tl.slice(0, 6)));
  check("DemoLips: vowels map to vowel visemes",
    dv.buildVisemeTimeline("a e i o u").map((f) => f.key).filter(Boolean).join(",") ===
      "viseme_aa,viseme_E,viseme_I,viseme_O,viseme_U",
    dv.buildVisemeTimeline("a e i o u").map((f) => f.key).join(","));

  const writes = [];
  const lips = new dv.DemoLips((k, v) => writes.push([k, v]));
  lips.start("Hi there pal");
  for (let i = 0; i < 40; i++) lips.update(50); // 2 s of frames
  check("DemoLips: animates viseme morphs while active",
    writes.length > 10 && writes.some(([k, v]) => k.startsWith("viseme_") && v > 0.2),
    `writes=${writes.length}`);
  lips.endUtterance();
  for (let i = 0; i < 20; i++) lips.update(50);
  check("DemoLips: endUtterance eases everything back to silence",
    !lips.active && writes.at(-1)?.[1] === 0,
    JSON.stringify(writes.slice(-3)));
  lips.start("One more");
  lips.stop();
  check("DemoLips: stop() cuts animation immediately", !lips.active);
}

console.log(`\nJS gate tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
