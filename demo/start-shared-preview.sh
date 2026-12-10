#!/usr/bin/env bash
# Start the in-sandbox shared avatar preview and its conversation bridge.
# Use this with Arena's managed background-process launcher (start_process).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RELAY_PORT="${RELAY_PORT:-8765}"
PREVIEW_PORT="${PREVIEW_PORT:-3000}"
CONVO_DIR="${CONVO_DIR:-$ROOT/.convo}"
EXPECTED_STOP=0
RELAY_PID=""
cleanup() {
  status=$?
  trap - EXIT
  if [[ -n "$RELAY_PID" ]]; then
    kill "$RELAY_PID" 2>/dev/null || true
    wait "$RELAY_PID" 2>/dev/null || true
  fi
  if [[ "$status" -ne 0 && "$EXPECTED_STOP" -eq 0 ]]; then
    timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    {
      printf '\n### %s — shared preview launcher exited unexpectedly\n\n' "$timestamp"
      printf -- '- Exit status: `%s`; inspect the managed process output for the sanitized stderr/stack trace.\n' "$status"
      printf -- '- Command: `bun run preview:arena`; working directory: `%s`.\n' "$ROOT"
      printf -- '- Ports: preview `%s`, relay `%s`. No key or conversation payload was copied into this record.\n' "$PREVIEW_PORT" "$RELAY_PORT"
    } >> "$ROOT/ARENA_SESSION_LOG.md"
  fi
}
handle_signal() {
  EXPECTED_STOP=1
  exit 0
}
trap cleanup EXIT
trap handle_signal INT TERM

mkdir -p "$CONVO_DIR"
if [[ ! -f "$ROOT/node_modules/@met4citizen/talkinghead/package.json" || ! -f "$ROOT/node_modules/three/package.json" ]]; then
  echo "Installing locked JavaScript dependencies for the shared preview..."
  bun install --frozen-lockfile
fi

CONVO_DIR="$CONVO_DIR" PORT="$RELAY_PORT" bun demo/mock-s2s.js &
RELAY_PID=$!

CONVO_DIR="$CONVO_DIR" \
NODE_ENV=production \
PORT="$PREVIEW_PORT" \
SESSION_PROXY_URL="${SESSION_PROXY_URL:-http://127.0.0.1:$RELAY_PORT}" \
UPSTREAM_WS="${UPSTREAM_WS:-ws://127.0.0.1:$RELAY_PORT/v1/realtime}" \
bun ./index.ts
