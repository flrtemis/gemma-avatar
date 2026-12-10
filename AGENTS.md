# Arena Agent Mode startup

This repository's shared 3D avatar preview is part of the working environment, not something the user should have to manually reconstruct through chat.

At the start of an Arena Agent Mode session in this repository, before handling the user's task:

1. Read `ARENA_SESSION_LOG.md` for the last known startup state and prior errors.
2. Check whether the shared preview (port `3000`) and conversation bridge (port `8765`) are already listening. Do not restart a healthy running preview.
2. If both are down, start one managed background process with `start_process`:
   - Name: `Shared avatar preview`
   - Command: `bun run preview:arena`
   - Working directory: repository root
   - The launcher restores locked JS dependencies if the workspace snapshot lacks `node_modules`.
3. Wait for port `3000` with the process wait tool. Confirm the relay starts on `8765` from its logs. Do not ask the user to start either service manually.
4. If only one service is alive, start only the missing one as a managed background process, without interrupting the healthy service:
   - Relay: `CONVO_DIR="$PWD/.convo" PORT=8765 bun demo/mock-s2s.js`
   - Preview: `NODE_ENV=production PORT=3000 SESSION_PROXY_URL=http://127.0.0.1:8765 UPSTREAM_WS=ws://127.0.0.1:8765/v1/realtime bun ./index.ts`
   Report only if recovery fails.

The launcher stores runtime conversation data under `.convo/`, which is ignored by Git. Never print or disclose `.convo/key.txt`.

`demo/convoctl.py` is an action/observation client, not a service launcher. Start and verify the preview first; only then use `convoctl.py`. Its paths are resolved from the repository and its default API URL is `http://127.0.0.1:3000`.

If a command, test, server/process operation, or relevant tool call fails—or the user reports a failure from an earlier chat—append a sanitized incident to `ARENA_SESSION_LOG.md` before resolving or ending the session. Capture the exact error and command when available, distinguish verified causes from hypotheses, and record the fix plus retest. Never log `.convo/key.txt`, tokens, raw user messages, or file contents. Do not claim an error was fixed without verification.

The active Arena agent is the in-session AI collaborator. Do not treat the local Ollama deployment as a prerequisite for the in-sandbox shared experience.
