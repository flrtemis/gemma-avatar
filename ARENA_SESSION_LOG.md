# Arena session error and recovery ledger

This is the durable, repository-level handoff for Gemma Avatar work done through Arena Agent Mode. Read it at session start. Append incidents so a later chat does not have to rediscover failures from memory.

## Safe logging rules

- Record failed server starts/stops, failed commands/tests, tool/process errors, and user-reported failures that affect recovery.
- Include the date, component, exact sanitized error or symptom, working directory/command when relevant, whether the cause is confirmed or only suspected, and the resolution/verification.
- Never record `.convo/key.txt`, access tokens, credentials, raw user messages, uploaded file contents, or unrelated personal data. Preserve stack traces only after removing secrets and private payloads.
- Append entries; do not silently rewrite an incident as resolved without noting the evidence. If the cause is unknown, say so.
- The shared-preview launcher automatically records an unexpected non-zero exit code, command, cwd, and ports in this file; `convoctl.py` automatically records CLI failures without request payloads or keys. Arena tool results and full process stderr are not automatically written into the repository; the active agent must append sanitized details and diagnosis here before the session context is lost.

## Recovery recipe

1. Check whether ports `3000` (preview) and `8765` (conversation bridge) are already listening; reuse healthy processes.
2. If both are down, use Arena's managed process launcher from the repository root with `bash demo/start-shared-preview.sh`. It bootstraps pinned Bun through npm if necessary, then starts both services together under one process handle.
3. Wait for port `3000`; confirm the bridge's `8765` startup line. The preview root and `POST /api/session` should respond successfully.
4. `demo/convoctl.py` is only a client for an already-running preview. It is not a server launcher. Use it only after startup has completed. It reads the same repository `.convo` directory as the app; `CONVO_DIR` may override it consistently.
5. If a process dies unexpectedly, save the exit code and sanitized process output here before restarting. Do not expose the relay key.

## Current verified baseline — 2026-12-10

- The shared launcher is `bash demo/start-shared-preview.sh`. It bootstraps Bun `1.4.5` from npm when absent, then starts the preview on `0.0.0.0:3000` and the conversation bridge on `0.0.0.0:8765`.
- Since `node_modules` is not guaranteed to survive a fresh workspace snapshot, the launcher checks required packages and runs `bun install --frozen-lockfile` if they are missing.
- `index.ts`, `demo/mock-s2s.js`, and `demo/convoctl.py` now resolve the conversation directory consistently from the repository root or `CONVO_DIR`, rather than relying on different working directories.
- Smoke check: preview `/` and `POST /api/session` returned HTTP 200. Running `convoctl.py observe` from `/tmp` also succeeded against the preview.
- Live tunnel suite: **55 passed, 0 failed** after the launcher and shared-path changes.

## Incidents and resolutions

### 2026-12-10 — documentation edit context mismatch

- **Symptom:** An `edit_file` attempt returned `Context not found` while trying to update the launcher-exit note.
- **Cause:** The target text was already present in the safe-logging section, so the requested exact match did not exist elsewhere. No file content was changed by the failed attempt.
- **Resolution:** Re-read the log, confirmed the exit-code behavior was already documented, and left the existing wording intact.
- **Verification:** Subsequent `git diff --check` passed.

### 2026-12-10 — intentional managed-process shutdown returned 143

- **Symptom:** `stop_process` terminated the old `preview:arena` process group; its shell output ended with `Terminated` / exit code `143`.
- **Cause:** Expected SIGTERM during deliberate replacement of the old separately launched services with the combined launcher. This was not an application startup/runtime failure.
- **Resolution:** Started `bun run preview:arena`; both ports bound successfully and remained healthy.
- **Verification:** Preview and bridge startup logs appeared; live tunnel suite passed 55/55.

### 2026-12-10 — fresh Arena branch had no Bun runtime

