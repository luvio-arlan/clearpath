#!/bin/sh
# Linux non-router hosts. Preview, audit or apply only this managed network baseline.
set -eu
export LC_ALL=C
usage() {
  echo "Usage: sh vps-kernel-tune.sh [--check | --print [RAM_MiB] | --apply]" >&2
  exit 2
}
mode=${1:---check}
case "$mode" in
  --print) [ "$#" -le 2 ] || usage ;;
  --check|--apply) [ "$#" -le 1 ] || usage ;;
  *) usage ;;
esac
if [ "$#" -eq 2 ]; then
  MEM_MB=$2
  case "$MEM_MB" in ''|0*|*[!0-9]*|?????????*) usage ;; esac
else
  MEM_MB=$(awk '/^MemTotal:/ {print int($2 / 1024); exit}' /proc/meminfo)
  [ "${MEM_MB:-0}" -gt 0 ] || { echo "Cannot determine host RAM" >&2; exit 1; }
fi

if [ "$MEM_MB" -le 850 ]; then
  TIER="<=850MB"
  BUF_MAX=16777216
  BUF_DEFAULT=262144
  TCP_MEM="12288 16384 24576"
  CT_MAX=65536
  CT_HASH=16384
elif [ "$MEM_MB" -le 1800 ]; then
  TIER="1GB"
  BUF_MAX=16777216
  BUF_DEFAULT=524288
  TCP_MEM="16384 24576 32768"
  CT_MAX=131072
  CT_HASH=32768
else
  TIER=">=2GB"
  BUF_MAX=33554432
  BUF_DEFAULT=524288
  TCP_MEM="32768 49152 65536"
  CT_MAX=262144
  CT_HASH=65536
fi

render() {
  cat <<EOF
# /etc/sysctl.d/99-vps-tuning.conf (Clearpath ${TIER} BBR + FQ + non-router hardening baseline)
# Verify the live uplink with scripts/vps-fq-persist.sh --check.
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.rmem_default = ${BUF_DEFAULT}
net.core.wmem_default = ${BUF_DEFAULT}
net.core.rmem_max = ${BUF_MAX}
net.core.wmem_max = ${BUF_MAX}
net.core.optmem_max = 65536
net.core.netdev_max_backlog = 16384
net.core.netdev_budget = 600
net.core.netdev_budget_usecs = 8000
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 8192
net.ipv4.tcp_rmem = 4096 131072 ${BUF_MAX}
net.ipv4.tcp_wmem = 4096 131072 ${BUF_MAX}
net.ipv4.tcp_mem = ${TCP_MEM}
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384
net.ipv4.ip_local_port_range = 10240 65535
net.ipv4.tcp_notsent_lowat = 16384
net.ipv4.tcp_slow_start_after_idle = 0
net.ipv4.tcp_mtu_probing = 2
net.ipv4.tcp_fastopen = 0
net.ipv4.tcp_ecn = 0
net.ipv4.tcp_reordering = 3
net.ipv4.tcp_synack_retries = 5
net.ipv4.tcp_no_metrics_save = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_keepalive_time = 120
net.ipv4.tcp_keepalive_intvl = 15
net.ipv4.tcp_keepalive_probes = 4
# Non-router hardening
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.conf.default.accept_source_route = 0
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.icmp_echo_ignore_broadcasts = 1
net.ipv4.icmp_ignore_bogus_error_responses = 1
net.ipv6.conf.all.accept_source_route = 0
net.ipv6.conf.default.accept_source_route = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
kernel.dmesg_restrict = 1
# Conntrack sizing + loose mode for UFW
-net.netfilter.nf_conntrack_max = ${CT_MAX}
-net.netfilter.nf_conntrack_tcp_loose = 1
-net.netfilter.nf_conntrack_tcp_timeout_established = 3600
vm.swappiness = 10
EOF
}
if [ "$mode" = --print ]; then
  render
  exit 0
fi

# Match the kernel's whitespace-separated vectors without replaying any unrelated sysctl files.
read_knob() {
  raw=$(sysctl -n "$1" 2>/dev/null) || return 1
  printf '%s\n' "$raw" | awk '{$1=$1;print}'
}
settings() {
  render | awk -F' = ' '/^-?[a-z][a-z0-9_.]* = / {sub(/^-/,"",$1); print $1 " " $2}'
}
audit() {
  warn=0
  while read -r key want; do
    current=$(read_knob "$key") || current=missing
    if [ "$current" != "$want" ]; then
      echo "drift=$key"
      warn=1
    fi
  done <<VALUES
$(settings)
VALUES
  if [ -r "$HASH" ] && [ "$(cat "$HASH")" != "$CT_HASH" ]; then
    echo "drift=conntrack_hashsize"
    warn=1
  fi
  routes=$(ip -o -4 route show default) || return 1
  if [ -z "$routes" ]; then
    echo "route=unknown"
    warn=1
  elif printf '%s\n' "$routes" | awk '{for(i=1;i<NF;i++) if(($i=="initcwnd" || $i=="initrwnd") && $(i+1)>64) bad=1} END {exit !bad}'; then
    echo "route=oversized_initial_window"
    warn=1
  fi
  for dir in /etc/network/if-up.d /etc/networkd-dispatcher/routable.d; do
    if [ -d "$dir" ] && grep -rqE 'initcwnd|initrwnd' "$dir" 2>/dev/null; then
      echo "route=window_hook_found"
      warn=1
    fi
  done
  if [ "$warn" -eq 0 ]; then echo "baseline=matched"; else echo "baseline=review"; fi
}

