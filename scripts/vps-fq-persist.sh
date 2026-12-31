#!/bin/sh
# Linux VPS. Preserve existing fair queues, multiqueue roots and operator-owned shapers.
set -eu
export LC_ALL=C

payload() {
  cat <<'EOF'
#!/bin/sh
# Managed by Clearpath vps-fq-persist.sh
set -eu
export LC_ALL=C
refuse() {
  echo "vps-fq-qdisc: $1; no queue selected for replacement" >&2
  exit 1
}
case "${1-}" in
  ""|--check) ;;
  *) exit 2 ;;
esac

# A cloud NIC may acquire its first default route just after network-online.target.
attempt=0
while :; do
  routes=$(ip -o -4 route show default) || refuse "route query failed"
  [ -z "$routes" ] || break
  [ "${1-}" != --check ] && [ "$attempt" -lt 5 ] || refuse "no default route"
  attempt=$((attempt + 1))
  sleep 2
done
dev=$(printf '%s\n' "$routes" | awk '
  $1 != "default" { bad=1 }
  {
    found=0
    for (i=1; i<NF; i++) if ($i=="dev") {
      if (found || (name!="" && name!=$(i+1))) bad=1
      name=$(i+1); found=1
    }
    if (!found) bad=1
  }
  END { if (bad || name=="") exit 1; print name }
') || refuse "ambiguous default route"
case "$dev" in
  ''|*[!a-zA-Z0-9_.-]*|-*|lo|tun*|utun*|tap*|wg*|tailscale*|veth*|docker*|br-*) refuse "unsupported uplink" ;;
esac

queue_kind() {
  table=$(tc qdisc show dev "$dev") || return 1
  printf '%s\n' "$table" | awk '
    $1=="qdisc" && $4=="root" { roots++; kind=$2; handle=$3 }
    $1=="qdisc" && $4=="parent" { leaves++; if ($2!="fq") other++ }
    END {
      if (roots!=1) exit 1
      if (kind=="fq") print "fq"
      else if (kind=="mq" && leaves>0 && !other) print "mq-fq"
      else if (handle=="0:" && !leaves && (kind=="pfifo_fast" || kind=="fq_codel")) print "default"
      else exit 1
    }
  '
}
kind=$(queue_kind) || refuse "unrecognized or managed queue"
if [ "$kind" != default ]; then
  echo "qdisc=$kind action=keep"
  exit 0
fi
[ "$(sysctl -n net.core.default_qdisc)" = fq ] || refuse "system default is not fq"
if [ "${1-}" = --check ]; then
  echo "qdisc=default action=replace"
  exit 0
fi
tc qdisc replace dev "$dev" root fq
[ "$(queue_kind)" = fq ] || { echo "vps-fq-qdisc: verification failed" >&2; exit 1; }
echo "qdisc=fq action=applied"
EOF
}

HELPER=/usr/local/sbin/vps-fq-qdisc
UNIT=/etc/systemd/system/vps-fq-qdisc.service
usage() {
  echo "Usage: sh vps-fq-persist.sh [--check|--guard-only|--apply]" >&2
  exit 2
}
[ "$#" -le 1 ] || usage
case "${1:---check}" in
  --check) payload | sh -s -- --check; exit ;;
  --guard-only|--apply) ;;
  *) usage ;;
esac
[ "$(id -u)" = 0 ] || { echo "Expected root for installation" >&2; exit 2; }
umask 077
for path in "$HELPER" "$UNIT"; do
  if [ -L "$path" ] || { [ -e "$path" ] && [ ! -f "$path" ]; }; then
    echo "Unexpected installer target" >&2
    exit 1
  fi
done
exec 9</usr/local/sbin
flock -n 9 || { echo "Queue installer already running" >&2; exit 1; }

tmp=$(mktemp "$HELPER.XXXXXX")
unit_tmp=""
rollback=0
backup=""
finish() {
  rm -f "$tmp" "$unit_tmp"
  if [ "$rollback" -eq 1 ]; then
    if [ -f "$backup/helper" ]; then cp -p "$backup/helper" "$HELPER"; else rm -f "$HELPER"; fi
    if [ ! -f "$backup/unit" ]; then
      systemctl disable vps-fq-qdisc.service >/dev/null 2>&1 || true
      rm -f "$UNIT"
      systemctl daemon-reload
    fi
  fi
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
payload > "$tmp"
chmod 0755 "$tmp"
plan=$("$tmp" --check)
printf '%s\n' "$plan"

unit_tmp=$(mktemp "$UNIT.XXXXXX")
cat > "$unit_tmp" <<EOF
[Unit]
Description=Ensure FQ qdisc for BBR on the default-route interface
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$HELPER
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$unit_tmp"
if [ -e "$UNIT" ] && ! cmp -s "$UNIT" "$unit_tmp"; then
  echo "Found a custom service unit; review it before installing" >&2
  exit 1
fi
if [ "${1-}" = --guard-only ]; then
  case "$plan" in *action=keep) ;; *) echo "Guard-only mode requires an existing fq queue" >&2; exit 1 ;; esac
  [ -x "$HELPER" ] && [ -f "$UNIT" ] && systemctl is-enabled --quiet vps-fq-qdisc.service || exit 1
fi
if [ -f "$HELPER" ] && ! cmp -s "$HELPER" "$tmp" &&
   ! grep -Fqx 'exec tc qdisc replace dev "$IFACE" root fq' "$HELPER" &&
   ! grep -Fqx '# Managed by Clearpath vps-fq-persist.sh' "$HELPER"; then
  echo "Found a custom queue helper; review it before installing" >&2
  exit 1
fi
if ! cmp -s "$HELPER" "$tmp" || [ ! -f "$UNIT" ]; then
  backup=$(mktemp -d /var/backups/clearpath-fq.XXXXXX)
  if [ -f "$HELPER" ]; then cp -p "$HELPER" "$backup/helper"; fi
  if [ -f "$UNIT" ]; then cp -p "$UNIT" "$backup/unit"; fi
  echo "backup=$backup"
  rollback=1
  mv -f "$tmp" "$HELPER"
  if [ ! -f "$UNIT" ]; then
    mv -f "$unit_tmp" "$UNIT"
    systemctl daemon-reload
  fi
fi
if [ "${1-}" != --guard-only ]; then
  systemctl enable --now vps-fq-qdisc.service >/dev/null
  "$HELPER"
fi
verified=$("$HELPER" --check)
case "$verified" in *action=keep) ;; *) echo "Expected fq after installation" >&2; exit 1 ;; esac
rollback=0
echo "persistence=verified"
