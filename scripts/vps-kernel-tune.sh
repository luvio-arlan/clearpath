#!/bin/sh
# Idempotent RAM-tiered BBR + FQ + conntrack + non-router hardening installer for Linux VPS.
# Adapts socket buffers, tcp_mem, and nf_conntrack sizing to host RAM, persists kernel modules
# before sysctl runs at boot, and audits for silent override files or initcwnd boot hooks.
set -eu

MEM_KB=$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo 2>/dev/null || echo 1048576)
MEM_MB=$((MEM_KB / 1024))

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

MOD_FILE=/etc/modules-load.d/99-vps-tuning.conf
MODPROBE_FILE=/etc/modprobe.d/nf_conntrack.conf
SYSCTL_FILE=/etc/sysctl.d/99-vps-tuning.conf

mkdir -p /etc/modules-load.d /etc/modprobe.d /etc/sysctl.d

cat >"$MOD_FILE" <<'EOF'
tcp_bbr
nf_conntrack
EOF
chmod 0644 "$MOD_FILE"

cat >"$MODPROBE_FILE" <<EOF
options nf_conntrack hashsize=${CT_HASH}
EOF
chmod 0644 "$MODPROBE_FILE"

modprobe tcp_bbr 2>/dev/null || true
modprobe nf_conntrack 2>/dev/null || true
if [ -w /sys/module/nf_conntrack/parameters/hashsize ]; then
  printf '%s\n' "$CT_HASH" > /sys/module/nf_conntrack/parameters/hashsize 2>/dev/null || true
fi

if [ -f "$SYSCTL_FILE" ] && [ ! -f "${SYSCTL_FILE}.clearpath.bak" ]; then
  cp -p "$SYSCTL_FILE" "${SYSCTL_FILE}.clearpath.bak"
fi

TMP=$(mktemp "${SYSCTL_FILE}.XXXXXX")
trap 'rm -f "$TMP"' EXIT

cat >"$TMP" <<EOF
# /etc/sysctl.d/99-vps-tuning.conf (Clearpath ${TIER} BBR + FQ + non-router hardening baseline)
# Persist fq on the default-route interface via scripts/vps-fq-persist.sh.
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
net.ipv4.tcp_adv_win_scale = 1
net.ipv4.tcp_tw_reuse = 1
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

chmod 0644 "$TMP"
mv -f "$TMP" "$SYSCTL_FILE"
TMP=""

sysctl --system >/dev/null
ip tcp_metrics flush 2>/dev/null || true

echo "vps-kernel-tune: applied tier=${TIER} (mem=${MEM_MB}MB, buf_default=${BUF_DEFAULT}, buf_max=${BUF_MAX}, ct_max=${CT_MAX}, ct_hash=${CT_HASH})"

# Mechanical post-check for silent lexicographical overrides or initcwnd hooks
WARN=0
check_eq() {
  key="$1"
  want="$2"
  got=$(sysctl -n "$key" 2>/dev/null || echo "missing")
  if [ "$got" != "$want" ]; then
    echo "WARN: ${key}=${got} (expected ${want}) — check /etc/sysctl.d/999-*.conf or zz-*.conf" >&2
    WARN=1
  fi
}

check_eq net.core.default_qdisc fq
check_eq net.ipv4.tcp_congestion_control bbr
check_eq net.core.netdev_budget 600
check_eq net.ipv4.tcp_fastopen 0
check_eq net.ipv4.tcp_ecn 0
check_eq net.ipv4.tcp_reordering 3
check_eq net.ipv4.tcp_no_metrics_save 1
check_eq net.ipv4.tcp_mtu_probing 2
if [ -e /proc/sys/net/netfilter/nf_conntrack_max ]; then
  check_eq net.netfilter.nf_conntrack_max "$CT_MAX"
  check_eq net.netfilter.nf_conntrack_tcp_loose 1
fi

INITCWND=$(ip -o -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "initcwnd") { print $(i + 1); exit }}')
if [ -n "$INITCWND" ] && [ "$INITCWND" -gt 64 ] 2>/dev/null; then
  echo "WARN: default IPv4 route has initcwnd=${INITCWND} — remove hooks in /etc/network/if-up.d/ and /etc/networkd-dispatcher/routable.d/, then replace default route" >&2
  WARN=1
fi
for dir in /etc/network/if-up.d /etc/networkd-dispatcher/routable.d; do
  if [ -d "$dir" ] && grep -rqE 'initcwnd|initrwnd' "$dir" 2>/dev/null; then
    echo "WARN: found initcwnd/initrwnd hook under ${dir} (will re-apply after reboot)" >&2
    WARN=1
  fi
done

if [ "$WARN" -eq 0 ]; then
  echo "vps-kernel-tune: all post-checks passed"
fi
