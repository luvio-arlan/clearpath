#!/usr/bin/env bash
# 默认只读射频摘要。仅 --measure 会发起网关探测和吞吐测试。
set -eu
base=$(cd "$(dirname "$0")" && pwd)
case "${1:---quick}" in
  --quick|--measure)
    if [[ $# -le 1 ]]; then exec node "$base/mac-wifi-diag.mjs" "${1:---quick}"; fi ;;
  --dns-timeline)
    if [[ $# -le 2 ]]; then exec node "$base/mac-dns-timeline.mjs" "${2:-1}"; fi ;;
esac
echo 'Usage: bash scripts/mac-wifi-diag.sh [--quick | --measure | --dns-timeline [hours]]' >&2
exit 2
