import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { GESTURE_CATALOG, AVATAR_GESTURES, performGesture, mountGestureControls } from '../../src/gestures.js';
const engine = fs.readFileSync(new URL('../../node_modules/@met4citizen/talkinghead/modules/talkinghead.mjs', import.meta.url), 'utf8');
const calls = [];
const head = {
  armature: {}, gestureTemplates: {}, animEmojis: {},
  stopGesture: (...args) => calls.push(['stop', ...args]),
  playGesture: (...args) => calls.push(['play', ...args]),
  setView: view => calls.push(['view', view]),
};
assert.equal(GESTURE_CATALOG.length, 14);
assert.equal(new Set(AVATAR_GESTURES).size, 14);
for (const g of GESTURE_CATALOG.filter(g => g.kind !== 'authored')) {
  assert.ok(engine.includes(`'${g.action}':`), `${g.action} is provided by installed engine`);
  (g.kind === 'hand' ? head.gestureTemplates : head.animEmojis)[g.action] = {};
  performGesture(head, g.id, { duration: 2, mirror: true });
  assert.deepEqual(calls.at(-2), ['stop', 180]);
  assert.deepEqual(calls.at(-1), ['play', g.action, 2, g.kind === 'hand', 350]);
}
assert.throws(() => performGesture(null, 'nod'), /loading/);
assert.throws(() => performGesture(head, 'invented'), /Unknown/);
for (const duration of [0, 7, NaN, Infinity, '3']) assert.throws(() => performGesture(head, 'nod', { duration }));
assert.throws(() => performGesture(head, 'nod', { mirror: 'yes' }));
const missing = { ...head, animEmojis: {} };
assert.throws(() => performGesture(missing, 'nod'), /does not provide/);
const dom = new JSDOM(fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8'));
const root = dom.window.document.querySelector('#gesture-panel');
const toggle = dom.window.document.querySelector('#gesture-btn');
const presenceControls = [
  ['[data-presence-mood]', '[data-presence-apply-mood]'],
  ['[data-presence-expression]', '[data-presence-apply-expression]'],
  ['[data-presence-gaze]', '[data-presence-apply-gaze]'],
  ['[data-presence-idle]', '[data-presence-apply-idle]'],
];
for (const [selectSelector, buttonSelector] of presenceControls) {
  const select = root.querySelector(selectSelector);
  const button = root.querySelector(buttonSelector);
  const label = root.querySelector(`label[for="${select.id}"]`);
  assert.equal(label.control, select, 'Each presence select has its own explicit label');
  assert.equal(label.contains(button), false, 'Action buttons stay outside labels');
  assert.equal(select.parentElement, button.parentElement, 'Select and action share a control row');
}
assert.equal(root.querySelector('.presence-controls label button'), null, 'No button is nested in a label');
let played;
const toolCalls = [];
const stage = {
  head,
  playGesture: (id, options) => { played = { id, options }; return performGesture(head, id, options); },
  runTool: (name, args) => { toolCalls.push({ name, args }); return `${name} applied`; },
  getBodyState: () => ({ rigReady: true }),
};
const before = calls.length;
mountGestureControls({ root, toggle, stage });
assert.equal(calls.length, before, 'Mounting never starts gestures');
assert.equal(root.hidden, true);
toggle.click();
assert.equal(root.hidden, false);
assert.equal(toggle.getAttribute('aria-expanded'), 'true');
assert.equal(root.querySelectorAll('[data-gesture]').length, 14);
assert.equal(toolCalls.length, 0, 'Mounting presence controls never changes the avatar');
root.querySelector('[data-gesture="namaste"]').click();
assert.equal(played.id, 'namaste');
assert.equal(played.options.duration, 2.5);
root.querySelector('[data-gesture-mirror]').checked = true;
root.querySelector('[data-gesture="thumbup"]').click();
assert.equal(played.options.mirror, true);
root.querySelector('[data-gesture-stop]').click();
assert.deepEqual(calls.at(-1), ['stop', 250]);
const view = root.querySelector('[data-gesture-view]');
view.value = 'full'; view.dispatchEvent(new dom.window.Event('change'));
assert.deepEqual(calls.at(-1), ['view', 'full']);
root.querySelector('[data-presence-mood]').value = 'happy';
root.querySelector('[data-presence-apply-mood]').click();
root.querySelector('[data-presence-expression]').value = '🤔';
root.querySelector('[data-presence-apply-expression]').click();
root.querySelector('[data-presence-gaze]').value = 'left';
root.querySelector('[data-presence-apply-gaze]').click();
root.querySelector('[data-presence-idle]').value = 'subtle';
root.querySelector('[data-presence-apply-idle]').click();
assert.deepEqual(toolCalls, [
  { name: 'set_mood', args: { mood: 'happy' } },
  { name: 'make_facial_expression', args: { emoji: '🤔' } },
  { name: 'look_at', args: { target: 'left', duration: 1.5 } },
  { name: 'set_idle_style', args: { style: 'subtle' } },
]);
assert.equal(root.querySelector('[data-gesture-status]').textContent, 'set_idle_style applied');
root.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
assert.equal(root.hidden, true);
assert.equal(toggle.getAttribute('aria-expanded'), 'false');
stage.playGesture = () => { throw new Error('Wait for the avatar'); };
root.querySelector('[data-gesture="nod"]').click();
assert.match(root.querySelector('[data-gesture-status]').textContent, /Wait for the avatar/);
const source = fs.readFileSync(new URL('../../src/gestures.js', import.meta.url), 'utf8');
assert.doesNotMatch(source, /speechSynthesis|speakDemo|fetch\s*\(|getUserMedia/);
console.log('10 real engine gestures, validation, mirror/duration, single-gesture replacement, framing, silent UI and close/stop tests passed');
