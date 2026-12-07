#!/usr/bin/env bash

set -euo pipefail
umask 077

INBOX_DIR="${HOME}/.local/share/clearpath/inbox"
LEGACY_INBOX="${HOME}/.local/share/native-isp-vps/inbox"
if [[ ! -d "${INBOX_DIR}" && -d "${LEGACY_INBOX}" ]]; then
  INBOX_DIR="${LEGACY_INBOX}"
fi
mkdir -p "${INBOX_DIR}"
chmod 700 "${INBOX_DIR}"

STAMP="node-$(date +%s)-$$"
TMP_FILE=$(mktemp "${INBOX_DIR%/*}/.handoff.XXXXXXXX")
OUT_FILE="${INBOX_DIR}/${STAMP}.json"
trap 'rm -f "${TMP_FILE}"' EXIT

head -c 65537 > "${TMP_FILE}"
if (( $(wc -c < "${TMP_FILE}") > 65536 )); then
  echo 'Handoff payload exceeds 64 KiB; nothing was staged.' >&2
  exit 1
fi
if command -v python3 >/dev/null 2>&1 && ! python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "${TMP_FILE}" 2>/dev/null; then
  echo "Handoff payload is not valid JSON; nothing was staged." >&2
  exit 1
fi
chmod 600 "${TMP_FILE}"
mv -f "${TMP_FILE}" "${OUT_FILE}"

echo "Handoff payload staged at ${OUT_FILE} (mode 600). Clearpath will import secrets into local 0600 storage and shred the file automatically."
