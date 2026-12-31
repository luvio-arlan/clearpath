#!/bin/sh
# Linux / iproute2. Host-wide counters, no endpoints, traffic generation or nstat history changes.
set -eu
export LC_ALL=C

usage() {
  echo "Usage: sh vps-transport-window.sh [5..300]" >&2
  exit 2
}
[ "$#" -le 1 ] || usage
seconds=${1-20}
case "$seconds" in
  ''|0*|*[!0-9]*|????*) usage ;;
esac
[ "$seconds" -ge 5 ] && [ "$seconds" -le 300 ] || usage

keys="TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts TcpExtTCPSynRetrans TcpExtTCPAbortOnTimeout \
TcpExtTCPOrigDataSent TcpExtTCPFastRetrans TcpExtTCPLossProbes TcpExtTCPSpuriousRTOs \
TcpExtListenDrops TcpExtListenOverflows TcpExtTCPMemoryPressures TcpExtTCPBacklogDrop \
TcpExtTCPRcvQDrop TcpExtTCPMTUPFail UdpInDatagrams UdpOutDatagrams UdpRcvbufErrors UdpSndbufErrors"
snapshot() {
  # The key list is fixed and space-separated; -s keeps other nstat users' sampling interval intact.
  # shellcheck disable=SC2086
  nstat -asz $keys
}
before=$(snapshot)
sleep "$seconds"
after=$(snapshot)
printf '%s\n---\n%s\n' "$before" "$after" | awk -v keys="$keys" -v seconds="$seconds" '
  BEGIN { n = split(keys, key, /[[:space:]]+/) }
  /^---$/ { phase++; next }
  $2 ~ /^[0-9]+$/ { count[phase+0,$1]++; value[phase+0,$1] = $2 }
  END {
    for (i=1; i<=n; i++) {
      k=key[i]; d[i]=value[1,k]-value[0,k]
      if (phase!=1 || count[0,k]!=1 || count[1,k]!=1 || d[i]<0) {
        print "Incomplete or reset counter: " k > "/dev/stderr"; exit 1
      }
    }
    printf "window=%ss", seconds
    for (i=1; i<=n; i++) printf " %s=%.0f", key[i], d[i]
    print ""
  }
'
