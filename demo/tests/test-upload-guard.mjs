// Upload size guard: tests the REAL analyzeUpload function from src/app.js
// together with the shared classifier/limits enforced by the server.
import fs from "node:fs";
import { classifyUpload, UPLOAD_LIMITS } from "../../src/upload-guards.js";

const appSrc = fs.readFileSync(new URL("../../src/app.js", import.meta.url), "utf8");
const start = appSrc.indexOf("async function analyzeUpload(file)");
const end = appSrc.indexOf("// ── Button", start);
if (start < 0 || end <= start) {
  console.error("FAIL: could not locate analyzeUpload in src/app.js");
  process.exit(1);
}
const code = appSrc.slice(start, end);
console.log(`[setup] extracted ${code.length} chars of REAL src/app.js analyzeUpload code`);

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

// ---- mocks (same harness shape as test-gate.mjs) ----
let captions = [];
let sends = [];
let reads = 0;
let requestCount = 0;
const attachBtn = { disabled: false };
function setCaption(text, kind = "") { captions.push({ text, kind }); }
function readFileAsBase64() { reads++; return Promise.resolve("QUJD"); }

const factory = new Function(
  "uploadKind", "UPLOAD_LIMITS", "setCaption", "readFileAsBase64", "attachBtn", "fetch",
  "showSubtitles", "fadeSubtitles", "config", "speakDemoText",
  `let client = null;\n${code}\nreturn { analyzeUpload, setClient(c) { client = c; } };`,
);
const fetchStub = async () => ({ ok: false, status: 404, json: async () => ({}) });
const gate = factory((file) => classifyUpload(file.name, file.type), UPLOAD_LIMITS,
  setCaption, readFileAsBase64, attachBtn, fetchStub,
  () => {}, () => {}, { demo: false }, () => {});

function mockClient(status = "connected") {
  return {
    status,
    sendUserFile(base64, filename, mime) { sends.push({ base64, filename, mime }); },
    requestResponse() { requestCount++; },
  };
}
function reset() { captions = []; sends = []; reads = 0; requestCount = 0; attachBtn.disabled = false; }
async function run(file, client) {
  reset();
  gate.setClient(client);
  await gate.analyzeUpload(file);
}

const MB = 1024 * 1024;

// ---- limits exist and are the documented values ----
check("shared UPLOAD_LIMITS has text/image/video values",
  UPLOAD_LIMITS.text === 1 * MB && UPLOAD_LIMITS.image === 25 * MB && UPLOAD_LIMITS.video === 64 * MB,
  JSON.stringify(UPLOAD_LIMITS));

// ---- oversized files are rejected BEFORE any read ----
await run({ name: "huge.txt", type: "text/plain", size: 1 * MB + 1 }, mockClient());
check("1MB+1 text -> 'FILE TOO LARGE — MAX 1 MB' error, zero reads/sends",
  captions.length === 1 && captions[0].text === "FILE TOO LARGE — MAX 1 MB" && captions[0].kind === "error" &&
  reads === 0 && sends.length === 0 && requestCount === 0 && attachBtn.disabled === false,
  JSON.stringify({ captions, reads, sends }));

await run({ name: "big.jpg", type: "image/jpeg", size: 25 * MB + 1 }, mockClient());
check("25MB+1 image -> MAX 25 MB, never read",
  captions[0]?.text === "FILE TOO LARGE — MAX 25 MB" && reads === 0 && sends.length === 0,
  JSON.stringify({ captions, reads }));

await run({ name: "clip.mp4", type: "video/mp4", size: 64 * MB + 1 }, mockClient());
check("64MB+1 video -> MAX 64 MB, never read",
  captions[0]?.text === "FILE TOO LARGE — MAX 64 MB" && reads === 0 && sends.length === 0,
  JSON.stringify({ captions, reads }));

// ---- files at the limit pass through untouched (regression) ----
await run({ name: "clip.mp4", type: "video/mp4", size: 64 * MB }, mockClient());
check("exactly 64MB video is allowed (guard is strict >)",
  captions.length === 0 && reads === 1 && sends.length === 1 && requestCount === 1,
  JSON.stringify({ captions, reads, sends }));

await run({ name: "photo.jpg", type: "image/jpeg", size: 25 * MB }, mockClient());
check("exactly 25MB image is allowed", captions.length === 0 && sends.length === 1);

// ---- legacy shape without a size property (older harnesses/mocks) ----
await run({ name: "notes.txt", type: "text/plain" }, mockClient());
check("file with no size property still flows (undefined > limit is false)",
  captions.length === 0 && reads === 1 && sends.length === 1 && sends[0].mime === "text/plain",
  JSON.stringify({ captions, reads }));

// ---- ordering: kind rejection still wins over size ----
await run({ name: "archive.zip", type: "application/zip", size: 999 * MB }, mockClient());
check("unsupported kind keeps its own message even when oversized",
  captions[0]?.text === "ONLY IMAGE, VIDEO, OR TEXT FILES ARE SUPPORTED" && reads === 0 && sends.length === 0,
  JSON.stringify(captions));

// ---- session precondition still evaluated after a size rejection ----
reset();
gate.setClient(null);
await gate.analyzeUpload({ name: "huge.txt", type: "text/plain", size: 5 * MB });
check("oversized + no session -> size message (first line of defense)",
  captions[0]?.text === "FILE TOO LARGE — MAX 1 MB" && captions.length === 1,
  JSON.stringify(captions));

console.log(`\nUpload guard tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