- **Symptom:** The session log on remote branch `arena/55f2af52-gemma-avatar` reports Bun was not installed, so `bun install --frozen-lockfile` and the preview startup command could not run. The agent temporarily installed `jsdom` with npm to complete some UI tests; this did not verify server startup.
- **Cause:** The launcher assumed the Bun executable was already provided by the sandbox, although JavaScript dependencies and the repository do not install Bun itself.
- **Resolution:** Add `demo/ensure-bun.sh` to obtain pinned Bun `1.4.5` from the official npm package into the user cache when missing. Make the startup entry point invoke this helper before dependency installation, and change session instructions to call the Bash launcher directly.
- **Verification:** Forced bootstrap from an empty temporary npm cache installed Bun `1.4.5`; launching the full preview through the Bash script with that bootstrap brought both ports up. The live tunnel suite passed 55/55.

### 2026-12-10 — stale tunnel returned 502 during preview restart

- **Symptom:** The browser logged one `tunnel-send-failed` trace with HTTP 502 immediately after the managed preview/relay restart.
- **Cause:** Likely a browser tab polling a tunnel session created by the stopped relay; that session ID is not carried over to a new relay process. This is a hypothesis, not a server-start failure.
- **Resolution:** The new server stayed up; a fresh tunnel was established by the E2E run.
- **Verification:** Tunnel suite passed 55/55 after restart. If it recurs for the user, refresh/reconnect the page once; do not restart a healthy server solely for an old tunnel ID.

### 2026-12-10 — prior-session `convoctl.py` recovery failure (user-reported)

- **Symptom:** The user reports that in an earlier Arena chat, the agent left and re-entered, read its notes, then could not restart the setup; `convoctl.py` was involved. The exact error and command were not retained.
- **Cause:** **Unconfirmed.** Inspection found a plausible failure mode: `index.ts` used a working-directory-relative `.convo`, while `convoctl.py` derived `.convo` from its repository location. Starting the app from a different directory could therefore make the client use a different key/state directory. The CLI also previously surfaced connection failures as raw tracebacks.
- **Resolution:** Resolve app, bridge, and CLI paths consistently; make the CLI report missing service/key and HTTP 403 clearly; keep the startup recipe independent of `convoctl.py`; add a single managed launcher and session-start instructions.
- **Verification:** CLI observation worked when invoked from `/tmp`; the live tunnel suite passed 55/55. This does not prove the suspected path mismatch was the historical cause.

### 2026-12-10 — gesture catalog test had stale count

- **Symptom:** After adding the authored `curious` gesture, `test-gestures.mjs` still expected 13 entries; the catalog correctly contained 14.
- **Resolution:** Updated catalog and rendered-button assertions to 14.
- **Verification:** Gesture tests pass.

### 2026-12-10 — Node control test lacked `AudioWorkletNode`

- **Symptom:** The Node-based avatar-control test environment did not define the browser `AudioWorkletNode` global.
- **Resolution:** Added a test shim; no production browser behavior changed.
- **Verification:** Avatar-control test passes.

## Known diagnostics not yet resolved

- A previous `bun --check index.ts` run reported 10 TypeScript diagnostics involving Bun route `Request.params`, a `png` property on `{}`, `{}` assigned to `undefined`, and possibly undefined `ws.data`. Do not describe that check as passing; the application has been runtime-tested separately.
- The full local Ollama/Parakeet/Qwen model stack could not be launched in this sandbox (local services/models/dependencies/GPU resources were unavailable). This is an environment limitation, not a requirement for the in-sandbox shared-avatar workflow.

### 2026-12-10T03:10:03+00:00 — `convoctl` failure (connection failure)

- **Symptom:** cannot reach the configured preview API (ConnectionRefusedError: [Errno 111] Connection refused); start the shared preview with `bun run preview:arena` or set CONVO_URL
- **Context:** Intentional closed-port test of CLI failure logging, not a live preview outage.
- **Privacy:** Request payload and relay key intentionally omitted.

### 2026-12-10 — error-log self-test assertion mismatch

- **Symptom:** A verification script asserted that the log contained `convoctl failure`, but the actual Markdown heading wraps `convoctl` in backticks, so the harness assertion failed even though the CLI had appended the error.
- **Cause:** The test searched for the wrong literal string; the logger itself worked.
- **Resolution:** Verify the concrete entry by its `ConnectionRefusedError` detail and the formatted heading.
- **Verification:** The expected CLI failure entry is present above; the successful `convoctl observe` path had already passed from `/tmp`.

