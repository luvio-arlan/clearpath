#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

FAST=0
SKIP_XWIN=0
EXPLICIT_XWIN=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --no-xwin) SKIP_XWIN=1 ;;
    --xwin) EXPLICIT_XWIN=1 ;;
  esac
done

if [ "$(uname -s)" = "Darwin" ]; then
  for p in /opt/homebrew/opt/llvm/bin /opt/homebrew/opt/lld/bin /usr/local/opt/llvm/bin /usr/local/opt/lld/bin; do
    [ -d "$p" ] && PATH="$p:$PATH"
  done
  export PATH
fi

echo "==> [fast 1/4] Architecture & static guardrails (lint-arch)"
node scripts/lint-arch.mjs

echo "==> [fast 2/4] Frontend TypeScript typecheck"
pnpm --dir app run typecheck

echo "==> [fast 3/4] Frontend unit tests"
pnpm --dir app run test

echo "==> [fast 4/4] Release manifest & engine script tests"
node --test scripts/release-manifest.test.mjs scripts/lint-engine.test.mjs scripts/prepare-engine.test.mjs

if [ "$FAST" -eq 0 ]; then
  echo "==> [full 5/8] Frontend production build"
  pnpm --dir app run build

  echo "==> [full 6/8] Frontend bundle budget"
  node scripts/check-budget.mjs

  cd app/src-tauri
  echo "==> [full 7/8] Rust clippy (zero warnings)"
  cargo clippy --workspace --all-targets -- -D warnings

  echo "==> [full 8/8] Rust unit & integration tests"
  cargo test --workspace

  if [ "$SKIP_XWIN" -eq 0 ] && [ "${CLEARPATH_XWIN:-}" != "0" ] && {
    [ "$EXPLICIT_XWIN" -eq 1 ] ||
    [ "${CLEARPATH_XWIN:-${NISP_XWIN:-}}" = "1" ] ||
    { [ "$(uname -s)" = "Darwin" ] && [ -z "${CI:-}" ] && command -v cargo-xwin >/dev/null 2>&1; };
  }; then
    echo "==> [full xwin] Windows cross-clippy (x86_64-pc-windows-msvc)"
    cargo xwin clippy --workspace --target x86_64-pc-windows-msvc --all-targets -- -D warnings
  fi
  echo "ALL CHECKS PASSED"
else
  echo "FAST CHECKS PASSED (run without --fast before committing)"
fi
