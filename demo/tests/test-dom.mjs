// DOM-level test: parse the app HTML the way a browser does and run the REAL
// change-listener + gate code from src/app.js against a real File.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { classifyUpload, UPLOAD_LIMITS } from "../../src/upload-guards.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const htmlPath = process.env.TEST_HTML_PATH || path.join(ROOT, "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const dom = new JSDOM(html);
const doc = dom.window.document;

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

// 1) What the browser's file picker filters on — the input's .accept IDL property
const input = doc.querySelector("#upload-input");
check("app DOM has #upload-input[type=file]", input && input.type === "file");
check("picker filter (.accept) includes text/*", input.accept.includes("text/*"), input.accept);
check("picker filter includes .txt", input.accept.split(",").includes(".txt"), input.accept);
check("picker filter still includes image/* and video/*", input.accept.includes("image/*") && input.accept.includes("video/*"));
const btn = doc.querySelector("#attach-btn");
check("paperclip button label updated", btn.getAttribute("aria-label") === "Attach image, video, or text file", btn.getAttribute("aria-label"));

// 2) Real event wiring from src/app.js: change-listener -> analyzeUpload -> caption
const appSrc = fs.readFileSync(path.join(ROOT, "src/app.js"), "utf8");
const gateStart = appSrc.indexOf("function uploadKind(file) {");
const gateEnd = appSrc.indexOf("// ── Button");
const listener = appSrc.match(/uploadInput\.addEventListener\("change",[\s\S]*?\}\);/)?.[0];
check("located real change-listener in src/app.js", Boolean(listener));

const caption = doc.querySelector("#caption");
const attachBtn = doc.querySelector("#attach-btn");
const uploadInput = input;
let sends = 0;
const fetch404 = async () => ({ ok: false, status: 404, json: async () => ({}) });
const harness = new Function("uploadInput", "attachBtn", "setCaption", "readFileAsBase64", "client",
  "fetch", "config", "speakDemoText", "classifyUpload", "UPLOAD_LIMITS",
  `${appSrc.slice(gateStart, gateEnd)}
   ${listener}
   return { analyzeUpload };`)(
  uploadInput, attachBtn,
  (text) => { caption.textContent = text; },
  () => Promise.resolve("QUJD"),
  null, // no live session in the preview
  fetch404, // no standalone endpoint -> classic session-precondition caption
  { demo: false },
  () => {},
  classifyUpload, UPLOAD_LIMITS
);

// Simulate the exact user gesture: pick notes.txt in the picker -> change event
const { File } = dom.window;
const file = new File(["hello"], "notes.txt", { type: "text/plain" });
Object.defineProperty(uploadInput, "files", { value: [file], configurable: true });
uploadInput.dispatchEvent(new dom.window.Event("change"));
await new Promise((r) => setTimeout(r, 50));

check("picking notes.txt passes the TYPE gate (caption is the session precondition, NOT a type rejection)",
  caption.textContent === "START TALKING FIRST, THEN ATTACH A FILE",
  `caption was: "${caption.textContent}"`);
check("no type error shown for .txt",
  caption.textContent !== "ONLY IMAGE, VIDEO, OR TEXT FILES ARE SUPPORTED" &&
  caption.textContent !== "ONLY IMAGE OR VIDEO FILES ARE SUPPORTED");

// And a zip must still be rejected as a TYPE error... with a mock connected client
const fetch200 = async () => ({ ok: true, status: 200, json: async () => ({ reply: "hi" }) });
const harness2 = new Function("uploadInput", "attachBtn", "setCaption", "readFileAsBase64", "client",
  "fetch", "config", "speakDemoText", "classifyUpload", "UPLOAD_LIMITS",
  `${appSrc.slice(gateStart, gateEnd)}
   return { analyzeUpload };`)(
  uploadInput, attachBtn,
  (text) => { caption.textContent = text; },
  () => Promise.resolve("QUJD"),
  { status: "connected", sendUserFile() { sends++; }, requestResponse() {} },
  fetch200,
  { demo: false },
  () => {},
  classifyUpload, UPLOAD_LIMITS
);
const zip = new File(["PK"], "a.zip", { type: "application/zip" });
await harness2.analyzeUpload(zip);
check("zip still rejected with the NEW type-error caption",
  caption.textContent === "ONLY IMAGE, VIDEO, OR TEXT FILES ARE SUPPORTED" && sends === 0,
  `caption was: "${caption.textContent}"`);

const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
await harness2.analyzeUpload(txt);
check("with a connected session, notes.txt sends successfully", sends === 1, `sends=${sends}`);

console.log(`\nDOM-level tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