### 2026-12-10 — isolated latest-branch test snapshot lacked `jsdom`

- **Symptom:** `node demo/tests/test-gestures.mjs` failed with `ERR_MODULE_NOT_FOUND: Cannot find package 'jsdom'` while reviewing the latest remote branch in a temporary source snapshot.
- **Cause:** The snapshot's tracked `node_modules` did not contain the declared test dependency; this was a validation-environment gap, not an application failure.
- **Resolution:** Ran `bun install --frozen-lockfile` inside the temporary snapshot.
- **Verification:** The latest-branch gesture UI test and avatar-control test both passed. No dependency or source changes were made in the reviewed branch.

### 2026-12-10 — live style smoke check requested an unserved source path

- **Symptom:** A live HTTP check got `HTTP Error 404` when it requested `/src/style.css`.
- **Cause:** Bun compiles the imported HTML and serves its stylesheet at the rewritten hashed URL from the page's `<link>`, not at the source path. The preview root and config endpoints returned HTTP 200.
- **Resolution:** Read the stylesheet URL from the served HTML and checked that compiled CSS instead.
- **Verification:** The live HTML contains all four controls with explicit labels and buttons outside labels; the compiled stylesheet includes the presence-control row rules.

### 2026-12-10 — presence controls brought onto the active branch

- **Source:** Ported the feature from `origin/arena/ad5ec374-gemma-avatar` commit `6ccb621`, a direct descendant of active commit `a705973`.
- **Resolution:** Added mood, facial-expression, gaze, and idle-motion controls to Gesture Studio. Reworked the markup so each select has an explicit label and the action button is a sibling in the control row; added regression assertions for those relationships.
- **Verification:** Gesture UI and avatar-control tests passed from an isolated dependency-complete snapshot. Live HTML/CSS smoke check passed, the preview and relay started on ports `3000` and `8765`, syntax/whitespace checks passed, and the live tunnel E2E suite passed 55/55.

### 2026-12-10 — sandbox `node_modules` lacked `jsdom` (test suite)

- **Symptom:** Five UI test files (`test-dom`, `test-gestures`, `test-capture-ui`, `test-lip-profile-ui`, and the new `test-transcript-panel`) failed with `ERR_MODULE_NOT_FOUND: Cannot find package 'jsdom'` under `node`.
- **Cause:** Confirmed. The launcher only runs `bun install --frozen-lockfile` when `three`/`@met4citizen/talkinghead` are missing; this workspace's tracked `node_modules` predates the declared `jsdom` devDependency, so the install was skipped and `jsdom` was never present.
- **Resolution:** Ran `bun install --frozen-lockfile` manually (installed `jsdom@26.1.0` + 39 packages, lockfile unchanged). Following the repository's existing convention of tracking `node_modules` (1744 files already tracked), the new packages are added to the commit; incidental bun-rewrites of the tracked `typescript` bin shims were restored to their committed state to keep the feature diff focused.
- **Verification:** Full suite then passed **29/29** (27 `.mjs` + 2 `.py`).

### 2026-12-10 — WebSocket uploads died at ~12 MB with close 1009

- **Symptom:** A browser-path upload probe (`ws://127.0.0.1:3000/rt`) of 25 MiB raw file (33.3 MB frame) timed out; the connection closed with code `1009 "Received too big message"`.
- **Cause:** Confirmed by bisection (11.5 MiB raw survives, 12 MiB dies → 16 MiB = `1024*1024*16` exactly) and `bun-types` docs: Bun's WebSocket `maxPayloadLength` defaults to 16 MiB. It was a default, not an external constraint.
- **Resolution:** Set `maxPayloadLength: 128 * 1024 * 1024` on both Bun WebSocket servers (frontend `/rt` bridge in `index.ts`, demo backend in `demo/mock-s2s.js`) to match the HTTP body ceiling; browser-side per-kind caps (`UPLOAD_LIMITS` in `src/app.js`: text 1 MB, image 25 MB, video 64 MB) keep honest clients far below it.
- **Verification:** `demo/tests/test-upload-limits.mjs` sends the formerly-fatal 33.3 MB frame through the full bridge path and requires a `session.updated` round-trip: passed (318 ms round-trip). HTTP path benchmarks before the change: 1/8/25/64 MB raw → 200 (0.01/0.03/0.15/0.43 s).

