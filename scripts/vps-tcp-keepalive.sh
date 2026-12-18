#!/bin/sh
# Linux / iproute2. 只在主机内解析连接详情，输出不含端点的计数。
set -eu
export LC_ALL=C

usage() {
  echo "Usage: sh vps-tcp-keepalive.sh <TCP_PORT>" >&2
  exit 2
}
[ "$#" -eq 1 ] || usage
case "$1" in
  ''|0*|*[!0-9]*|??????*) usage ;;
esac
[ "$1" -le 65535 ] || usage

# POSIX sh 没有通用的 pipefail，显式区分查询失败和成功返回零条记录。
{
  if ss -HntoiO state established "sport = :$1" 2>/dev/null; then
    echo END_OF_SNAPSHOT
  fi
} | awk '
  /^END_OF_SNAPSHOT$/ { complete = 1; next }
  NF == 0 { next }
  {
    if ($1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/) { unknown++; next }
    sent = received = -1
    timer = "none"
    for (i = 5; i <= NF; i++) {
      if ($i ~ /^lastsnd:[0-9]+$/) sent = substr($i, 9) + 0
      if ($i ~ /^lastrcv:[0-9]+$/) received = substr($i, 9) + 0
      if ($i ~ /^timer:/) timer = ($i ~ /^timer:\(keepalive,/) ? "keepalive" : "other"
    }
    if (sent < 0 || received < 0) { unknown++; next }
    if ($1 || $2 || sent < 60000 || received < 60000 || timer == "other") { excluded++; next }
    if (timer == "keepalive") keep++
    else missing++
  }
  END {
    if (!complete) {
      print "Cannot query TCP sockets with ss" > "/dev/stderr"
      exit 1
    }
    printf "idle_60s=%d keepalive=%d no_timer=%d excluded=%d unknown=%d\n", keep + missing, keep, missing, excluded, unknown
  }
'
