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

### 2026-12-10T03:40:00+00:00 — `convoctl` failure (invalid action JSON)

- **Symptom:** action must be valid JSON (Expecting value)
- **Privacy:** Request payload and relay key intentionally omitted.
- **Resolution:** The CLI accepts `observe` or a JSON action, not a `--help` flag; switched to the documented `observe` command after checking usage examples.
- **Verification:** `python3 demo/convoctl.py observe` succeeded against the running preview and showed revision 0 with no events.

### 2026-12-10 — session-log edit context mismatch

- **Symptom:** An `edit_file` attempt returned `Context not found` while trying to append the resolution for the invalid-action-JSON CLI entry.
- **Cause:** The exact context requested was not present in the file as expected; no file content changed.
- **Resolution:** Appended the resolution and verification directly at the end of the log, preserving the existing incident.

### 2026-12-10 — UI verification environment gaps

- **Symptom:** `node demo/tests/test-gestures.mjs` failed with `ERR_MODULE_NOT_FOUND` for `jsdom`; `curl -fsS http://127.0.0.1:3000/ -o /tmp/gemma-tests/prod.html` failed with curl exit 23 (`Failure writing output to destination`).
- **Cause:** Confirmed: the workspace's `node_modules` lacks the declared `jsdom` test dependency, and the test output directory `/tmp/gemma-tests` did not exist. No app failure indicated.
- **Resolution:** Restore locked JS dependencies and create the temporary test-output directory.
- **Verification:** `bun install --frozen-lockfile` restored locked dependencies; Gesture Studio interaction tests, avatar-control tests, live-served DOM tests (10/10), and HTML validation (20/20) all passed.

### 2026-12-10 — preview served pre-edit HTML after UI change

- **Symptom:** After adding presence controls, the healthy preview on port 3000 still served the earlier Gesture Studio markup; a live HTML check did not find `data-presence-apply-mood`.
- **Cause:** Bun's imported HTML is bundled when the server starts, so the running process retained its startup snapshot. This was stale preview output, not a build or route failure.
- **Resolution:** Intentionally restarted the managed shared-preview process so it rebuilt the imported HTML; both preview and bridge came back on ports 3000 and 8765.
- **Verification:** The live HTML now contains the new controls; `convoctl observe` remains successful and reports no active sessions.
