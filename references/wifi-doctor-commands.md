# macOS & Windows 串行网络诊断命令手册

> **执行原则**：所有命令分步**串行**运行，禁止并发测速或同时 Ping 多个目标；体检全程只读，绝不改动本机虚拟网卡（TUN）、路由规则或系统 DNS。

---

## 一、macOS（支持 macOS 14/15/26+，不依赖已废弃的 `airport` CLI）

### 1. Wi-Fi 射频参数与周边信道扫描
```bash
sw_vers
networksetup -listallhardwareports
system_profiler SPAirPortDataType | head -n 220
```
仅查看当前连接摘要（DFS 切换或优化后复测用）：
```bash
system_profiler SPAirPortDataType | sed -n '/Current Network Information:/,/Other Local Wi-Fi Networks:/p'
```

### 2. 路由表、TUN 虚拟网卡、DNS 与服务顺序
```bash
ifconfig | grep -E "^(en|utun|ppp|ipsec|bridge|lo)|inet |inet6 |mtu |status:"
netstat -rn -f inet | head -n 60
netstat -rn -f inet6 | head -n 25
scutil --dns
scutil --proxy
networksetup -getdnsservers Wi-Fi
networksetup -listnetworkserviceorder
# 排查 TUN 归属进程
ps aux | grep -iE "clash|mihomo|sing-box|surge|shadowrocket|v2ray|xray|flclash|verge|stash|loon|tailscale|wireguard|openvpn" | grep -v grep | head -n 10
```

### 3. 30 包串行 Ping + 网关指纹/上游光猫探测 + DNS 解析 + 5 跳路由追踪
```bash
GW=$(route -n get default 2>/dev/null | awk '/gateway:/{print $2; exit}')
# 识别主路由 MAC 前缀（OUI 品牌）并探测上游光猫是否处于路由模式（ttl=63 表示浏览器可直达 192.168.1.1）
arp -n "$GW"
[ "$GW" != "192.168.1.1" ] && ping -c 2 -W 1000 192.168.1.1 | tail -n 3

for target in "$GW" 223.5.5.5 1.1.1.1 8.8.8.8; do
  echo "=== Ping $target (30 pkts) ==="
  ping -c 30 -i 0.2 -W 1000 "$target" | tail -n 3
done

for srv in "$GW" 223.5.5.5 1.1.1.1 8.8.8.8; do
  echo "--- dig @$srv www.baidu.com ---"
  dig +tries=1 +time=2 @"$srv" www.baidu.com | grep -E "ANSWER:|Query time:|IN\tA|timed out" | head -n 5
  echo "--- dig @$srv www.google.com ---"
  dig +tries=1 +time=2 @"$srv" www.google.com | grep -E "ANSWER:|Query time:|IN\tA|timed out" | head -n 5
done

traceroute -n -m 5 -w 1 -q 2 223.5.5.5
traceroute -n -m 5 -w 1 -q 2 8.8.8.8
```

### 4. 上下行吞吐与负载延迟（Bufferbloat / RPM）
```bash
# 先动态识别本机 Wi-Fi 物理设备（如 en0 / en1）与网络服务名，避免硬编码 en0
WIFI_DEV=$(networksetup -listallhardwareports | awk '/Wi-Fi|AirPort/{getline; print $2; exit}')
WIFI_SVC=$(networksetup -listnetworkserviceorder | awk -v dev="$WIFI_DEV" 'index($0, "Device: " dev ")") {print prev; exit} {sub(/^\([0-9]+\) /, ""); prev=$0}')
echo "Wi-Fi Device=${WIFI_DEV:-unknown} Service=${WIFI_SVC:-unknown}"

# 经当前默认路径测速
networkQuality -v
# 绑定实测 Wi-Fi 物理网卡直测（隔离本机虚拟网卡，专门归因本地 Wi-Fi + 路由器 + 家宽 Bufferbloat）
[ -n "$WIFI_DEV" ] && networkQuality -I "$WIFI_DEV" -v
```
*(若需分离上下行或输出 JSON 精确查看满载 TCP 握手与 H2 尾延迟，可用 `networkQuality -I "$WIFI_DEV" -s -v` 或 `networkQuality -I "$WIFI_DEV" -c`；空载正常但 RPM < 400 且满载延迟飙升至秒级，即为典型的非对称上行 Bufferbloat。)*

