// Conversation transcript history: bounded, local-only, opt-in persistence.
// Runs the REAL src/transcript-history.js core headlessly (no DOM).
import assert from "node:assert/strict";
import { TranscriptHistory, HISTORY_LIMITS, HISTORY_STORAGE_KEY } from "../../src/transcript-history.js";

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

// Storage stub that records every touch.
function makeStorage() {
  const map = new Map();
  const calls = { get: 0, set: 0, remove: 0 };
  return {
    calls,
    getItem(k) { calls.get++; return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { calls.set++; map.set(k, String(v)); },
    removeItem(k) { calls.remove++; map.delete(k); },
    dump() { return map.get(HISTORY_STORAGE_KEY) ?? null; },
  };
}

// ---- basic append / list / dedupe ----
{
  const h = new TranscriptHistory(null);
  check("fresh history is empty", h.summary().count === 0 && h.summary().chars === 0);
  check("append user entry", h.append("user", "Hello there") === true);
  check("append assistant entry", h.append("assistant", "Hi! How can I help?") === true);
  check("list returns copies", (() => {
    const l = h.list();
    l[0].text = "MUTATED";
    return h.list()[0].text === "Hello there";
  })());
  check("consecutive duplicate is rejected (segment re-emission)",
    h.append("assistant", "Hi! How can I help?") === false && h.summary().count === 2);
  check("duplicate after a different entry is allowed",
    h.append("user", "Hello there") === true && h.summary().count === 3);
  check("empty text rejected", h.append("user", "   ") === false);
  check("unknown role rejected", h.append("system", "boo") === false);
  check("nullish text rejected", h.append("assistant", null) === false && h.append("assistant", undefined) === false);
}

// ---- replay window: re-emission dropped, genuine repeat kept ----
{
  let t = 1_000_000;
  const h = new TranscriptHistory(null, { now: () => t });
  h.append("user", "hello");
  t += 100;
  check("identical text within replay window is dropped (re-emission)",
    h.append("user", "hello") === false && h.summary().count === 1);
  t += HISTORY_LIMITS.replayWindowMs + 1;
  check("identical text after the window is a genuine repeat and is kept",
    h.append("user", "hello") === true && h.summary().count === 2);
  t += 100;
  h.append("assistant", "hi");
  t += HISTORY_LIMITS.replayWindowMs + 1;
  check("assistant repeating itself after the window is kept",
    h.append("assistant", "hi") === true && h.summary().count === 4);
  t += 100;
  check("same text from the other role is never deduplicated",
    h.append("user", "hi") === true && h.summary().count === 5);
}

// ---- per-entry clipping ----
{
  const h = new TranscriptHistory(null);
  h.append("user", "x".repeat(HISTORY_LIMITS.maxCharsPerEntry + 500));
  check("entry clipped to maxCharsPerEntry", h.list()[0].text.length === HISTORY_LIMITS.maxCharsPerEntry);
}

// ---- entry cap: oldest drops first ----
{
  const h = new TranscriptHistory(null);
  for (let i = 0; i < HISTORY_LIMITS.maxEntries + 50; i++) h.append("user", `msg-${i}`);
  const entries = h.list();
  check(`entry cap holds (${HISTORY_LIMITS.maxEntries})`, entries.length === HISTORY_LIMITS.maxEntries);
  check("oldest entries dropped, newest kept", entries[0].text === "msg-50" && entries.at(-1).text === `msg-${HISTORY_LIMITS.maxEntries + 49}`);
}

// ---- total-char budget ----
{
  const h = new TranscriptHistory(null);
  const chunk = "y".repeat(1000);
  const needed = Math.ceil(HISTORY_LIMITS.maxTotalChars / 1000) + 20;
  for (let i = 0; i < needed; i++) h.append("assistant", chunk);
  let chars = 0;
  for (const e of h.list()) chars += e.text.length;
  check("total chars stay under budget", chars <= HISTORY_LIMITS.maxTotalChars, `chars=${chars}`);
  check("budget drops oldest first", h.list()[0].text === "y".repeat(1000) && h.summary().count < needed);
}

// ---- persistence is strictly opt-in ----
{
  const storage = makeStorage();
  const h = new TranscriptHistory(storage);
  h.append("user", "private thought");
  check("nothing written to storage while persist is off", storage.calls.set === 0 && storage.dump() === null);
  h.setPersist(true);
  check("opt-in writes the record", storage.calls.set === 1 && storage.dump() !== null);
  h.append("assistant", "recorded too");
  check("subsequent appends persist", storage.calls.set === 2);
  const restored = new TranscriptHistory(storage);
  check("hydrate restores entries + flag", restored.hydrate() === true && restored.persist === true && restored.summary().count === 2);
  check("restored text matches", restored.list()[0].text === "private thought" && restored.list()[1].text === "recorded too");
  restored.setPersist(false);
  check("opt-out forgets the stored copy", storage.dump() === null);
  const after = new TranscriptHistory(storage);
  check("nothing to hydrate after opt-out", after.hydrate() === false && after.summary().count === 0);
}

// ---- clear erases memory AND storage ----
{
  const storage = makeStorage();
  const h = new TranscriptHistory(storage);
  h.setPersist(true);
  h.append("user", "to be forgotten");
  h.clear();
  check("clear empties memory", h.summary().count === 0);
  check("clear removes stored record", storage.dump() === null);
}

// ---- corrupt / hostile storage is never trusted ----
{
  const storage = makeStorage();
  storage.setItem(HISTORY_STORAGE_KEY, "{not json");
  const h1 = new TranscriptHistory(storage);
  check("corrupt JSON -> hydrate false, no throw", h1.hydrate() === false && h1.summary().count === 0);

  storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ persist: false, entries: [{ role: "user", text: "sneaky", at: Date.now() }] }));
  const h2 = new TranscriptHistory(storage);
  check("persist:false record is not restored", h2.hydrate() === false && h2.summary().count === 0);

  storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify({
    persist: true,
    entries: [
      { role: "user", text: "ok", at: Date.now() },
      { role: "hacker", text: "bad role", at: Date.now() },
      { role: "assistant", text: "", at: Date.now() },
      { role: "assistant", text: 42, at: "nope" },
      "garbage",
      null,
    ],
  }));
  const h3 = new TranscriptHistory(storage);
  check("only valid entries restored from mixed payload", h3.hydrate() === true && h3.summary().count === 1 && h3.list()[0].text === "ok");

  storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ persist: true, entries: [] }));
  const h4 = new TranscriptHistory(storage);
  check("empty persisted record -> hydrate false", h4.hydrate() === false);
}