### 2026-12-10 — HTTP upload benchmark hit a broken pipe at 128 MB

- **Symptom:** A 128 MB raw (170.7 MB JSON) `POST /api/analyze-file` benchmark ended with `URLError [Errno 32] Broken pipe` while smaller sizes returned 200.
- **Cause:** Confirmed: Bun's `maxRequestBodySize` default is 128 MiB. The server responds `HTTP/1.1 413` at header time; the Python client died writing the body before reading it. A handler-level `Content-Length` pre-check added in this session was proven dead code (Bun rejects before the handler runs) and was removed.
- **Resolution:** Made the ceiling explicit with `maxRequestBodySize: 128 * 1024 * 1024` on `Bun.serve` plus a comment pointing at the browser caps; kept Bun's built-in 413 as the single source of truth.
- **Verification:** Raw-socket test with an oversized declared `Content-Length` receives a clean `HTTP/1.1 413` (not a reset); in-limit analyze-file still returns 200 (`test-upload-limits.mjs`, 4/4).

### 2026-12-10 — new transcript tests: locale time format + test-side assertion bugs

- **Symptom:** `test-transcript-history` failed one check (`[04:49 AM]` vs `/\d{2}:\d{2}/`); `test-transcript-panel` failed "reopen works after close".
- **Cause:** (1) `toLocaleTimeString` defaulted to a 12-hour locale in this environment; (2) panel test asserted the empty state on reopen although a `copy me` entry had legitimately been recorded — a test bug, not an app bug.
- **Resolution:** Pinned `hour12: false` at both formatting call sites in `src/transcript-history.js`; corrected the reopen assertion to require the recorded entry to survive close/reopen.
- **Verification:** `test-transcript-history` 34/34, `test-transcript-panel` 26/26.

### 2026-12-10 — `test-router-live` needs an isolated second instance

- **Symptom:** Running the suite without extra setup fails with `ECONNREFUSED 127.0.0.1:3001`.
- **Cause:** By design: the test targets an isolated router with `BACKEND_ROUTER_KEY=router-test-only` on port `3001` (documented in the test header), not the shared preview.
- **Resolution:** Started `NODE_ENV=production PORT=3001 BACKEND_ROUTER_KEY=router-test-only SESSION_PROXY_URL= UPSTREAM_WS= bun index.ts` alongside the shared preview for the run.
- **Verification:** Test passed with the instance up; suite recorded 29/29.

## Verified baseline — 2026-12-10 (conversation-history + upload-limits session)

- Full test suite: **29 passed, 0 failed** — 27 `.mjs` (node) + 2 `.py` (python3), including live `test-e2e-tunnel` 55/55, `test-e2e-protocol` 12/12, `test-gate` 35/35, `test-dom` 10/10, and the new `test-transcript-history` 34, `test-transcript-panel` 26, `test-upload-guard` 9, `test-upload-limits` 4 (live).
- `test-router-live` passes only with the isolated port-3001 instance described above.
- `bun --check index.ts` still reports the same 10 known TypeScript diagnostics (unchanged from the prior baseline; none introduced by this session's edits).
- Server-side WebSocket message cap is now 128 MiB on both the frontend bridge and the demo backend (was Bun's 16 MiB default — measured 1009 failures at 12 MiB raw before the change).
- Browser upload caps: text 1 MB, image 25 MB, video 64 MB (`UPLOAD_LIMITS` in `src/app.js`), enforced before any bytes are read; HTTP body ceiling 128 MiB (explicit `maxRequestBodySize`).
- Conversation history is local-only: session scrollback always on, localStorage persistence strictly opt-in via the panel checkbox, bounded at 200 entries / 1500 chars per entry / 120k chars total; `Clear` erases memory and storage.
