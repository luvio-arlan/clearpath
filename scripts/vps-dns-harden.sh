#!/bin/sh
# Rewrite /etc/resolv.conf with only the public resolvers that answer 3/3 probes (max 3, never `rotate`).
# A single unreachable upstream plus `rotate` stalls ~1/3 of lookups by the resolver timeout.
# Idempotent; run as root:   ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh
# Leaves resolv.conf untouched when no candidate passes. Backs up the previous file once.
set -eu

CANDIDATES="${CANDIDATES:-1.1.1.1 8.8.8.8 1.0.0.1 8.8.4.4 9.9.9.9}"

if ! command -v dig >/dev/null 2>&1; then
  apt-get -o DPkg::Lock::Timeout=180 install -y -qq dnsutils >/dev/null
fi

GOOD=""
COUNT=0
for ns in $CANDIDATES; do
  [ "$COUNT" -ge 3 ] && break
  ok=0
  for _ in 1 2 3; do
    dig +time=1 +tries=1 +short @"$ns" example.com A >/dev/null 2>&1 && ok=$((ok + 1))
  done
  if [ "$ok" -eq 3 ]; then
    GOOD="$GOOD $ns"
    COUNT=$((COUNT + 1))
  else
    echo "skip $ns ($ok/3)" >&2
  fi
done

if [ "$COUNT" -eq 0 ]; then
  echo "no resolver passed; /etc/resolv.conf left unchanged" >&2
  exit 1
fi

[ -e /etc/resolv.conf.clearpath.bak ] || cp -P /etc/resolv.conf /etc/resolv.conf.clearpath.bak 2>/dev/null || true
TMP=$(mktemp /etc/resolv.conf.XXXXXX)
{
  for ns in $GOOD; do echo "nameserver $ns"; done
  echo "options timeout:1 attempts:2"
} >"$TMP"
chmod 0644 "$TMP"
# rename(2) over a symlink replaces the link itself (e.g. the systemd-resolved stub) atomically.
mv -f "$TMP" /etc/resolv.conf
cat /etc/resolv.conf
