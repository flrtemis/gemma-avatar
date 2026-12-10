#!/usr/bin/env bash
# Resolve a pinned Bun executable, bootstrapping it from npm when the sandbox lacks Bun.
set -euo pipefail

VERSION="${ARENA_BUN_VERSION:-1.4.5}"
FORCE_BOOTSTRAP="${ARENA_FORCE_BUN_BOOTSTRAP:-0}"

if [[ "$FORCE_BOOTSTRAP" != "1" ]] && command -v bun >/dev/null 2>&1; then
  command -v bun
  exit 0
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Bun is unavailable and npm is not installed; cannot bootstrap the avatar preview runtime." >&2
  exit 127
fi

CACHE_ROOT="${ARENA_BUN_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/gemma-avatar-bun}"
INSTALL_DIR="$CACHE_ROOT/$VERSION"
BUN_BIN="$INSTALL_DIR/node_modules/.bin/bun"

if [[ ! -x "$BUN_BIN" ]]; then
  mkdir -p "$INSTALL_DIR"
  echo "Bootstrapping Bun $VERSION from the npm registry into $INSTALL_DIR..." >&2
  npm install \
    --prefix "$INSTALL_DIR" \
    --no-save \
    --no-package-lock \
    --no-audit \
    --no-fund \
    "bun@$VERSION" >&2
fi

if [[ ! -x "$BUN_BIN" ]]; then
  echo "Bun bootstrap finished without an executable at $BUN_BIN." >&2
  exit 1
fi

ACTUAL_VERSION="$("$BUN_BIN" --version)"
if [[ "$ACTUAL_VERSION" != "$VERSION" ]]; then
  echo "Bun bootstrap version mismatch: expected $VERSION, got $ACTUAL_VERSION." >&2
  exit 1
fi

printf '%s\n' "$BUN_BIN"
