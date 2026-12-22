#!/usr/bin/env bash
# 用法: bash scripts/mac-wifi-diag.sh [--quick | --dns-timeline [小时数]]

set -u

if [[ "${1:-}" == "--dns-timeline" ]]; then
  exec node "$(dirname "$0")/mac-dns-timeline.mjs" "${2:-1}"
fi

QUICK=0
if [[ "${1:-}" == "--quick" ]]; then
  QUICK=1
fi

GW="$(/sbin/route -n get default 2>/dev/null | awk '/gateway:/{print $2; exit}')"
WIFI_DEVICE="$(networksetup -listallhardwareports | awk -F': ' '/^Hardware Port:/ {wifi=tolower($2) ~ /^(wi-fi|airport)$/} /^Device:/ && wifi {print $2; exit}')"
WIFI_SERVICE="$(networksetup -listnetworkserviceorder | awk -v dev="$WIFI_DEVICE" '/^\(/ && !/^\(Hardware Port:/ {svc=$0; sub(/^\([^)]*\) /,"",svc)} dev!="" && index($0,", Device: " dev ")") {print svc; exit}')"

echo "=================================================="
echo "  Clearpath · macOS Serial Wi-Fi Doctor ($(date '+%Y-%m-%d %H:%M:%S'))"
echo "=================================================="

echo ""
echo "[1/4] Wi-Fi 射频与信道状态"
if [[ "$QUICK" -eq 1 ]]; then
  system_profiler SPAirPortDataType | sed -n '/Current Network Information:/,/Other Local Wi-Fi Networks:/p'
else
  system_profiler SPAirPortDataType | head -n 220
fi

echo ""
echo "[2/4] 路由、接口与服务顺序 · Wi-Fi 接口: ${WIFI_DEVICE:-未检测到}"
if [[ -n "$WIFI_DEVICE" ]]; then ifconfig "$WIFI_DEVICE"; fi
echo "--- Service Order ---"
networksetup -listnetworkserviceorder
echo "--- Wi-Fi DNS (${WIFI_SERVICE:-未检测到}) ---"
if [[ -n "$WIFI_SERVICE" ]]; then
  networksetup -getdnsservers "$WIFI_SERVICE"
else
  echo "未检测到 Wi-Fi 网络服务，跳过 DNS 查询"
fi
if [[ "$QUICK" -eq 0 ]]; then
  echo "--- IPv4 Default & TUN Routes ---"
  netstat -rn -f inet | head -n 30
  echo "--- TUN Owner Process ---"
  ps aux | grep -iE "clash|mihomo|sing-box|surge|v2ray|xray|flclash|verge|tailscale|wireguard" | grep -v grep | head -n 6
fi

echo ""
echo "[3/4] 串行 30 包 Ping + DNS 解析测速"
TARGETS=(223.5.5.5 1.1.1.1 8.8.8.8)
if [[ -n "$GW" ]]; then
  TARGETS=("$GW" "${TARGETS[@]}")
else
  echo "--- 未检测到默认网关，跳过路由器网关探测 ---"
fi

for target in "${TARGETS[@]}"; do
  echo "--- Ping $target (30 pkts, serial) ---"
  ping -c 30 -i 0.2 -W 1000 "$target" | tail -n 3
done

if [[ "$QUICK" -eq 0 ]]; then
  for srv in "${TARGETS[@]}"; do
    echo "--- dig @$srv (baidu / google) ---"
    dig +tries=1 +time=2 @"$srv" www.baidu.com | grep -E "Query time:|IN[[:space:]]+A|timed out" | head -n 3
    dig +tries=1 +time=2 @"$srv" www.google.com | grep -E "Query time:|IN[[:space:]]+A|timed out" | head -n 3
  done
  echo "--- 5-Hop Traceroute to 223.5.5.5 ---"
  traceroute -n -m 5 -w 1 -q 2 223.5.5.5
fi

echo ""
if [[ -n "$WIFI_DEVICE" ]]; then
  echo "[4/4] 上下行吞吐与负载延迟 (networkQuality -I $WIFI_DEVICE -v)"
  networkQuality -I "$WIFI_DEVICE" -v
else
  echo "[4/4] 上下行吞吐与负载延迟 (networkQuality -v)"
  networkQuality -v
fi
