import assert from 'node:assert/strict';
import { DemoLips } from '../../src/demo-voice.js';
const lips = new DemoLips(() => {});
const originalNow = Date.now;
let now = 10000;
Date.now = () => now;
try {
  lips.start('A slower spoken sentence with several words.');
  lips.update(16);
  const estimated = lips._estimate;
  now += estimated * 1.5;
  lips.endUtterance();
  assert.ok(lips._rate < 1, 'Slower speech must slow the timeline, not accelerate it');
  lips.start('Hello there friend.');
  lips.update(100000); // Let estimate run out before actual speech finishes.
  assert.equal(lips.active, false);
  lips.syncBoundary(6);
  assert.equal(lips.active, true, 'Word event can re-anchor an exhausted estimate');
  assert.ok(lips._index > 0);
  const index = lips._index;
  lips.syncBoundary(-1);
  lips.syncBoundary(9999);
  assert.equal(lips._index, index, 'Invalid offsets ignored');
  lips.stop();
  assert.equal(lips.active, false);
} finally { Date.now = originalNow; }
console.log('Lip timing correction and boundary re-anchoring tests passed');
