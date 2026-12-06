#!/bin/sh
# Pin the default-route NIC to the `fq` qdisc now and on every boot (BBR pacing companion).
# Idempotent; run as root on the Linux host:   ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh
# The unit name `vps-fq-qdisc.service` is what Clearpath's SSH audit checks (ssh_audit.rs QDISC_SVC).
# The logic lives in a helper script instead of an inline `ExecStart=/bin/sh -c '...awk $5...'`,
# because that form needs `$` to survive both systemd and sh quoting and silently breaks.
set -eu

HELPER=/usr/local/sbin/vps-fq-qdisc
UNIT=/etc/systemd/system/vps-fq-qdisc.service

cat >"$HELPER" <<'EOF'
#!/bin/sh
IFACE=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
[ -n "$IFACE" ] || { echo "vps-fq-qdisc: no default route" >&2; exit 0; }
exec tc qdisc replace dev "$IFACE" root fq
EOF
chmod 0755 "$HELPER"

cat >"$UNIT" <<EOF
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

systemctl daemon-reload
systemctl enable vps-fq-qdisc.service >/dev/null
systemctl restart vps-fq-qdisc.service
tc qdisc show | head -n 4
