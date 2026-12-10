import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MicrophoneMuteControl } from '../../src/microphone-mute.js';

class FakeButton {
  classes = new Set();
  attributes = new Map();
  classList = {
    toggle: (name, force) => {
      if (force) this.classes.add(name);
      else this.classes.delete(name);
    },
    contains: name => this.classes.has(name),
  };
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
}

const button = new FakeButton();
const calls = [];
let client = { setMuted: value => calls.push(value) };
const mute = new MicrophoneMuteControl(button, () => client);
assert.equal(mute.muted, false);
assert.equal(button.classList.contains('active'), false);
assert.equal(button.getAttribute('aria-label'), 'Mute microphone');
assert.equal(button.getAttribute('title'), 'Mute microphone');

assert.equal(mute.toggle(), true);
assert.deepEqual(calls, [true]);
assert.equal(button.classList.contains('active'), true);
assert.equal(button.getAttribute('aria-label'), 'Unmute microphone');
assert.equal(button.getAttribute('title'), 'Unmute microphone');

assert.equal(mute.toggle(), false);
assert.deepEqual(calls, [true, false]);
assert.equal(button.classList.contains('active'), false);

// Teardown can detach the old client before resetting the UI. A fresh client
// starts unmuted, and the control must not leave a stale red mute indicator.
mute.setMuted(true);
client = null;
assert.equal(mute.reset(), false);
assert.equal(button.classList.contains('active'), false);
assert.equal(button.getAttribute('aria-label'), 'Mute microphone');

const app = fs.readFileSync(new URL('../../src/app.js', import.meta.url), 'utf8');
assert.match(app, /const microphoneMute = new MicrophoneMuteControl\(muteBtn, \(\) => client\)/);
assert.match(app, /client = null;\s+microphoneMute\.reset\(\);\s+if \(c\)/,
  'Ending any session resets the visible mute state');
assert.match(app, /status === "closed" && client === c\) void endSession\(true\)/,
  'A normal remote close goes through mic-track cleanup');
assert.match(app, /muteBtn\.addEventListener\("click", \(\) => microphoneMute\.toggle\(\)\)/);

console.log('Mute state, accessible labels, audio-gate sync, teardown reset and remote-close cleanup passed');
