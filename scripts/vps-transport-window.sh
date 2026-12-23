#!/bin/sh
# Linux / iproute2. One host-wide sample, no endpoints or generated network traffic.
set -eu
export LC_ALL=C
snapshot() {
  nstat -az TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts UdpRcvbufErrors UdpSndbufErrors TcpExtTCPMTUPFail
}
before=$(snapshot)
sleep 20
after=$(snapshot)
printf '%s\n---\n%s\n' "$before" "$after" | awk '
  BEGIN { n = split("TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts UdpRcvbufErrors UdpSndbufErrors TcpExtTCPMTUPFail", keys) }
  /^---$/ { phase++; next }
  $2 ~ /^[0-9]+$/ { count[phase+0,$1]++; value[phase+0,$1] = $2 }
  END {
    for (i=1; i<=n; i++) {
      k=keys[i]; d[i]=value[1,k]-value[0,k]
      if (phase!=1 || count[0,k]!=1 || count[1,k]!=1 || d[i]<0) {
        print "Incomplete or reset counters" > "/dev/stderr"; exit 1
      }
    }
    printf "window=20s"
    for (i=1; i<=n; i++) printf " %s=%.0f", keys[i], d[i]
    print ""
  }
'
