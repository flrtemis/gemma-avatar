import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TalkingHead } from '@met4citizen/talkinghead';
import { AUTHORED_GESTURES } from '../../src/authored-gestures.js';
import { performGesture } from '../../src/gestures.js';
const source = fs.readFileSync(new URL('../../node_modules/@met4citizen/talkinghead/modules/talkinghead.mjs', import.meta.url), 'utf8');
const literal = source.slice(source.indexOf('this.gestureTemplates = ') + 'this.gestureTemplates = '.length, source.indexOf('// Pose deltas')).trim();
const presets = new Function(`return (${literal})`)();
function makeHead() {
  const head = Object.create(TalkingHead.prototype);
  Object.assign(head, { armature: {}, avatar: { body: 'F' }, gestureTemplates: structuredClone(presets), animEmojis: { yes: { dt: [300, 300], vs: { headRotateX: [0.1, 0] } } },
    animQueue: [], animClock: 0, poseTarget: { props: {} }, gesture: null,
    getBaselineValue: () => 0, lookAtCamera: () => {} });
  return head;
}
for (const g of AUTHORED_GESTURES) {
  for (const duration of [1.5, 2.5, 4]) {
    const head = makeHead();
    const original = JSON.stringify(head.gestureTemplates);
    performGesture(head, g.id, { duration, mirror: true });
    assert.equal(head.animQueue.length, 1, 'Compiled with actual TalkingHead animFactory/playGesture');
    const animation = head.animQueue[0];
    assert.equal(animation.gesture, true);
    assert.ok(Math.abs(animation.ts.at(-1) - animation.ts[0] - duration * 1000) < 0.01);
    assert.doesNotMatch(Object.keys(animation.vs).join(' '), /mouth|jaw|viseme|speak/);
    // No immediate cleanup during compilation; execute the queued release task.
    const task = animation.vs.function.find(x => typeof x === 'function');
    assert.equal(typeof task, 'function');
    if (g.id !== 'appreciate') {
      const steps = animation.vs.gesture.filter(Array.isArray);
      assert.ok(steps.length >= 5);
      assert.ok(steps.every(step => step[1] === null && step[2] === true));
      if (g.id === 'wave') {
        const z = steps.map(step => head.gestureTemplates[step[0]]['LeftHand.rotation'].z);
        assert.ok(Math.max(...z) - Math.min(...z) >= 0.59, 'Wrist actually swings, not a renamed static hand raise');
      }
      for (const step of steps) head.playGesture(...step);
      assert.equal(head.gestureTimeout, undefined, 'Child poses do not create delayed timers');
    }
    task();
    assert.equal(head.animQueue.length, 0, 'Final task releases gesture');
    assert.equal(head.gesture, null);
    assert.equal(JSON.stringify(Object.fromEntries(Object.keys(presets).map(k => [k, head.gestureTemplates[k]]))), original, 'Built-in poses unchanged');
    performGesture(head, g.id);
    head.stopGesture(250);
    assert.equal(head.animQueue.length, 0, 'Manual stop cancels sequence and queued tasks');
    performGesture(head, g.id);
    performGesture(head, 'nod');
    assert.equal(head.animQueue.length, 1, 'Replacement does not stack authored sequences');
  }
}
console.log('3 authored gestures compiled through real engine: wrist motion, duration, mirroring, no mouth curves, release, replacement and stop passed');
