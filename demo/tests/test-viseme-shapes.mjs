import assert from 'node:assert/strict';
import { buildVisemeTimeline, DemoLips } from '../../src/demo-voice.js';
const keys = text => buildVisemeTimeline(text).map(f => f.key).filter(Boolean);
for (const word of ['bat', 'pat', 'mat']) {
  const sequence = keys(word);
  assert.equal(sequence[0], 'viseme_PP', `${word}: lips close before vowel`);
  assert.equal(sequence[1], 'viseme_aa', `${word}: vowel is not lost`);
  assert.equal(sequence[2], 'viseme_DD', `${word}: final consonant retained`);
}
assert.deepEqual(keys('fish'), ['viseme_FF', 'viseme_I', 'viseme_CH']);
assert.deepEqual(keys('thin'), ['viseme_TH', 'viseme_I', 'viseme_nn']);
assert.equal(keys('cat')[0], 'viseme_kk');
assert.equal(keys('city')[0], 'viseme_SS');
assert.equal(keys('know')[0], 'viseme_nn');
assert.equal(keys('make').at(-1), 'viseme_kk');
assert.equal(keys('happy').filter(k => k === 'viseme_PP').length, 1);
assert.deepEqual(buildVisemeTimeline(''), []);
const values = new Map();
const lips = new DemoLips((k, v) => values.set(k, v));
lips.start('ab');
lips.update(40); // Open vowel.
assert.ok(values.get('viseme_aa') > 0);
lips.update(55); // Lip closure starts.
assert.equal(values.get('viseme_aa'), 0, 'Open vowel does not survive a full lip closure');
assert.equal(values.get('viseme_PP'), 1);
console.log('Ordered mouth shapes and lip closure tests passed');