// ---- storage failures never interrupt the session ----
{
  const storage = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("quota"); },
    removeItem() { throw new Error("denied"); },
  };
  const h = new TranscriptHistory(storage);
  check("hydrate survives throwing storage", h.hydrate() === false);
  check("append survives throwing storage", h.append("user", "still recorded in memory") === true && h.summary().count === 1);
  check("setPersist(false) survives throwing storage", (() => { h.setPersist(false); return true; })());
}

// ---- plain-text export + subscribers ----
{
  const h = new TranscriptHistory(null);
  h.append("user", "What's the weather?");
  h.append("assistant", "Sunny and warm.");
  const text = h.toPlainText();
  check("export is timestamped and role-labelled",
    /\[\d{2}:\d{2}\] You: What's the weather\?/.test(text) && /\[\d{2}:\d{2}\] Gemma: Sunny and warm\./.test(text), JSON.stringify(text));
  let notified = 0;
  const unsub = h.subscribe(() => notified++);
  h.append("user", "again");
  check("subscriber notified on append", notified === 1);
  h.append("user", "again"); // duplicate -> no mutation
  check("subscriber NOT notified on rejected append", notified === 1);
  unsub();
  h.append("assistant", "after unsubscribe");
  check("unsubscribe works", notified === 1);
}

console.log(`\nTranscript history tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
