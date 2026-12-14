// Pointer attention: policy (AvatarStage) + input handling (PointerAttention).
// Uses the REAL src/avatar.js and src/attention.js with a fake engine head —
// no DOM, no WebGL. Time and scheduling are injected for determinism.
import assert from "node:assert/strict";

globalThis.AudioWorkletNode ??= class AudioWorkletNode {};
const { AvatarStage } = await import("../../src/avatar.js");
const { PointerAttention } = await import("../../src/attention.js");

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  ok  ${name}`);
  } else {
    fail++;
    console.log(`FAIL  ${name} ${detail}`);
  }
}

const rect = { left: 100, top: 50, width: 400, height: 500 };

function makeHead() {
  const calls = [];
  const head = {
    armature: {},
    camera: {},
    animQueue: [],
    opt: {},
    gesture: null,
    isSpeaking: false,
    touchAtResult: true,
    throwOnTouch: false,
    nodeAvatar: { getBoundingClientRect: () => rect },
    lookAt: (x, y, ms) => calls.push(["lookAt", x, y, ms]),
    stopGesture: () => calls.push(["stopGesture"]),
    touchAt(x, y) {
      calls.push(["touchAt", x, y]);
      if (head.throwOnTouch) throw new Error("ik failed");
      return head.touchAtResult;
    },
  };
  return { head, calls };
}

/** Stage with injectable clock + captured release scheduler. */
function makeStage() {
  const stage = new AvatarStage({ getBoundingClientRect: () => rect });
  const { head, calls } = makeHead();
  stage.head = head;
  let t = 0;
  const now = () => t;
  const scheduled = [];
  const unscheduled = [];
  let sid = 0;
  stage._now = now;
  stage._schedule = (fn, ms) => {
    scheduled.push({ fn, ms, id: ++sid });
    return sid;
  };
  stage._unschedule = (id) => unscheduled.push(id);
  return {
    stage,
    head,
    calls,
    scheduled,
    unscheduled,
    get t() {
      return t;
    },
    set t(v) {
      t = v;
    },
  };
}

// ── A. Admission policy ────────────────────────────────────────────────────
{
  const bare = new AvatarStage({});
  const r = bare.lookAtPointer(10, 20);
  check("no rig -> gaze refused with rig_not_ready", r.attempted === false && r.reason === "rig_not_ready", JSON.stringify(r));
  const rr = bare.reachAt(10, 20);
  check("no rig -> reach refused with rig_not_ready", rr.attempted === false && rr.reason === "rig_not_ready", JSON.stringify(rr));
}

{
  const env = makeStage();
  const { stage, head, calls } = env;
  check("default conversation state is resting (idle)", stage.conversationState === "idle");

  const ok = stage.lookAtPointer(300, 400);
  check("resting + idle rig -> gaze attempted", ok.attempted === true, JSON.stringify(ok));
  check("gaze calls engine lookAt with viewport coords", JSON.stringify(calls.at(-1)) === JSON.stringify(["lookAt", 300, 400, 900]));
  check("gaze telemetry records the point", stage.pointerAttentionState().lastGaze?.x === 300 && stage.pointerAttentionState().lastGaze?.y === 400);

  // Explicit gaze tool holds priority for its span + grace.
  env.t = 1000;
  const out = stage.runTool("look_at", { target: "left", duration: 1 });
  check("explicit look_at still works (regression)", /^Looking left/.test(out), String(out));
  const held = stage.lookAtPointer(350, 420);
  check("pointer gaze yields to an explicit look_at hold", held.attempted === false && held.reason === "explicit_gaze", JSON.stringify(held));
  env.t = 1000 + 1000 + 250 + 1;
  const after = stage.lookAtPointer(350, 420);
  check("pointer gaze resumes after the explicit hold expires", after.attempted === true, JSON.stringify(after));

  stage.setConversationState("ai-speaking");
  check("conversation_active blocks gaze", stage.lookAtPointer(1, 2).reason === "conversation_active");
  check("conversation_active blocks reach", stage.reachAt(1, 2).reason === "conversation_active");
  stage.setConversationState("idle");

  head.isSpeaking = true;
  check("speaking blocks gaze", stage.lookAtPointer(1, 2).reason === "speaking");
  check("speaking blocks reach", stage.reachAt(1, 2).reason === "speaking");
  head.isSpeaking = false;

  head.gesture = {};
  check("hand pose (head.gesture) blocks gaze", stage.lookAtPointer(1, 2).reason === "gesture_active");
  check("hand pose (head.gesture) blocks reach", stage.reachAt(1, 2).reason === "gesture_active");
  head.gesture = null;

  head.animQueue = [{ gesture: true }, { template: { name: "idle" } }];
  check("tagged gesture animation blocks gaze", stage.lookAtPointer(1, 2).reason === "gesture_active");
  check("untagged animations alone do not block gaze", (() => {
    head.animQueue = [{ template: { name: "lookat" } }];
    return stage.lookAtPointer(4, 5).attempted === true;
  })());
  head.animQueue = [];

  stage.setPointerAttentionEnabled(false);
  check("disabled -> gaze refused", stage.lookAtPointer(1, 2).reason === "disabled");
  check("disabled -> reach refused", stage.reachAt(1, 2).reason === "disabled");
  stage.setPointerAttentionEnabled(true);

  check("NaN coordinates refused", stage.lookAtPointer(NaN, 5).reason === "invalid_coordinates");
}

// ── B. Reach mechanics ─────────────────────────────────────────────────────
{
  const { stage, calls, scheduled, unscheduled } = makeStage();

  const hit = stage.reachAt(200, 300);
  check("hit reach attempted + reported", hit.attempted === true && hit.hit === true, JSON.stringify(hit));
  check("reach calls engine touchAt once", JSON.stringify(calls) === JSON.stringify([["touchAt", 200, 300]]));
  check("hit schedules a release after 1400 ms", scheduled.length === 1 && scheduled[0].ms === 1400, JSON.stringify(scheduled.map(s => s.ms)));

  // Release runs the engine's miss path (off-viewport tap -> arms to rest).
  scheduled[0].fn();
  check("release taps off-viewport to restore the rest pose", JSON.stringify(calls.at(-1)) === JSON.stringify(["touchAt", -1e6, -1e6]));

  // A second reach cancels the previous release timer.
  stage.reachAt(210, 310);
  const pendingBefore = scheduled.at(-1);
  stage.reachAt(220, 320);
  check("a new reach unschedules the pending release", unscheduled.includes(pendingBefore.id), JSON.stringify({ unscheduled, ids: scheduled.map(s => s.id) }));

  // A miss never schedules a release (the engine already restored).
  const before = scheduled.length;
  stage.head.touchAtResult = false;
  const miss = stage.reachAt(5, 5);
  check("miss reach reports hit=false", miss.attempted === true && miss.hit === false, JSON.stringify(miss));
  check("miss does not schedule a release", scheduled.length === before, `${before} -> ${scheduled.length}`);
  stage.head.touchAtResult = true;

  // Engine errors become honest refusals, not crashes.
  stage.head.throwOnTouch = true;
  const err = stage.reachAt(50, 60);
  check("engine throw -> engine_error refusal", err.attempted === false && err.reason === "engine_error", JSON.stringify(err));
  stage.head.throwOnTouch = false;

  // Gesture taking the arms during the hold skips the release.
  stage.reachAt(240, 340);
  const pending = scheduled.at(-1);
  stage.head.gesture = {};
  const callsBeforeRelease = calls.length;
  pending.fn();
  check("release skipped while a gesture owns the arms", calls.length === callsBeforeRelease, JSON.stringify(calls.slice(callsBeforeRelease)));
  stage.head.gesture = null;

  const tel = stage.pointerAttentionState();
  check("reach telemetry keeps hit + honest evidence", tel.lastReach?.hit === true && tel.evidence === "pointer_input_events_and_engine_ray_cast", JSON.stringify(tel));
  check("telemetry note disclaims camera perception", /Not camera or microphone perception/.test(tel.note));
}

// ── C. Controller: throttle, deadzone, heartbeat, taps ─────────────────────
{
  // Spy stage: isolates controller logic from engine policy.
  const gazeCalls = [];
  const reachCalls = [];
  const reports = [];
  const spy = {
    lookAtPointer: (x, y) => {
      gazeCalls.push([x, y]);
      return { attempted: true };
    },
    reachAt: (x, y) => {
      reachCalls.push([x, y]);
      return { attempted: true, hit: true };
    },
  };
  let t = 0;
  const attn = new PointerAttention({
    stage: spy,
    now: () => t,
    report: (tag, data) => reports.push([tag, data]),
  });

  t = 0;
  attn.onMove(100, 100);
  check("first move issues gaze", gazeCalls.length === 1, JSON.stringify(gazeCalls));
  t = 100;
  const fast = attn.onMove(200, 100);
  check("throttle blocks an issue inside 120 ms", fast.reason === "throttled" && gazeCalls.length === 1, JSON.stringify(fast));
  t = 130;
  const small = attn.onMove(105, 100);
  check("sub-deadzone movement does not re-issue", small.reason === "deadzone" && gazeCalls.length === 1, JSON.stringify(small));
  t = 1500;
  attn.onMove(200, 100);
  check("heartbeat re-issues a resting pointer after 1500 ms", gazeCalls.length === 2, JSON.stringify(gazeCalls));
  t = 1630;
  attn.onMove(215, 100);
  check("movement ≥10 px past the throttle issues again", gazeCalls.length === 3, JSON.stringify(gazeCalls));
  t = 1640;
  attn.onMove(900, 900);
  check("throttle still applies after a big jump", gazeCalls.length === 3, JSON.stringify(gazeCalls));

  // Stage refusals propagate and do not update the issued point.
  const refuse = { lookAtPointer: () => ({ attempted: false, reason: "conversation_active" }), reachAt: spy.reachAt };
  const attn2 = new PointerAttention({ stage: refuse, now: () => t, report: () => {} });
  t = 10000;
  const refused = attn2.onMove(1, 1);
  check("stage refusal propagates to the controller", refused.reason === "conversation_active", JSON.stringify(refused));

  // Tap vs drag vs stale press.
  t = 20000;
  attn.onDown(100, 100);
  t = 20010;
  attn.onUp(102, 101);
  check("stationary press-release becomes a reach", reachCalls.length === 1, JSON.stringify(reachCalls));
  check("reach attempt is traced", reports.some(([tag, d]) => tag === "pointer-reach" && d.attempted === true), JSON.stringify(reports));

  t = 21000;
  attn.onDown(100, 100);
  t = 21020;
  attn.onUp(140, 130);
  check("a drag (orbit) never reaches", reachCalls.length === 1, JSON.stringify(reachCalls));

  t = 22000;
  attn.onDown(100, 100);
  t = 22600;
  attn.onUp(100, 100);
  check("a press held past 500 ms is stale, not a tap", reachCalls.length === 1, JSON.stringify(reachCalls));

  const noDown = attn.onUp(10, 10);
  check("pointerup without pointerdown is ignored", noDown.reason === "no_pointer_down" && reachCalls.length === 1, JSON.stringify(noDown));

  // DOM handler guards: secondary button and non-primary pointers.
  attn._onDown({ button: 2, clientX: 5, clientY: 5 });
  attn._onUp({ button: 2, clientX: 5, clientY: 5 });
  check("right-button presses never reach", reachCalls.length === 1, JSON.stringify(reachCalls));
  attn._onMove({ isPrimary: false, clientX: 700, clientY: 700 });
  check("non-primary pointers do not steer gaze", gazeCalls.length === 3, JSON.stringify(gazeCalls));
  attn._onMove({ isPrimary: true, clientX: 700, clientY: 700 });
  check("primary pointer moves steer gaze", gazeCalls.length === 4, JSON.stringify(gazeCalls));

  const reachesBeforeSecondary = reachCalls.length;
  attn._onDown({ isPrimary: false, button: 0, pointerId: 2, clientX: 5, clientY: 5 });
  attn._onUp({ isPrimary: false, button: 0, pointerId: 2, clientX: 5, clientY: 5 });
  check("non-primary pointer down/up never reaches", reachCalls.length === reachesBeforeSecondary, JSON.stringify(reachCalls));

  t = 23000;
  attn._onDown({ isPrimary: true, button: 0, pointerId: 7, clientX: 50, clientY: 60 });
  attn._onDown({ isPrimary: false, button: 0, pointerId: 8, clientX: 55, clientY: 65 });
  attn._onUp({ isPrimary: true, button: 0, pointerId: 7, clientX: 50, clientY: 60 });
  check("a second finger cancels the pending primary tap", reachCalls.length === reachesBeforeSecondary, JSON.stringify(reachCalls));
  attn._onUp({ isPrimary: false, button: 0, pointerId: 8, clientX: 55, clientY: 65 });

  t = 24000;
  attn._onDown({ isPrimary: true, button: 0, pointerId: 9, clientX: 50, clientY: 60 });
  const mismatch = attn.onUp(50, 60, 10);
  check("pointerup from a different pointer cannot consume a tap", mismatch.reason === "pointer_mismatch" && reachCalls.length === reachesBeforeSecondary, JSON.stringify(mismatch));
  const matched = attn.onUp(50, 60, 9);
  check("matching pointer ID completes the pending tap", matched.attempted === true && reachCalls.length === reachesBeforeSecondary + 1, JSON.stringify(matched));
}

// ── D. attach/detach routes DOM events to the stage ────────────────────────
{
  const gazeCalls = [];
  const reachCalls = [];
  const spy = {
    lookAtPointer: (x, y) => {
      gazeCalls.push([x, y]);
      return { attempted: true };
    },
    reachAt: (x, y) => {
      reachCalls.push([x, y]);
      return { attempted: true, hit: false };
    },
  };
  let t = 0;
  const attn = new PointerAttention({ stage: spy, now: () => t, report: () => {} });
  const winEvents = {};
  const stageEvents = {};
  const fakeWin = {
    addEventListener: (name, fn) => (winEvents[name] = fn),
    removeEventListener: (name, fn) => {
      if (winEvents[name] === fn) delete winEvents[name];
    },
  };
  const fakeStageNode = {
    addEventListener: (name, fn) => (stageEvents[name] = fn),
    removeEventListener: (name, fn) => {
      if (stageEvents[name] === fn) delete stageEvents[name];
    },
  };
  attn.attach(fakeWin, fakeStageNode);
  check("attach registers move/down/up/cancel handlers",
    typeof winEvents.pointermove === "function" &&
    typeof stageEvents.pointerdown === "function" &&
    typeof stageEvents.pointerup === "function" &&
    typeof stageEvents.pointercancel === "function");

  t = 0;
  winEvents.pointermove({ clientX: 50, clientY: 60, isPrimary: true });
  check("window pointermove reaches gaze policy", gazeCalls.length === 1, JSON.stringify(gazeCalls));
  t = 5000;
  stageEvents.pointerdown({ clientX: 70, clientY: 80, button: 0 });
  stageEvents.pointerup({ clientX: 71, clientY: 81, button: 0 });
  check("stage tap reaches the reach policy", reachCalls.length === 1, JSON.stringify(reachCalls));
  stageEvents.pointercancel({});
  check("pointercancel clears a pending press", attn._down === null);

  attn.detach();
  check("detach removes every handler",
    !winEvents.pointermove && !stageEvents.pointerdown && !stageEvents.pointerup && !stageEvents.pointercancel);
  t = 9000;
  attn.onMove(1, 1); // still callable, just not wired
  attn.attach(fakeWin, fakeStageNode);
  check("re-attach after detach works", typeof winEvents.pointermove === "function");
}

// ── E. get_body_state integration ──────────────────────────────────────────
{
  const { stage } = makeStage();
  stage.lookAtPointer(200, 300);
  const localSnapshot = stage.getBodyState();
  const body = JSON.parse(stage.runTool("get_avatar_state", {}));
  check("get_avatar_state includes pointerAttention", body.pointerAttention && body.pointerAttention.enabled === true, JSON.stringify(body.pointerAttention));
  check("pointerAttention carries honest evidence + disclaimer",
    body.pointerAttention.evidence === "pointer_input_events_and_engine_ray_cast" &&
    /Not camera or microphone perception/.test(body.pointerAttention.note));
  check("local inspector can show pointer coordinates", localSnapshot.pointerAttention.lastGaze?.x === 200 && localSnapshot.pointerAttention.lastGaze?.y === 300);
  check("model-facing state omits raw pointer coordinates",
    !Object.hasOwn(body.pointerAttention.lastGaze ?? {}, "x") && !Object.hasOwn(body.pointerAttention.lastGaze ?? {}, "y"));
  check("pre-existing state fields intact", body.rigReady === true && body.idleStyle === "attentive" && body.gesture !== undefined, JSON.stringify(Object.keys(body)));
}

console.log(`\nPointer attention tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