HASH=/sys/module/nf_conntrack/parameters/hashsize
echo "ram_mib=$MEM_MB buffer_max=$BUF_MAX conntrack_max=$CT_MAX"
if [ "$mode" = --check ]; then
  audit
  exit 0
fi
[ "$(id -u)" = 0 ] || { echo "Applying a baseline requires root" >&2; exit 1; }
[ "$(getconf PAGESIZE)" = 4096 ] || { echo "Review tcp_mem on non-4K-page hosts" >&2; exit 1; }
MOD_FILE=/etc/modules-load.d/99-vps-tuning.conf
MODPROBE_FILE=/etc/modprobe.d/nf_conntrack.conf
SYSCTL_FILE=/etc/sysctl.d/99-vps-tuning.conf
umask 077
mkdir -p -m 0755 /etc/modules-load.d /etc/modprobe.d /etc/sysctl.d /var/backups
exec 9</etc/sysctl.d
flock -n 9 || { echo "Another tuning operation is in progress" >&2; exit 1; }
for dest in "$MOD_FILE" "$MODPROBE_FILE" "$SYSCTL_FILE"; do
  if [ -L "$dest" ] || { [ -e "$dest" ] && [ ! -f "$dest" ]; }; then
    echo "Unsafe tuning target" >&2; exit 1
  fi
done
for mod in tcp_bbr sch_fq nf_conntrack; do
  if [ ! -d "/sys/module/$mod" ]; then modprobe "$mod"; fi
done
[ -r "$HASH" ] || { echo "Cannot verify conntrack size" >&2; exit 1; }
old_hash=$(cat "$HASH")
active=$(read_knob net.netfilter.nf_conntrack_count)
[ "$active" -lt "$CT_MAX" ] || { echo "Host already exceeds the proposed conntrack limit" >&2; exit 1; }

work=$(mktemp -d /var/backups/clearpath-kernel.XXXXXX)
rollback=0
keep=0
tmp=""
replace_file() {
  tmp=$(mktemp "$2.XXXXXX")
  cp -p "$1" "$tmp" && mv -f "$tmp" "$2" || return 1
  tmp=""
}
undo_file() {
  if [ -f "$work/$1.old" ]; then replace_file "$work/$1.old" "$2"; else rm -f "$2"; fi
}
finish() {
  rm -f "$tmp"
  if [ "$rollback" -eq 1 ]; then
    echo "Baseline verification failed; restoring previous settings from $work" >&2
    set +e
    undo_file modules "$MOD_FILE" || echo "Check module list rollback" >&2
    undo_file hash "$MODPROBE_FILE" || echo "Check module options rollback" >&2
    undo_file sysctl "$SYSCTL_FILE" || echo "Check sysctl file rollback" >&2
    if [ -s "$work/runtime.old" ]; then sysctl -p "$work/runtime.old" >/dev/null || echo "Verify sysctl rollback" >&2; fi
    if [ "$(cat "$HASH")" != "$old_hash" ]; then printf '%s\n' "$old_hash" > "$HASH" || echo "Verify conntrack rollback" >&2; fi
  fi
  if [ "$keep" -eq 0 ]; then rm -rf "$work"; fi
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
printf 'tcp_bbr\nsch_fq\nnf_conntrack\n' > "$work/modules.new"
echo "options nf_conntrack hashsize=$CT_HASH" > "$work/hash.new"
render > "$work/sysctl.new"
chmod 0644 "$work/"*.new
printf '%s\n' "$old_hash" > "$work/buckets.old"
: > "$work/runtime.old"
: > "$work/runtime.new"
while read -r key want; do
  current=$(read_knob "$key") || { echo "Unsupported kernel setting: $key" >&2; exit 1; }
  if [ "$current" != "$want" ]; then
    echo "$key = $current" >> "$work/runtime.old"
    echo "$key = $want" >> "$work/runtime.new"
  fi
done <<VALUES
$(settings)
VALUES
stage() {
  if [ -f "$2" ]; then cp -p "$2" "$work/$1.old"; fi
  if ! cmp -s "$work/$1.new" "$2"; then keep=1; fi
}
stage modules "$MOD_FILE"
stage hash "$MODPROBE_FILE"
stage sysctl "$SYSCTL_FILE"
if [ "$keep" -eq 0 ] && [ ! -s "$work/runtime.new" ] && [ "$old_hash" = "$CT_HASH" ]; then
  audit
  exit 0
fi
keep=1
echo "backup=$work"
rollback=1
if [ "$old_hash" != "$CT_HASH" ]; then printf '%s\n' "$CT_HASH" > "$HASH"; fi
if [ -s "$work/runtime.new" ]; then sysctl -p "$work/runtime.new" >/dev/null; fi
while read -r key want; do
  [ "$(read_knob "$key")" = "$want" ] || { echo "Verification failed: $key" >&2; exit 1; }
done <<VALUES
$(settings)
VALUES
[ "$(cat "$HASH")" = "$CT_HASH" ] || exit 1
replace_file "$work/modules.new" "$MOD_FILE"
replace_file "$work/hash.new" "$MODPROBE_FILE"
replace_file "$work/sysctl.new" "$SYSCTL_FILE"
rollback=0
audit
