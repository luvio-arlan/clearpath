#!/usr/bin/env bash
# mac-wifi-diag.sh - macOS 严格串行 Wi-Fi 与本地网络深度体检脚本（只读零改动，不影响代理 TUN 与 AI 风控）
# 用法: bash scripts/mac-wifi-diag.sh [--quick]
#   --quick  跳过周边完整扫描、dig 与 traceroute，用于优化后快速复测

set -u

QUICK=0
if [[ "${1:-}" == "--quick" ]]; then
  QUICK=1
fi

GW="$(/sbin/route -n get default 2>/dev/null | awk '/gateway:/{print $2; exit}')"
WIFI_SERVICE="$(networksetup -listallhardwareports 2>/dev/null | awk -F': ' '
  /^Hardware Port:/ {
    port = $2
    if (tolower(port) ~ /wi-fi|airport/) {
      print port
      exit
    }
  }
')"

echo "=================================================="
echo "  Native ISP · macOS Serial Wi-Fi Doctor ($(date '+%Y-%m-%d %H:%M:%S'))"
echo "=================================================="

echo ""
echo "[1/4] Wi-Fi 射频与信道状态"
if [[ "$QUICK" -eq 1 ]]; then
  system_profiler SPAirPortDataType | sed -n '/Current Network Information:/,/Other Local Wi-Fi Networks:/p'
else
  system_profiler SPAirPortDataType | head -n 220
fi

echo ""
echo "[2/4] 路由、代理 TUN 与服务顺序（只读校验）"
ifconfig | grep -E "^(en0|utun)|inet |mtu |status:" | head -n 40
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
echo "[4/4] 上下行吞吐与负载延迟 (networkQuality -v)"
networkQuality -v
