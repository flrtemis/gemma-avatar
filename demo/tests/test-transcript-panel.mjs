// Conversation history panel: real index.html markup driven by the REAL
// mountTranscriptPanel from src/transcript-history.js (jsdom, no server).
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import { TranscriptHistory, mountTranscriptPanel } from "../../src/transcript-history.js";

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

const html = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const dom = new JSDOM(html);
const doc = dom.window.document;

// ---- markup contract ----
const panel = doc.querySelector("#transcript-panel");
const toggle = doc.querySelector("#transcript-btn");
check("live markup has #transcript-panel (hidden by default)", panel && panel.hidden === true);
check("topbar has #transcript-btn with aria-controls + expanded=false",
  toggle && toggle.getAttribute("aria-controls") === "transcript-panel" && toggle.getAttribute("aria-expanded") === "false");
check("panel has list / clear / copy / close / persist controls",
  panel.querySelector("#transcript-list") && panel.querySelector("#transcript-clear") &&
  panel.querySelector("#transcript-copy") && panel.querySelector("#transcript-close") &&
  panel.querySelector("#transcript-persist"));
check("persistence checkbox defaults OFF (consent-gated)",
  panel.querySelector("#transcript-persist").checked === false);
check("footnote states local-only promise",
  /never sent anywhere/.test(panel.querySelector("#transcript-footnote").textContent));

// ---- mount against the real markup ----
const reports = [];
const history = new TranscriptHistory(null); // session-only for this run
const mounted = mountTranscriptPanel({ root: panel, toggle, history, report: (t, d) => reports.push([t, d]) });
check("mount returns a controller", Boolean(mounted));

const list = panel.querySelector("#transcript-list");
check("empty state shown before anything is said", list.querySelector(".transcript-empty") !== null);

// open/close via the real button
toggle.click();
check("toggle opens the panel + aria-expanded", panel.hidden === false && toggle.getAttribute("aria-expanded") === "true");
check("toggle button marked active while open", toggle.classList.contains("active"));

// entries render from history mutations (subscribe path)
history.append("user", "Play something calm");
history.append("assistant", "Sure — picking a calm track.");
let rows = list.querySelectorAll(".transcript-entry");
check("both entries render as rows", rows.length === 2, `rows=${rows.length}`);
check("user row labelled You", rows[0].classList.contains("transcript-user") && /^You · \d{2}:\d{2}$/.test(rows[0].querySelector(".transcript-meta").textContent));
check("assistant row labelled Gemma", rows[1].classList.contains("transcript-assistant") && /^Gemma · \d{2}:\d{2}$/.test(rows[1].querySelector(".transcript-meta").textContent));
check("entry text set via textContent (no HTML injection)",
  rows[1].querySelector(".transcript-text").textContent === "Sure — picking a calm track.");
history.append("user", "<img src=x onerror=alert(1)>");
rows = list.querySelectorAll(".transcript-entry");
check("markup-looking text stays literal text",
  rows[2].querySelector(".transcript-text").textContent === "<img src=x onerror=alert(1)>" &&
  rows[2].querySelector("img") === null);

// duplicate rejected -> no extra row, no extra render churn
const before = list.querySelectorAll(".transcript-entry").length;
history.append("user", "<img src=x onerror=alert(1)>");
check("duplicate append adds no row", list.querySelectorAll(".transcript-entry").length === before);

// clear button
panel.querySelector("#transcript-clear").click();
check("clear empties the list + reports", list.querySelectorAll(".transcript-entry").length === 0 && list.querySelector(".transcript-empty") !== null);
check("clear reported (text-free)", reports.some(([t, d]) => t === "transcript-clear" && d.count === 0 && !JSON.stringify(d).includes("alert")));

// copy button: clipboard unavailable in jsdom -> reported failure, no throw
panel.querySelector("#transcript-copy").click();
await new Promise((r) => setTimeout(r, 10));
check("copy with nothing recorded reports empty", reports.some(([t, d]) => t === "transcript-copy" && d.empty === true));
history.append("user", "copy me");
panel.querySelector("#transcript-copy").click();
await new Promise((r) => setTimeout(r, 10));
check("copy failure (no clipboard) is reported, not thrown",
  reports.some(([t, d]) => t === "transcript-copy" && d.copied === false));

// persist consent gate wired to the checkbox
const persistBox = panel.querySelector("#transcript-persist");
persistBox.checked = true;
persistBox.dispatchEvent(new dom.window.Event("change"));
check("checking persist reports opt-in", reports.some(([t, d]) => t === "transcript-persist" && d.persist === true));
persistBox.checked = false;
persistBox.dispatchEvent(new dom.window.Event("change"));
check("unchecking persist reports opt-out", reports.some(([t, d]) => t === "transcript-persist" && d.persist === false));

// Escape closes (key listener on the panel root)
panel.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: false }));
check("Escape closes the panel + collapses aria", panel.hidden === true && toggle.getAttribute("aria-expanded") === "false");

// reopening after close re-renders the current record ("copy me" was
// appended above and must survive a close/reopen cycle)
toggle.click();
rows = list.querySelectorAll(".transcript-entry");
check("reopen renders entries recorded earlier (close/reopen keeps record)",
  panel.hidden === false && rows.length === 1 && rows[0].querySelector(".transcript-text").textContent === "copy me",
  `rows=${rows.length}`);
panel.querySelector("#transcript-close").click();
check("close button closes", panel.hidden === true);

// ---- mount guards ----
check("mount with missing root returns null", mountTranscriptPanel({ root: null, toggle, history }) === null);
check("mount with missing toggle returns null", mountTranscriptPanel({ root: panel, toggle: null, history }) === null);

console.log(`\nTranscript panel tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
