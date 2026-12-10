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

### 2026-12-10 — UI tests failed with `ERR_MODULE_NOT_FOUND: jsdom`

- **Symptom:** `node demo/tests/test-capture-ui.mjs`, `test-dom.mjs`, `test-gestures.mjs`, and `test-lip-profile-ui.mjs` exited 1 with `ERR_MODULE_NOT_FOUND` (ESM loader, package `jsdom`).
- **Cause:** The workspace snapshot's `node_modules` did not contain the declared devDependency `jsdom` (same environment gap already documented above; not caused by source changes).
- **Resolution:** `bun install --frozen-lockfile` with the pinned Bun at `/home/user/.cache/gemma-avatar-bun/1.4.5/node_modules/.bin/bun` restored `jsdom@26.1.0` plus 39 packages.
- **Verification:** All four tests passed afterwards; the full suite reached 23/24 `.mjs` (remaining failure was `test-router-live`, see next entry).

### 2026-12-10 — `test-dom.mjs` failed: missing `/tmp/gemma-tests/prod.html`

- **Symptom:** `test-dom.mjs` threw ENOENT reading `/tmp/gemma-tests/prod.html`.
- **Cause:** The file is a live-served-HTML capture kept in `/tmp`, which does not survive sandbox snapshots; the test harness expects it to be regenerated.
- **Resolution:** Re-captured with `curl -s http://127.0.0.1:3000/ -o /tmp/gemma-tests/prod.html` after the preview was up.
- **Verification:** `test-dom.mjs` passed 10/10.

### 2026-12-10 — live preview served a stale `index.html` after an edit

