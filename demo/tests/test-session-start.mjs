import assert from "node:assert/strict";
import fs from "node:fs";
import { createSingleFlight } from "../../src/single-flight.js";

const app = fs.readFileSync(new URL("../../src/app.js", import.meta.url), "utf8");
const checkAppWiring = (pattern, description) => assert.ok(pattern.test(app), description);
checkAppWiring(/import \{ createSingleFlight \} from "\.\/single-flight\.js";/, "app imports the single-flight helper");
checkAppWiring(/const runSessionStart = createSingleFlight\(\);/, "app creates one shared session-start gate");
checkAppWiring(/function startSession\(\)\s*\{[\s\S]*?return runSessionStart\(async \(\) => \{/, "startSession delegates to the shared gate");
checkAppWiring(/setMainButton\("busy", "Requesting microphone…"\);/, "the Start button is disabled before awaiting mic permission");
checkAppWiring(/await startSessionAttempt\(\);/, "the guarded task owns the full start attempt");
const startFunctionStart = app.indexOf("function startSession() {");
const startAttemptStart = app.indexOf("async function startSessionAttempt()", startFunctionStart);
assert.ok(startFunctionStart >= 0 && startAttemptStart > startFunctionStart, "both session start functions are present");
const startFunction = app.slice(startFunctionStart, startAttemptStart);
assert.ok(
  startFunction.indexOf('setMainButton("busy", "Requesting microphone…")') < startFunction.indexOf("await startSessionAttempt()"),
  "the UI enters busy state before any asynchronous start work is awaited",
);

const run = createSingleFlight();
let resolvePermission;
const permission = new Promise(resolve => { resolvePermission = resolve; });
let attempts = 0;
let startedSynchronously = false;
let reentrant;
const start = run(() => {
  attempts++;
  startedSynchronously = true;
  // A synchronous re-entry must see the reservation before the task reaches
  // its first await (as can happen through browser event dispatch).
  reentrant = run(() => { attempts++; return "duplicate"; });
  return permission.then(() => "connected");
});

assert.equal(startedSynchronously, true, "start work stays inside the user-activation call stack");
assert.equal(attempts, 1, "the task runs once before microphone permission settles");
assert.strictEqual(reentrant, start, "reentrant callers share the reserved promise");
const secondClick = run(() => { attempts++; return "duplicate"; });
const typedPrompt = run(() => { attempts++; return "duplicate"; });
assert.strictEqual(secondClick, start, "a second start click joins the permission request");
assert.strictEqual(typedPrompt, start, "typed send joins the same pending start");
assert.equal(attempts, 1, "concurrent callers cannot create another session");

resolvePermission();
assert.equal(await start, "connected");
assert.equal(await run(() => { attempts++; return "next session"; }), "next session");
assert.equal(attempts, 2, "a settled flight allows a later session attempt");

const failure = new Error("permission/setup failed");
await assert.rejects(run(() => Promise.reject(failure)), error => error === failure);
assert.equal(await run(() => "recovered"), "recovered", "rejection releases the flight for retry");
await assert.rejects(run(() => { throw failure; }), error => error === failure);
assert.equal(await run(() => "recovered again"), "recovered again", "synchronous throws also release the flight");

console.log("Session startup single-flight tests passed: synchronous activation, permission-pending dedupe, typed-send coalescing, retry after resolve/reject/throw");
