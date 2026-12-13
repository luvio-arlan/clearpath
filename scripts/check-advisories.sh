#!/usr/bin/env bash
set -euo pipefail

pnpm --dir app audit

# CI runs this once on the Apple Silicon runner.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
archive=cargo-audit-aarch64-apple-darwin-v0.23.0
digest=84101204e5b8013c9a8d7251766aebdef3e7fa1a3ef040cde44d65b48b8c4056
curl --fail --silent --show-error --location --retry 3 "https://github.com/RustSec/rustsec/releases/download/cargo-audit/v0.23.0/$archive.tgz" -o "$tmp/audit.tgz"
echo "$digest  $tmp/audit.tgz" | shasum -a 256 -c -
tar -xzf "$tmp/audit.tgz" -C "$tmp"
"$tmp/$archive/cargo-audit" audit --deny warnings --file app/src-tauri/Cargo.lock