- **Symptom:** After adding the pointer-attention Settings control, `grep` found the control in source `index.html` (1 hit) but the served page returned 0 hits, while older markup (`subtitles-toggle`) was present.
- **Cause (confirmed):** The Bun dev server had compiled the imported HTML at process start and did not recompile it after the on-disk `index.html` changed during the same process lifetime.
- **Resolution:** Restarted the managed `Shared avatar preview` process (this session's own process; ports `3000`/`8765` re-bound). Note: a browser tab that was polling the old process will show a stale tunnel until the page is refreshed — the known stale-tunnel pattern above.
- **Verification:** The re-captured page contains the new control, the served JS bundle (`/chunk-*.js`) contains `PointerAttention`/`reachAt`/`pointer-attention-toggle`, and `/` plus `POST /api/session` returned 200. `test-dom.mjs` 10/10 and the live tunnel suite 55/55 passed after the restart.

### 2026-12-10 — `test-router-live.mjs` failed with `ECONNREFUSED 127.0.0.1:3001`

- **Symptom:** The test exited 1 at its first `fetch`, connection refused on port `3001`.
- **Cause (from the test's own header):** it requires an isolated router instance (`BACKEND_ROUTER_KEY=router-test-only`, `PORT=3001`, no legacy upstream) plus the mock backend on `8765`; no such instance was running. Environment-dependent, not a regression from source changes.
- **Resolution:** Started a temporary `bun ./index.ts` with those env vars, ran the test, then stopped the temporary instance (port `3001` confirmed closed afterwards; the shared preview on `3000` was untouched).
- **Verification:** `test-router-live.mjs` passed ("Live router registration, authentication, grant and real WS-over-HTTP bridge passed"), bringing the suite to 24/24 `.mjs` + 2/2 `.py`.

### 2026-12-10 — pointer attention brought onto the active branch

- **Source:** New work on this session's branch (base `4132bbc`), not ported from any visible branch. `git fetch` showed only `origin/main` (`c4becc8`); no other Arena branch was pushed at the time, so overlap with unpushed work cannot be ruled out.
- **Resolution:** Added `src/attention.js` (`PointerAttention`: throttle, deadzone, heartbeat, tap-vs-drag) and `AvatarStage` pointer-gaze/reach policy + telemetry (`lookAtPointer`, `reachAt`, `pointerAttentionState`), wired through `src/app.js` with a persisted Settings toggle in `index.html`. See `ATTENTION.md`.
- **Verification:** New `demo/tests/test-pointer-attention.mjs` passed 55/55. Full suite 24/24 `.mjs` + 2/2 `.py` (live tunnel 55/55, gesture UI, avatar controls, body feedback all green). Live smoke: served HTML and JS bundle contain the feature; `/` and `POST /api/session` returned 200. Rendered-motion quality on the actual avatar was **not** verified (no browser in this sandbox).
### 2026-12-10 — remote-branch review wildcard used as a Git ref

- **Symptom:** Branch comparison command reported `fatal: Not a valid object name refs/remotes/origin/arena/*`.
- **Command:** `for ref in refs/remotes/origin/arena/*; do ... git diff HEAD "$ref" ...; done`
- **Cause:** Confirmed shell path globbing does not enumerate Git references; the wildcard remained literal because Git refs are not filesystem entries.
- **Resolution:** Enumerate the fetched refs with `git for-each-ref` and rerun the comparisons. No source files were modified.
- **Verification:** Enumerating with `git for-each-ref` succeeded; fetched branch tips and changed-path summaries were reviewed. No claim/handoff artifact matching the searched names was found in the working tree or fetched branch trees.
- **Clarification:** The filename scan also matched `node_modules/three/src/nodes/materialx/DISCLAIMER.md` because the substring `claim` appears inside `DISCLAIMER`. This is a third-party disclaimer, not a task/handoff note; no dedicated claim/handoff artifact was found.

### 2026-12-10 — bounded S2S connection setup

- **Observation:** Session/queue HTTP requests could remain pending without a deadline; closing did not abort an in-flight request; a WebSocket opening promise had no close-before-open path or timeout; and `connect()` could return before the server's `session.created` readiness event.
- **Resolution:** Added configurable per-request, socket-open, and session-ready deadlines; abort active request/socket setup on close; retry timed-out queue polls; reject and close failed/stalled socket setup; stop microphone tracks granted after cancellation.
- **Verification:** 15 deterministic connection-lifecycle scenarios pass. A live S2S client smoke test completed the session grant, HTTP tunnel, `session.created`, and `session.update` flow. Protocol E2E passed 12/12; tunnel E2E passed 55/55; JavaScript syntax and `git diff --check` passed.
### 2026-12-10 — strict TypeScript check for server entrypoint

- **Symptom:** `bun --check index.ts` reported ten TypeScript errors in Bun route params, screenshot JSON, WebSocket upgrade data, and WebSocket callback state.
- **Cause:** Bun route parameter and upgrade data declarations were narrower than the runtime APIs, and `Request.json()` returned an untyped object under strict checking.
- **Resolution:** Narrowly typed the route-parameter and screenshot payload boundaries, and typed the WebSocket state at its callback boundary without relaxing project-wide strictness.
- **Validation:** `./node_modules/.bin/tsc --noEmit --pretty false` passed after the changes. The tunnel end-to-end suite passed 55/55. `bun --check` with no diagnostics proceeds to execute this server entrypoint; a first attempt collided with the already-running preview on port 3000 (EADDRINUSE), and an alternate-port attempt confirmed clean diagnostics by starting the server but timed out because it is long-running. The preview was not restarted.
- **Environment cleanup:** Frozen install temporarily materialized jsdom dependencies and modified local TypeScript executable shims; those generated/unrelated changes were cleaned/restored. A subsequent direct `tsc` invocation after cleanup could not run because the restored shim is not executable; successful strict check evidence above predates cleanup.
### 2026-12-10 — shared preview was down at session start

- **Symptom:** ports 3000 and 8765 were not listening.
- **Cause:** Not established; the preview was not running in this sandbox when the session began.
- **Resolution:** Started the managed `Shared avatar preview` process (`bash demo/start-shared-preview.sh`). Bun 1.4.5 was bootstrapped by `demo/ensure-bun.sh`.
- **Verification:** Both ports listening; relay logged `listening on 0.0.0.0:8765`; `GET /` and `/avatars/brunette.glb` return HTTP 200.

### 2026-12-10 — `node demo/tests/*.mjs`: `ERR_MODULE_NOT_FOUND: jsdom`

- **Symptom:** `test-capture-ui`, `test-dom`, `test-gate`, `test-gestures`, `test-lip-profile-ui` exit 1 with `Cannot find package 'jsdom'`.
- **Cause:** `jsdom` is a declared devDependency, but `node_modules` in this checkout lacked it. This is the same gap recorded earlier in this log.
- **Resolution:** `bun install --frozen-lockfile` (pinned Bun). Note: `node_modules` is partly tracked in Git (about 1,744 files), so this changes tracked files (for example file modes under `node_modules/typescript/bin`) and adds untracked ones. Those changes were not committed.
- **Verification:** Those suites pass.

### 2026-12-10 — `test-dom` needs a pre-fetched HTML file

- **Symptom:** `ENOENT: open '/tmp/gemma-tests/prod.html'`.
- **Cause:** The test reads a live-served HTML copy from `/tmp`, which is not created by any script in the repo.
- **Resolution:** Fetched `GET http://127.0.0.1:3000/` to that path. This is a test-harness gap; the suite should fetch the page itself. Not changed in this session.
- **Verification:** 10/10 DOM tests pass.

### 2026-12-10 — `test-router-live` not run

- **Symptom:** `fetch failed ... ECONNREFUSED 127.0.0.1:3001`.
- **Cause:** The test expects an isolated router on port 3001 with `BACKEND_ROUTER_KEY=router-test-only`, which is not started by any launcher. Environment dependency, not a regression.
- **Resolution:** Not run; this session did not start a second router.

### 2026-12-10 — avatar sparse conversion converted 0 accessors

- **Symptom:** First build of `demo/optimize-avatar.py` reported `accessors_converted: 0`, so the expected 0.8 MB morph saving did not occur.
- **Cause:** Confirmed. Bit-exact zero detection treated IEEE `-0.0` values in morph deltas as non-zero, so every vertex was stored densely.
- **Resolution:** Zero is now tested numerically (`== 0.0`), and float verification compares values numerically. Integer data is still compared byte-for-byte.
- **Verification:** 74 accessors converted; all 348 accessors match the source; three.js `GLTFLoader` comparison shows 0 differences.

### 2026-12-10 — lossy WebP texture build failed the quality gate (fail-closed)

- **Symptom:** The optimizer reported `texture 5 (baseColorTexture): PSNR 39.2 dB below 40.0` and wrote no file.
- **Cause:** Confirmed. Lossy WebP at quality 92 on that 1024 px texture fell below the 40 dB gate.
- **Resolution:** The gate worked as designed. Lossy WebP was then removed from the default path.
- **Verification:** Build passes with PNG textures by default.

### 2026-12-10 — WebP texture build renders differently in the browser (unresolved)

- **Symptom:** Lossless WebP textures reproduce every texel exactly, yet the headless-Chromium render differs from the PNG build (mean 0.84 levels, 2.1% of pixels above 8 levels, edge-following across face, hair and outfit).
- **Cause:** Not established. The texel data is identical, so the cause is in the browser's texture path. Hypotheses are not yet tested.
- **Resolution:** WebP is kept as an opt-in `--webp` flag, off by default. The shipped default is the PNG build, which is near the source-vs-source noise floor (0.040 vs 0.011 mean levels).
- **Next:** Isolate whether it is per texture type (colour versus normal) or related to alpha premultiplication, before enabling WebP.

### 2026-12-10 — headless Chromium needed extracted system libraries

- **Symptom:** `/tmp/chromium: error while loading shared libraries: libnspr4.so`.
- **Cause:** The `@sparticuz/chromium` npm package ships its libraries as `al2023.tar.br`, which it only extracts in Lambda-like environments.
- **Resolution:** Brotli-decompressed the archive to `/tmp/al2023-extract` and set `LD_LIBRARY_PATH`. Development-only; nothing added to the repo.
- **Verification:** Headless launch with WebGL2 (SwiftShader) and a rendered preview screenshot without console errors or failed requests.

### 2026-12-10 — textures_compared reported 0 in optimizer report

- **Symptom:** Report said `textures_compared: 0` although 17 textures were verified.
- **Cause:** Confirmed. The count was taken after the texture `source` fields had been rewritten.
- **Resolution:** Count is taken from the source before any mutation.
- **Verification:** Report now shows 17.
### 2026-12-10 — session-start test matched the wrong comment syntax

- **Symptom:** `node demo/tests/test-session-start.mjs` failed with an `AssertionError`; the app-wiring regex did not match `function startSession()`.
- **Cause:** Confirmed test assertion expected a block comment after the function opening, while the implementation uses line comments. The parallel JavaScript syntax and `git diff --check` validations passed.
- **Resolution:** Update the assertion to target the actual wrapper structure without depending on comment style.
- **Retest:** `node demo/tests/test-session-start.mjs` passed; synchronous activation, permission-pending dedupe, typed-send coalescing, and retry after fulfillment/rejection/throw are covered.

### 2026-12-10 — preview smoke assertion assumed a source module URL

- **Symptom:** A Python smoke check against `http://127.0.0.1:3000/` raised `AssertionError` after the root returned HTTP 200; the check expected the literal `./src/app.js` in the HTML.
- **Command:** `python3 - <<'PY'` preview smoke check (GET `/`, assert the script path, then fetch app module and POST `/api/session`). No session grant contents or secrets were logged.
- **Cause:** Confirmed: Bun rewrites the imported HTML script to a hashed `/chunk-*.js` URL, so the source path is not present literally in the response.
- **Resolution:** Extract the script URL from the served HTML instead of assuming a source path.
- **Retest:** `/` and the rewritten bundle both returned HTTP 200; `POST /api/session` returned HTTP 200 JSON. No grant contents were printed.

### 2026-12-10 — live preview bundle check did not find the in-session guard

- **Symptom:** A Python smoke check followed the served `/chunk-b3rxzh3m.js` URL and raised `AssertionError: served app bundle includes the startup guard`; root and bundle HTTP statuses had returned 200.
- **Command:** `python3 - <<'PY'` fetched `/`, extracted the script URL, fetched that bundle, and asserted it contained `createSingleFlight` before posting `/api/session`.
- **Cause:** Confirmed: the managed preview is a production process started before these source edits and serves its startup-cached compiled JavaScript; its healthy bundle does not contain the new guard.
- **Resolution:** Per startup guidance, left the healthy shared preview running. Verified the edited source with a fresh standalone Bun browser build rather than restarting the shared process.
- **Retest:** Fresh `bun build ./src/app.js --target browser --outdir /tmp/gemma-avatar-app-build` passed; its output contains the guard and requesting-microphone UI. The live preview root, cached bundle, and `/api/session` each returned HTTP 200. The live preview's already-loaded UI is intentionally not claimed to include this edit.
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

### 2026-12-10 — CORRECTION: other Arena branches WERE pushed; the fetch refspec hid them

- **Symptom:** This session's earlier entry ("pointer attention brought onto the active branch") claims `git fetch` showed only `origin/main` and that "no other Arena branch was pushed at the time". A later `git ls-remote --heads origin` listed 11 `arena/*` branches.
- **Cause (confirmed):** The clone's fetch refspec is restricted to `main` plus this session's own branch (`remote.origin.fetch` = `+refs/heads/main:...` and `+refs/heads/arena/264276cc-gemma-avatar*:...`). Plain `git fetch` therefore never retrieves other branches, and `git branch -r`/`git log --all` cannot show them. The original statement was wrong about the remote's state; it was true only about what the refspec exposed.
- **Resolution:** Enumerate with `git ls-remote --heads origin`, then fetch read-only tracking refs via `git fetch origin 'refs/heads/arena/*:refs/remotes/origin/arena/*'` (no branch switching). Future overlap assessments must not infer "no other branches" from a restricted refspec.
- **Verification:** All 11 arena branches fetched as `refs/remotes/origin/arena/*`; their tips, unique commits, and diffs were reviewed (see the temporary-integration entry below).

### 2026-12-10 — temporary integration session: all pushed branch ideas merged into this branch

- **Delegation:** The repo owner asked this session to act as the temporary integration session (the designated integration session was unavailable ~24 h). Scope agreed: read every pushed branch without switching, port complete and compatible ideas into `arena/264276cc-gemma-avatar` only, attribute provenance, never push to or modify another branch.
- **Reviewed (11 remote arena branches):**
  - `arena/1495817e` +1 — strict typing in `index.ts` → **ported** (cherry-pick `3b8d6df`).
  - `arena/d8841874` +1 — CSPRNG tunnel IDs (`crypto.getRandomValues`) → **ported** (`cef5190`).
  - `arena/ddb93a28` +1 — bounded S2S connection setup (request/WS-open/session-ready deadlines, abort-on-close) → **ported** (`b3263e2`).
  - `arena/62ad5593` +1 — lossless −22% avatar GLB (4.72→3.67 MB) + `demo/optimize-avatar.py` + `AVATAR_ASSETS.md` + asset test → **ported** (`5a0c7f3`).
  - `arena/bf551fae` +1 — single-flight session start (duplicate-tap/mic double-open guard) → **ported** (`4a313af`).
  - `arena/4aaa8ffa` +1 — conversation history panel (local, bounded, opt-in persistence) + evidence-based upload limits (browser caps, 128 MiB server ceilings) + 4 tests → **ported** (`19a2191`).
  - `arena/0d21b051` +1 (rooted at `main`, Oct 26) — optional XTTS-v2 (Coqui) TTS engine: handler/engine/validator, launcher + shell wiring, docs, 22 offline tests → **ported** (`e1a16fc`).
  - `arena/ad5ec374` (6ccb621) — pre-rework presence-control markup/CSS: **superseded** by this lineage's deliberate rework (explicit labels, sibling action buttons, regression assertions); taking it would regress the panel. Nothing ported.
  - `arena/f832f055` (c9cc443) — strict subset of `ad5ec374`; nothing additional.
  - `arena/efce1c23` (4132bbc) — this branch's own base; nothing additional.
- **Conflict handling:** `ARENA_SESSION_LOG.md` union-merged on every pick (all sessions' entries retained); `src/app.js` import/mount anchors and `index.ts` websocket block auto-merged and re-verified by inspection (single-flight, transcript history, pointer attention, typing fix, payload caps all coexist); `README.md` merged both features; `SHA256SUMS.txt` regenerated for the integrated tree (10 lines rehashed) — `sha256sum -c` now passes 36/36.
- **Verification after integration:** 31/31 `.mjs` suites pass in the loop plus `test-router-live` against its isolated port-3001 instance (32/32 total); `test-html.py` 20/20 and `test-backend.py` 14/14 pass; XTTS `python3 -m unittest discover -s tests` → 22 tests OK (13 skipped: `speech-to-speech` package not installed in this sandbox — documented auto-skip). Live preview restarted on `3000`/`8765` (Bun caches imported HTML across edits — restart required); `/` and `POST /api/session` returned 200.
- **Not integrated / not visible:** any other session's unpushed work (invisible by definition); no branch's in-flight uncommitted state could be assessed. If a branch pushes further commits after this merge, the designated integration session should re-run the comparison.
