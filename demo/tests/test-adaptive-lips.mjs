import assert from 'node:assert/strict';
import { DemoLips, buildVisemeTimeline } from '../../src/demo-voice.js';
const duration = text => buildVisemeTimeline(text).reduce((s, f) => s + f.ms, 0);
const lips = new DemoLips(() => {});
function observe(rate) {
  lips.start('baby paper', 'ava');
  lips.syncBoundary(0, 1000);
  lips.syncBoundary(5, 1000 + duration('baby') / rate);
}
observe(1.4);
assert.equal(lips._wordRates.get('baby'), 1);
observe(1.4);
assert.ok(lips._wordRates.get('baby') > 1);
assert.ok(lips._wordRates.get('baby') <= 1.08, 'Rate change is slew-limited');
for (let i = 0; i < 8; i++) observe(1.4);
assert.equal(lips._wordSamples.get('baby').length, 5, 'Rolling history bounded');
assert.equal(lips._rate, 1, 'No transfer to paper');
const rate = lips._wordRates.get('baby');
observe(0.66);
assert.equal(lips._wordRates.get('baby'), rate, 'Outlier rejected after stable evidence');
assert.equal(lips.timingSummary().rejected, 1);
observe(8);
assert.equal(lips._wordRates.get('baby'), rate, 'Implausible ratio rejected');
lips.start('baby paper', 'ava');
lips.syncBoundary(0, 1000);
const next = duration('baby ');
const advance = dt => { for (let t = 0; t < dt; t += 10) lips.update(Math.min(10, dt - t)); };
advance(next / lips._rate + 80);
assert.ok(lips._holding, 'Do not speak next word early while waiting for boundary');
assert.equal(lips.boundaryDriftMs(5), 0);
assert.ok(lips.timingSummary().gateHoldMs > 0);
lips.syncBoundary(5, 2000);
assert.equal(lips._holding, false);
assert.equal(lips._rate, 1);
// Missing events cannot stall the animation indefinitely.
lips.start('baby paper', 'ava');
advance(250);
assert.equal(lips.timingSummary().gateTimeouts, 1);
assert.equal(lips._gatePosition, null);
lips.pause();
const index = lips._index, clock = lips._clock;
advance(100);
assert.equal(lips._index, index);
assert.equal(lips._clock, clock);
lips.resume();
advance(20);
assert.ok(lips._index !== index || lips._clock !== clock);
lips.stop();
assert.equal(lips.active, false);
assert.equal(lips._wordSamples.size, 0);
// Replay a real event-arrival sequence from the previous browser test.
const replay = new DemoLips(() => {});
replay.start('Five very fluffy feathers floated by.', 'ava');
let last = 0;
for (const [offset, at] of [[0,133],[5,577],[10,934],[17,1355],[26,1824],[34,2196]]) {
  for (let t = last; t < at; t += 10) replay.update(Math.min(10, at - t));
  replay.syncBoundary(offset, at);
  last = at;
}
assert.equal(replay.timingSummary().corrections, 6);
assert.ok(replay.timingSummary().gateHoldMs > 0);
assert.equal(replay.boundaryDriftMs(34), 0, 'Re-anchored to last reported word');
console.log('Guarded online learning, boundary gates, timeout, pause and recorded-event replay passed');
