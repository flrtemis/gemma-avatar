# Standalone frontend and roaming backends

The avatar does not run inference. A small host/router serves the frontend and
bridges a shared realtime transport. A backend can use any model, agent, process,
or service behind that interface. No model credentials or implementation details
belong in the browser.

## Run on a local machine or preview host

Install Bun and project dependencies (`bun install`), then set a strong random
`BACKEND_ROUTER_KEY` in the host environment and run:

```sh
NODE_ENV=production bun run start
```

The router listens on port 3000 (override with `PORT`). Use HTTPS outside a
trusted local development environment. Microphone access requires HTTPS or
localhost. The same frontend code works in both environments.

## Announce a backend

Set the same `BACKEND_ROUTER_KEY` in the announcer's environment, then run:

```sh
python3 demo/announce-backend.py --router http://localhost:3000 \
  --id local-agent --realtime-url ws://localhost:8765/v1/realtime
```

For the repository's mock backend ONLY, add `--demo-voice` to opt into browser
speech instead of backend audio. That flag defaults to false for real backends.

The announcer renews a 60-second lease every 20 seconds. It can run beside the
backend or be replaced by the backend's own HTTP request:

```text
POST /api/backend
X-Backend-Key: <operator secret>
Content-Type: application/json

{"id":"local-agent","realtimeUrl":"ws://localhost:8765/v1/realtime","ttlSeconds":60,"demoVoice":false}
```

URLs are interpreted **from the router host**. A local backend cannot be reached
from a remote preview just by saying localhost: use an operator-provided secure
network/tunnel reachable by the router. There is no network scanning, arbitrary
public registration, or automatic discovery of processes on someone else's PC.
Never send the registration key over untrusted plain HTTP. Trusted registrants
can direct the router to internal services: protect this key like an admin key.

## Selection and session boundaries

- Most recently announced live backend wins for **new sessions**.
- Expired announcements stop receiving new sessions. Expiry is not a health
  probe: the operator/backend must stop announcing when unavailable.
- Each session gets a single-use, 60-second connection grant. Once connected,
  its bridge remains pinned to the chosen endpoint even if another backend
  announces itself. Changing backends requires starting a new session.
- Grants and leases are in memory. Restarting the host disconnects sessions;
  announcers renew automatically. Conversation/memory migration is not provided.
- No backend available: return 503, not fabricated conversation.
- Existing LOAD_BALANCER_URL / SESSION_PROXY_URL settings remain a fallback when
  no announced backend is available. UPSTREAM_WS still handles legacy tunnels.
- Standalone file-analysis fallback is disabled while an announced backend is
  available, to avoid sending files to a different legacy backend. Connect first;
  attachments then travel over that session's realtime channel.

## Minimal compatibility contract

The backend must expose a WebSocket implementing the realtime event contract
already used by `src/s2s/s2s-ws-client.js`: session.created/session.update,
conversation.item.create, response.create, transcript/audio deltas and
response.done. Audio format/rates must match that client's PCM contract. It may
implement its internals however it likes. An incompatible API needs an adapter
on the backend side, not model-specific frontend code. Registration does not
verify protocol compatibility. Transport failures are surfaced, not secretly
retried on another backend (which could duplicate user actions).

The browser always receives a same-origin HTTP tunnel grant from the router;
backend addresses/registration secrets stay server-side. This survives the
preview proxy's WebSocket-upgrade limitations and avoids browser mixed-content
connections to local WebSocket endpoints.

This is transport-level roaming, not an autonomous AI backend, backend
installation, authenticated per-user routing, resource scheduling, or a
production multi-tenant gateway. Public exposure needs operator access controls,
rate/connection limits and network policy. The avatar's existing handler relay
is still an optional backend implementation, not a frontend dependency.

## Validation

```sh
node demo/tests/test-backend-router.mjs
```

Live integration test (isolated router on 3001, key `router-test-only`, no legacy
upstream, mock backend on 8765): `node demo/tests/test-router-live.mjs`. Do not
use that test key for a real deployment. The live test changes its router's
registry and should not run against a user's active router.
