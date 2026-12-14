// Tests the REAL code extracted from src/app.js (upload gate) and
// src/s2s/s2s-ws-client.js (sendUserFile) — not copies.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyUpload, UPLOAD_LIMITS } from "../../src/upload-guards.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const appSrc = fs.readFileSync(path.join(ROOT, "src/app.js"), "utf8");
const start = appSrc.indexOf("function uploadKind(file) {");
const end = appSrc.indexOf("// ── Button");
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
let readCalls = 0;
const attachBtn = { disabled: false };
function setCaption(text, kind = "") { captions.push({ text, kind }); }
function readFileAsBase64(file) {
  readCalls++;
  if (readShouldFail) return Promise.reject(new Error("file read failed"));
  return Promise.resolve("QUJD");
}

const factory = new Function(
  "setCaption", "readFileAsBase64", "attachBtn", "fetch", "showSubtitles", "fadeSubtitles",
  "config", "speakDemoText", "classifyUpload", "UPLOAD_LIMITS",
  `let client = null;\n${code}\nreturn { uploadKind, analyzeUpload, setClient(c) { client = c; } };`
);
let shown = [];
let fadeCalls = 0;
let spoken = [];
const configObj = { demo: false };
let fetchBody = null; // null -> 404 (no standalone endpoint), object -> JSON body
const fetchStub = async () =>
  fetchBody === null
    ? { ok: false, status: 404, json: async () => ({}) }
    : { ok: true, status: 200, json: async () => fetchBody };
const gate = factory(setCaption, readFileAsBase64, attachBtn, fetchStub,
  (text) => shown.push(text), () => fadeCalls++, configObj, (text) => spoken.push(text),
  classifyUpload, UPLOAD_LIMITS);

function mockClient(status = "connected") {
  return {
    status,
    sendUserFile(base64, filename, mime) {
      sends.push({ base64, filename, mime, attachDisabledDuringSend: attachBtn.disabled });
    },
    requestResponse() { requestCount++; },
  };
}
function reset() { captions = []; sends = []; requestCount = 0; readShouldFail = false; readCalls = 0; attachBtn.disabled = false; shown = []; fadeCalls = 0; spoken = []; fetchBody = null; }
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

await run({ name: "too-large.txt", type: "text/plain", size: UPLOAD_LIMITS.text + 1 }, mockClient());
check("oversized files are rejected before reading or sending",
  captions[0]?.text === "FILE TOO LARGE — MAX 1 MB" && readCalls === 0 && sends.length === 0 && requestCount === 0,
  JSON.stringify({ captions, readCalls, sends, requestCount }));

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
reset(); fetchBody = { received: true };
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("no session + relay endpoint -> FILE RECEIVED caption, zero spoken filler",
  captions[0]?.text === "FILE RECEIVED — HANDLER WILL RESPOND" && captions.length === 1 &&
  shown.length === 0 && spoken.length === 0 && attachBtn.disabled === false,
  JSON.stringify({ captions, shown, spoken }));

// legacy inline reply: subtitles only — NEVER spoken (zero-filler rule)
configObj.demo = true;
spoken.length = 0;
reset(); fetchBody = { reply: "Legacy canned text." };
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("legacy inline reply -> subtitles only, never spoken",
  captions[0]?.text === "FILE READ — RESPONSE IN SUBTITLES" && shown.length === 1 &&
  spoken.length === 0,
  JSON.stringify({ captions, shown, spoken }));
configObj.demo = false;

fetchBody = null; // endpoint absent -> classic behavior preserved
reset();
gate.setClient(null);
await gate.analyzeUpload({ name: "notes.txt", type: "text/plain" });
check("no session + no standalone endpoint -> classic 'START TALKING FIRST'",
  captions[0]?.text === "START TALKING FIRST, THEN ATTACH A FILE" && shown.length === 0,
  JSON.stringify(captions));

// ---- REAL sendUserFile (from s2s-ws-client.js) produces the wire payload ----
const wsSrc = fs.readFileSync(path.join(ROOT, "src/s2s/s2s-ws-client.js"), "utf8");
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
  const tempRoot = process.env.GEMMA_TEST_TMPDIR || os.tmpdir();
  const payloadPath = path.join(tempRoot, "gemma-tests", "ws_payload.json");
  fs.mkdirSync(path.dirname(payloadPath), { recursive: true });
  fs.writeFileSync(payloadPath, JSON.stringify(captured));
  console.log(`[setup] wrote real wire payload to ${payloadPath} for the backend test`);
}

// ── Demo voice module: graceful no-op outside a browser ────────────────────
{
  const dv = await import("../../src/demo-voice.js");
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
