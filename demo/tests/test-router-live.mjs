// Run against an isolated router with BACKEND_ROUTER_KEY=router-test-only;
// override ROUTER_TEST_URL and ROUTER_TEST_BACKEND_WS for non-default ports.
import assert from 'node:assert/strict';
import { HttpTunnelSocket } from '../../src/s2s/ws-tunnel.js';
const base = process.env.ROUTER_TEST_URL ?? 'http://127.0.0.1:3001';
const backendWs = process.env.ROUTER_TEST_BACKEND_WS ?? 'ws://127.0.0.1:8765/v1/realtime';
const post = (path, body, key) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Backend-Key': key } : {}) },
  body: JSON.stringify(body),
});
assert.equal((await post('/api/backend', {})).status, 403);
assert.equal((await post('/api/session', {})).status, 503);
assert.equal((await (await fetch(base + '/api/config')).json()).lb, true);
assert.equal((await post('/api/backend', { id: 'test', realtimeUrl: 'http://localhost' }, 'router-test-only')).status, 400);
assert.equal((await post('/api/backend', { id: 'test', realtimeUrl: backendWs, demoVoice: true }, 'router-test-only')).status, 200);
const grant = await (await post('/api/session', {})).json();
assert.match(grant.connect_url, /^\/api\/r[a-f0-9]{32}$/);
assert.equal(grant.demo_voice, true);
const socket = new HttpTunnelSocket(base + grant.connect_url);
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('No backend session.created event')), 8000);
    socket.addEventListener('message', event => {
      if (JSON.parse(event.data).type === 'session.created') {
        clearTimeout(timeout);
        resolve();
      }
    });
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Tunnel failed')); });
  });
  // Backend changed after grant: existing tunnel remains pinned.
  assert.equal((await post('/api/backend', { id: 'other', realtimeUrl: 'ws://127.0.0.1:1/unreachable' }, 'router-test-only')).status, 200);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Existing session was not pinned')), 8000);
    socket.addEventListener('message', event => {
      if (JSON.parse(event.data).type === 'session.updated') { clearTimeout(timeout); resolve(); }
    });
    socket.send(JSON.stringify({ type: 'session.update', session: {} }));
  });
  const replay = await fetch(base + grant.connect_url + '-different.json');
  assert.equal(replay.status, 410);
} finally {
  socket.close();
}
console.log('Live router registration, authentication, grant and real WS-over-HTTP bridge passed');
