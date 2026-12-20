#!/bin/sh
set -eu

SYSCTL_FILE=/etc/sysctl.d/99-vps-watchdog.conf
HELPER=/usr/local/sbin/vps-net-watchdog
SERVICE=/etc/systemd/system/vps-net-watchdog.service
TIMER=/etc/systemd/system/vps-net-watchdog.timer

{
  echo "kernel.panic = 5"
  echo "kernel.panic_on_oops = 1"
  echo "kernel.printk = 4 4 1 7"
  if [ -e /proc/sys/kernel/hung_task_timeout_secs ]; then
    echo "kernel.hung_task_timeout_secs = 60"
  fi
  if [ -e /proc/sys/kernel/hung_task_panic ]; then
    echo "kernel.hung_task_panic = 1"
  fi
  if [ -e /proc/sys/kernel/softlockup_panic ]; then
    echo "kernel.softlockup_panic = 1"
  fi
} >"$SYSCTL_FILE"
chmod 0644 "$SYSCTL_FILE"
sysctl -p "$SYSCTL_FILE" >/dev/null

GW=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "via") { print $(i + 1); exit }}')
if [ -z "$GW" ] || ! ping -c 2 -W 2 "$GW" >/dev/null 2>&1; then
  for unit in vps-net-watchdog.timer vps-watchdog.timer; do
    if systemctl cat "$unit" >/dev/null 2>&1; then systemctl disable --now "$unit"; fi
  done
  echo "vps-watchdog-harden: sysctl applied; default gateway '${GW:-none}' did not answer ICMP, skipping net watchdog timer" >&2
  exit 0
fi

cat >"$HELPER" <<'EOF'
#!/bin/sh
set -eu

FAIL_FILE=/run/vps-net-watchdog.fails
STAMP_FILE=/var/lib/vps-net-watchdog.last_reboot
COOLDOWN_SEC=21600

UPTIME=$(awk '{print int($1)}' /proc/uptime 2>/dev/null || echo 0)
[ "$UPTIME" -ge 600 ] || exit 0

GW=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "via") { print $(i + 1); exit }}')
if [ -n "$GW" ] && ping -c 3 -W 2 "$GW" >/dev/null 2>&1; then
  rm -f "$FAIL_FILE"
  exit 0
fi
if ping -c 2 -W 2 1.1.1.1 >/dev/null 2>&1 || { command -v curl >/dev/null 2>&1 && curl --noproxy '*' --max-time 5 -s -o /dev/null http://1.1.1.1/; }; then
  rm -f "$FAIL_FILE"
  exit 0
fi

FAILS=0
[ -f "$FAIL_FILE" ] && FAILS=$(cat "$FAIL_FILE" 2>/dev/null || echo 0)
FAILS=$((FAILS + 1))
printf '%s\n' "$FAILS" >"$FAIL_FILE"
logger -t vps-net-watchdog "network unreachable (gw=${GW:-none}, consecutive=$FAILS/3)"

[ "$FAILS" -ge 3 ] || exit 0

NOW=$(date +%s)
LAST=0
[ -f "$STAMP_FILE" ] && LAST=$(cat "$STAMP_FILE" 2>/dev/null || echo 0)
if [ $((NOW - LAST)) -lt "$COOLDOWN_SEC" ]; then
  logger -t vps-net-watchdog "skipping reboot: within 6h cooldown"
  exit 0
fi

printf '%s\n' "$NOW" >"$STAMP_FILE"
rm -f "$FAIL_FILE"
logger -t vps-net-watchdog "triggering self-healing reboot after 3 consecutive network failures"
timeout 5 sync 2>/dev/null || true
exec /sbin/reboot -f
EOF
chmod 0755 "$HELPER"

cat >"$SERVICE" <<EOF
[Unit]
Description=VPS network liveness self-healing check
After=network-online.target

[Service]
Type=oneshot
ExecStart=$HELPER
EOF

cat >"$TIMER" <<EOF
[Unit]
Description=Run VPS network liveness check every 5 minutes

[Timer]
OnBootSec=10min
OnUnitActiveSec=5min
AccuracySec=30s

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now vps-net-watchdog.timer >/dev/null
echo "vps-watchdog-harden: ok (gw=$GW, timer active)"
sysctl kernel.panic kernel.panic_on_oops kernel.printk
systemctl is-active vps-net-watchdog.timer