### 5. macOS 物理层快捷操作（不触碰本机虚拟网卡）
```bash
# 1) 将实测 Wi-Fi 服务置顶（按 networksetup -listnetworkserviceorder 补齐其余项），随后校验 utun 仍在运行
networksetup -ordernetworkservices "$WIFI_SVC" "Thunderbolt Bridge"
ifconfig | grep -E "^utun[0-9]+:"

# 2) 路由器切换 DFS 信道后若掉回 2.4GHz，强制重连回 5GHz（重连后等待 10-15s 避开刚关联期扫描毛刺）
networksetup -setairportpower "$WIFI_DEV" off && sleep 2 && networksetup -setairportpower "$WIFI_DEV" on && sleep 12
```

---

## 二、Windows 10 / 11（PowerShell，零外部依赖）

### 1. Wi-Fi 射频参数与周边 BSSID 信道扫描
```powershell
netsh wlan show interfaces
netsh wlan show networks mode=bssid
```
*(注：Windows 会短时缓存扫描结果；刚改完路由器信道后可断开再重连 Wi-Fi 刷新。)*

### 2. 路由表、TUN 虚拟网卡（Wintun/TAP）与 DNS
```powershell
Get-NetAdapter | Select-Object Name, InterfaceDescription, Status, LinkSpeed
Get-NetRoute -AddressFamily IPv4 | Sort-Object RouteMetric | Select-Object -First 30 DestinationPrefix, NextHop, InterfaceAlias, RouteMetric
Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.ServerAddresses.Count -gt 0 }
Get-Process | Where-Object { $_.ProcessName -match "clash|mihomo|sing-box|v2ray|xray|flclash|verge|tailscale|wireguard" } | Select-Object ProcessName, Id
```

### 3. 30 包串行 Ping + DNS 解析 + 5 跳路由追踪
```powershell
$gw = (Get-NetRoute -DestinationPrefix "0.0.0.0/0" | Sort-Object RouteMetric | Select-Object -First 1).NextHop
foreach ($t in @($gw, "223.5.5.5", "1.1.1.1", "8.8.8.8")) {
  Write-Host "=== Ping $t (30 pkts) ==="
  ping -n 30 -w 1000 $t | Select-Object -Last 4
}

foreach ($s in @($gw, "223.5.5.5", "1.1.1.1", "8.8.8.8")) {
  Write-Host "--- Resolve via $s ---"
  Measure-Command { Resolve-DnsName -Name www.baidu.com -Server $s -Type A -ErrorAction SilentlyContinue } | Select-Object TotalMilliseconds
}

tracert -d -h 5 -w 1000 223.5.5.5
tracert -d -h 5 -w 1000 8.8.8.8
```

### 4. 上下行吞吐与负载延迟（无安装依赖方案）
- **优先**：若本机已安装 `mach.exe`（Cloudflare `networkquality-rs`）或 `speedtest.exe`，直接串行执行 `mach.exe rpm` / `speedtest.exe`。
- **零依赖原生回退（Windows 10/11 自带 `curl.exe`）**：
```powershell
$out = curl.exe -s -w "%{speed_download} %{time_starttransfer} %{time_total}" -o NUL "https://speed.cloudflare.com/__down?bytes=25000000"
$parts = $out -split " "
$mbps = [Math]::Round(([double]$parts[0] * 8) / 1000000, 2)
Write-Host "Downlink: $mbps Mbps | TTFB: $($parts[1])s | Total: $($parts[2])s"
```
- **Windows 网卡优先级置顶（不触碰虚拟网卡路由）**：
```powershell
# 将 Wi-Fi 跃点数调低以提升优先级（需管理员权限，不触碰 Wintun 虚拟网卡路由）
Set-NetIPInterface -InterfaceAlias "WLAN" -InterfaceMetric 5
```
