#!/bin/sh
set -eu

[ ! -L /etc/resolv.conf ] || { echo 'Managed resolv.conf symlink: configure its resolver manager instead.' >&2; exit 1; }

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
    if answer=$(dig +time=1 +tries=1 +short @"$ns" example.com A 2>/dev/null) &&
       printf '%s\n' "$answer" | awk -F. 'NF==4 {for(i=1;i<=4;i++) if ($i !~ /^[0-9]+$/ || length($i)>3 || $i+0>255) next; found=1} END {exit !found}'; then
      ok=$((ok + 1))
    fi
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

if [ -L /etc/resolv.conf.clearpath.bak ] || { [ -e /etc/resolv.conf.clearpath.bak ] && [ ! -f /etc/resolv.conf.clearpath.bak ]; }; then
  echo 'Resolver backup path is not a regular file' >&2
  exit 1
fi
backup=""
TMP=""
trap 'rm -f "$backup" "$TMP"' EXIT
if [ ! -f /etc/resolv.conf.clearpath.bak ]; then
  backup=$(mktemp /etc/resolv.conf.backup.XXXXXX)
  cp -p /etc/resolv.conf "$backup" && mv "$backup" /etc/resolv.conf.clearpath.bak || { echo 'Resolver backup failed' >&2; exit 1; }
  backup=""
fi
TMP=$(mktemp /etc/resolv.conf.XXXXXX)
{
  for ns in $GOOD; do echo "nameserver $ns"; done
  echo "options timeout:1 attempts:2"
} >"$TMP"
chmod 0644 "$TMP"
mv -f "$TMP" /etc/resolv.conf
TMP=""
cat /etc/resolv.conf
