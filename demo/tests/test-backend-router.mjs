import assert from 'node:assert/strict';
import { BackendRouter } from '../../src/backend-router.js';
let now = 0;
const router = new BackendRouter({ now: () => now });
assert.equal(router.grant(), null);
for (const url of ['http://localhost', 'file:///tmp/x', 'ws://user:secret@localhost']) {
  assert.throws(() => router.register({ id: 'bad', realtimeUrl: url }));
}
assert.throws(() => router.register({ id: '../bad', realtimeUrl: 'ws://localhost' }));
assert.throws(() => router.register({ id: 'bad', realtimeUrl: 'ws://localhost', ttlSeconds: 0 }));
router.register({ id: 'a', realtimeUrl: 'ws://localhost:8765/a', ttlSeconds: 300 });
const a = router.grant();
assert.equal(a.demo_voice, false);
now++;
router.register({ id: 'b', realtimeUrl: 'ws://localhost:8766/b', ttlSeconds: 10, demoVoice: true });
const b = router.grant();
assert.equal(b.demo_voice, true); // Latest announcement wins, not longest lease.
assert.equal(router.claim(a.connect_url.split('/').pop()), 'ws://localhost:8765/a');
assert.equal(router.claim(a.connect_url.split('/').pop()), null); // No grant reuse.
assert.equal(router.claim(b.connect_url.split('/').pop()), 'ws://localhost:8766/b');
now += 11000;
assert.equal(router.grant().demo_voice, false); // Expired backend no longer selected.
const expired = router.grant();
now += 61000;
assert.equal(router.claim(expired.connect_url.split('/').pop()), null);
now += 300000;
assert.equal(router.available(), false);
assert.equal(router.grant(), null);
console.log('Backend router unit tests passed');
