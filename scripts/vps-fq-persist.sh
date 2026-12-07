#!/bin/sh
set -eu

HELPER=/usr/local/sbin/vps-fq-qdisc
UNIT=/etc/systemd/system/vps-fq-qdisc.service

cat >"$HELPER" <<'EOF'
#!/bin/sh
IFACE=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
[ -n "$IFACE" ] || { echo "vps-fq-qdisc: no default-route device" >&2; exit 1; }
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
