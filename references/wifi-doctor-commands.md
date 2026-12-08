# macOS & Windows 串行网络诊断命令

> **原则**：分步**串行**执行，禁止并发测速或同时 Ping 多个目标；全程只读，不改动虚拟网卡（TUN）、路由或系统 DNS。

## macOS（14 / 15 / 26+，不依赖已废弃的 `airport`）

```bash
# 1. 射频参数与周边信道（复测时只看当前连接段）
system_profiler SPAirPortDataType | sed -n '/Current Network Information:/,/Other Local Wi-Fi Networks:/p'

# 2. 网卡、路由、DNS 与服务顺序
ifconfig | grep -E "^(en|utun|bridge)|inet |status:"
netstat -rn -f inet | head -n 40
scutil --dns | head -n 40
networksetup -listnetworkserviceorder

# 3. 30 包串行 Ping 网关与公共解析器 + 5 跳追踪
GW=$(route -n get default 2>/dev/null | awk '/gateway:/{print $2; exit}')
for t in "$GW" 223.5.5.5 1.1.1.1; do echo "=== $t ==="; ping -c 30 -i 0.2 -W 1000 "$t" | tail -n 2; done
traceroute -n -m 5 -w 1 -q 2 223.5.5.5

# 4. 负载延迟（RPM）：绑定 Wi-Fi 物理网卡，排除虚拟网卡影响
WIFI_DEV=$(networksetup -listallhardwareports | awk '/Wi-Fi|AirPort/{getline; print $2; exit}')
networkQuality -I "$WIFI_DEV" -v
```

- 空载正常但 RPM < 400、满载延迟飙升到秒级，即为上行 Bufferbloat（处理见 [router-tuning-guide.md](./router-tuning-guide.md)）。
- 切 DFS 后掉回 2.4GHz：`networksetup -setairportpower "$WIFI_DEV" off && sleep 2 && networksetup -setairportpower "$WIFI_DEV" on`，静待 10–15 秒再测。
- 一键串行体检：[`scripts/mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh)。

## Windows 10 / 11（PowerShell，零依赖）

```powershell
# 1. 射频参数与周边 BSSID（改完信道后重连 Wi-Fi 刷新缓存）
netsh wlan show interfaces
netsh wlan show networks mode=bssid

# 2. 网卡、路由与 DNS
Get-NetAdapter | Select-Object Name, InterfaceDescription, Status, LinkSpeed
Get-NetRoute -AddressFamily IPv4 | Sort-Object RouteMetric | Select-Object -First 20 DestinationPrefix, NextHop, InterfaceAlias, RouteMetric
Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.ServerAddresses.Count -gt 0 }

# 3. 30 包串行 Ping + 5 跳追踪
$gw = (Get-NetRoute -DestinationPrefix "0.0.0.0/0" | Sort-Object RouteMetric | Select-Object -First 1).NextHop
foreach ($t in @($gw, "223.5.5.5", "1.1.1.1")) { Write-Host "=== $t ==="; ping -n 30 -w 1000 $t | Select-Object -Last 4 }
tracert -d -h 5 -w 1000 223.5.5.5

# 4. 下行吞吐（系统自带 curl.exe）
curl.exe -s -w "%{speed_download} B/s | TTFB %{time_starttransfer}s\n" -o NUL "https://speed.cloudflare.com/__down?bytes=25000000"
```

- Wi-Fi 优先级置顶（管理员）：`Set-NetIPInterface -InterfaceAlias "WLAN" -InterfaceMetric 5`，不触碰虚拟网卡路由。
