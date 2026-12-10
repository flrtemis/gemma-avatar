import { AUTHORED_GESTURES, installAuthoredGesture } from "./authored-gestures.js";
/** Engine presets plus app-authored choreography. No speech. */
export const GESTURE_CATALOG = [
  ...AUTHORED_GESTURES,
  { id: 'handup', label: 'Raise hand', description: 'Open hand raised beside the head.', kind: 'hand', action: 'handup' },
  { id: 'thumbup', label: 'Thumbs up', description: 'A positive hand signal.', kind: 'hand', action: 'thumbup' },
  { id: 'thumbdown', label: 'Thumbs down', description: 'A negative hand signal.', kind: 'hand', action: 'thumbdown' },
  { id: 'ok', label: 'OK sign', description: 'Thumb and index finger form a ring.', kind: 'hand', action: 'ok' },
  { id: 'index', label: 'Index finger', description: 'Raise an index finger to emphasize a point.', kind: 'hand', action: 'index' },
  { id: 'side', label: 'Present to side', description: 'Open-hand presentation to one side.', kind: 'hand', action: 'side' },
  { id: 'shrug', label: 'Shrug', description: 'A two-handed uncertain gesture.', kind: 'hand', action: 'shrug' },
  { id: 'namaste', label: 'Palms together', description: 'Bring both palms together in front of the body.', kind: 'hand', action: 'namaste' },
  { id: 'nod', label: 'Nod yes', description: 'Engine-provided head nod; no mouth animation.', kind: 'head', action: 'yes' },
  { id: 'shake', label: 'Shake no', description: 'Engine-provided head shake; no mouth animation.', kind: 'head', action: 'no' },
];
export const AVATAR_GESTURES = GESTURE_CATALOG.map(g => g.id);
export function performGesture(head, id, { duration = 2.5, mirror = false } = {}) {
  if (!head?.armature) throw new Error('Wait for the avatar to finish loading');
  const gesture = GESTURE_CATALOG.find(g => g.id === id);
  if (!gesture) throw new Error('Unknown gesture');
  if (!Number.isFinite(duration) || duration < 1 || duration > 6) throw new Error('Gesture duration must be between 1 and 6 seconds');
  if (typeof mirror !== 'boolean') throw new Error('Mirror must be true or false');
  if (gesture.kind === 'authored') installAuthoredGesture(head, id, mirror, duration);
  const templates = gesture.kind === 'hand' ? head.gestureTemplates : head.animEmojis;
  if (!Object.hasOwn(templates ?? {}, gesture.action)) throw new Error('This avatar engine does not provide that gesture');
  // One explicit gesture at a time. stopGesture also removes tagged head animations.
  head.stopGesture(180);
  head.playGesture(gesture.action, duration, gesture.kind === 'hand' && mirror, 350);
  return `${gesture.label} · ${duration.toFixed(1)}s${mirror && (gesture.kind === 'hand' || gesture.mirrored) ? ' · mirrored' : ''}`;
}
export function mountGestureControls({ root, toggle, stage, report = () => {} }) {
  const list = root.querySelector('[data-gesture-list]');
  const status = root.querySelector('[data-gesture-status]');
  const duration = root.querySelector('[data-gesture-duration]');
  const mirrored = root.querySelector('[data-gesture-mirror]');
  root.querySelector('[data-body-inspect]').addEventListener('click', () => {
    root.querySelector('[data-body-state]').textContent = JSON.stringify(stage.getBodyState(), null, 2);
  });
  for (const gesture of GESTURE_CATALOG) {
    const button = root.ownerDocument.createElement('button');
    button.type = 'button'; button.textContent = `${gesture.kind === 'authored' ? 'New · ' : ''}${gesture.label}`; button.title = gesture.description;
    button.dataset.gesture = gesture.id;
    button.addEventListener('click', () => {
      try {
        status.textContent = stage.playGesture(gesture.id, { duration: Number(duration.value), mirror: mirrored.checked });
        report('gesture-preview', { gesture: gesture.id });
      } catch (error) { status.textContent = error.message; }
    });
    list.append(button);
  }
  const close = () => { root.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); };
  toggle.addEventListener('click', () => { root.hidden = !root.hidden; toggle.setAttribute('aria-expanded', String(!root.hidden)); });
  root.querySelector('[data-gesture-close]').addEventListener('click', close);
  root.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  root.querySelector('[data-gesture-stop]').addEventListener('click', () => {
    stage.head?.stopGesture(250); status.textContent = 'Gesture stopped.';
  });
  const bindPresenceControl = (buttonSelector, selectSelector, toolName, getArgs) => {
    root.querySelector(buttonSelector).addEventListener('click', () => {
      try {
        const result = stage.runTool(toolName, getArgs(root.querySelector(selectSelector).value));
        status.textContent = result ?? 'Avatar controls are not ready yet.';
        report('avatar-presence-preview', { control: toolName });
      } catch (error) {
        status.textContent = error?.message ?? String(error);
      }
    });
  };
  bindPresenceControl('[data-presence-apply-mood]', '[data-presence-mood]', 'set_mood', mood => ({ mood }));
  bindPresenceControl('[data-presence-apply-expression]', '[data-presence-expression]', 'make_facial_expression', emoji => ({ emoji }));
  bindPresenceControl('[data-presence-apply-gaze]', '[data-presence-gaze]', 'look_at', target => ({ target, duration: 1.5 }));
  bindPresenceControl('[data-presence-apply-idle]', '[data-presence-idle]', 'set_idle_style', style => ({ style }));
  root.querySelector('[data-gesture-view]').addEventListener('change', e => {
    if (!stage.head?.armature) { status.textContent = 'Wait for the avatar to finish loading'; return; }
    stage.head.setView(e.target.value);
    status.textContent = 'Framing changed; hands may be easier to see in full-body view.';
  });
}
