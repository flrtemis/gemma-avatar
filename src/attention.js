/**
 * Pointer attention — the idle avatar notices the real pointer.
 *
 * Honest scope (kept in sync with ATTENTION.md):
 *  - Gaze is driven by browser pointer *events*: the user's own input.
 *  - Reaches are tested by the engine's three.js *ray cast* (TalkingHead
 *    `touchAt`), which reports whether the ray intersected the avatar mesh.
 *  - Neither is camera or microphone perception. Nothing here sees or hears
 *    the user; it only reacts to input their own devices already produce.
 *
 * Policy lives on AvatarStage (rig readiness, conversation choreography,
 * speaking/gesture ownership, explicit-gaze holds). This module owns the
 * input side: throttling, a movement deadzone, heartbeat re-issue, and
 * tap-vs-drag disambiguation so a camera-orbit drag never becomes a reach.
 */

/** Movement below this (px) does not re-issue gaze; a heartbeat does. */
const DEFAULT_THROTTLE_MS = 120;
const DEFAULT_DEADZONE_PX = 10;
const DEFAULT_HEARTBEAT_MS = 1500;
/** pointerup within this distance of pointerdown counts as a tap. */
const DEFAULT_TAP_SLOP_PX = 6;
/** A tap whose down→up span exceeds this is stale, not a tap. */
const DEFAULT_TAP_MAX_AGE_MS = 500;

export class PointerAttention {
  /**
   * @param {{ stage: import("./avatar.js").AvatarStage,
   *           now?: () => number,
   *           report?: (tag: string, data?: Record<string, unknown>) => void }} opt
   */
  constructor({ stage, now = () => Date.now(), report = () => {} } = {}) {
    if (!stage) throw new Error("PointerAttention requires a stage");
    this.stage = stage;
    this.now = now;
    this.report = report;
    this.throttleMs = DEFAULT_THROTTLE_MS;
    this.deadzonePx = DEFAULT_DEADZONE_PX;
    this.heartbeatMs = DEFAULT_HEARTBEAT_MS;
    this.tapSlopPx = DEFAULT_TAP_SLOP_PX;
    this.tapMaxAgeMs = DEFAULT_TAP_MAX_AGE_MS;
    // −∞ so the first move at any test clock (including t=0) is eligible.
    this._lastIssueTry = Number.NEGATIVE_INFINITY;
    this._lastIssued = null;
    this._lastIssuedAt = Number.NEGATIVE_INFINITY;
    this._down = null;
    this._secondaryPointers = new Set();
    this._listeners = null;
    // Bound DOM handlers so attach/detach can add and remove the same refs.
    this._onMove = (e) => {
      if (e.isPrimary === false) return; // ignore extra fingers
      this.onMove(e.clientX, e.clientY);
    };
    this._onDown = (e) => {
      if (e.isPrimary === false) {
        if (e.pointerId != null) this._secondaryPointers.add(e.pointerId);
        // A second finger cancels any pending tap; a primary pointerup after
        // this is part of a multi-touch gesture, not a reach.
        this._down = null;
        return;
      }
      if (e.button !== 0 || this._secondaryPointers.size) return;
      this.onDown(e.clientX, e.clientY, e.pointerId);
    };
    this._onUp = (e) => {
      if (e.isPrimary === false) {
        if (e.pointerId != null) this._secondaryPointers.delete(e.pointerId);
        return;
      }
      if (e.button !== 0) return;
      this.onUp(e.clientX, e.clientY, e.pointerId);
    };
    this._onCancel = (e) => {
      if (e?.isPrimary === false) {
        if (e.pointerId != null) this._secondaryPointers.delete(e.pointerId);
        return;
      }
      if (this._down && (this._down.pointerId == null || e?.pointerId == null || this._down.pointerId === e.pointerId)) {
        this._down = null;
      }
    };
  }

  /**
   * Gaze follows the pointer anywhere in the window; taps are read on the
   * stage node so overlay UI (panels, footer, dialogs) never reaches.
   * @param {Window | { addEventListener: Function, removeEventListener: Function }} win
   * @param {HTMLElement | { addEventListener: Function, removeEventListener: Function }} stageNode
   */
  attach(win, stageNode) {
    if (this._listeners || !win?.addEventListener || !stageNode?.addEventListener) return;
    win.addEventListener("pointermove", this._onMove);
    stageNode.addEventListener("pointerdown", this._onDown);
    stageNode.addEventListener("pointerup", this._onUp);
    stageNode.addEventListener("pointercancel", this._onCancel);
    this._listeners = { win, stageNode };
  }

  detach() {
    const l = this._listeners;
    if (!l) return;
    l.win.removeEventListener("pointermove", this._onMove);
    l.stageNode.removeEventListener("pointerdown", this._onDown);
    l.stageNode.removeEventListener("pointerup", this._onUp);
    l.stageNode.removeEventListener("pointercancel", this._onCancel);
    this._listeners = null;
    this._down = null;
    this._secondaryPointers.clear();
  }

  /**
   * One pointer-move evaluation: throttle first, then deadzone-vs-heartbeat.
   * Skips are recorded by the stage (telemetry), not traced, to keep the
   * server log quiet — this can fire ~8×/s.
   * @param {number} x clientX (viewport coordinates, same space as lookAt)
   * @param {number} y clientY
   * @returns {{ attempted: boolean, reason?: string }}
   */
  onMove(x, y) {
    const t = this.now();
    if (t - this._lastIssueTry < this.throttleMs) return { attempted: false, reason: "throttled" };
    const moved = this._lastIssued
      ? Math.hypot(x - this._lastIssued.x, y - this._lastIssued.y)
      : Number.POSITIVE_INFINITY;
    const heartbeatDue = t - this._lastIssuedAt >= this.heartbeatMs;
    if (moved < this.deadzonePx && !heartbeatDue) return { attempted: false, reason: "deadzone" };
    this._lastIssueTry = t;
    const res = this.stage.lookAtPointer(x, y);
    if (res.attempted) {
      this._lastIssued = { x, y };
      this._lastIssuedAt = t;
    }
    return res;
  }

  /** @param {number} x @param {number} y */
  onDown(x, y, pointerId = null) {
    this._down = { x, y, t: this.now(), pointerId: pointerId ?? null };
  }

  /**
   * A stationary press-release on the stage becomes a reach; anything that
   * moved beyond the slop is an orbit drag and is left to the camera.
   * @param {number} x @param {number} y
   * @returns {{ attempted: boolean, hit?: boolean, reason?: string }}
   */
  onUp(x, y, pointerId = null) {
    const down = this._down;
    if (!down) return { attempted: false, reason: "no_pointer_down" };
    if (down.pointerId != null && pointerId != null && down.pointerId !== pointerId) {
      return { attempted: false, reason: "pointer_mismatch" };
    }
    this._down = null;
    const age = this.now() - down.t;
    if (age > this.tapMaxAgeMs) return { attempted: false, reason: "stale_press" };
    if (Math.hypot(x - down.x, y - down.y) > this.tapSlopPx) {
      return { attempted: false, reason: "drag" };
    }
    const res = this.stage.reachAt(x, y);
    this.report("pointer-reach", {
      attempted: res.attempted,
      hit: res.hit ?? null,
      reason: res.reason ?? null,
    });
    return res;
  }
}
