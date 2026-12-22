# 本机 Wi-Fi 串行诊断与路由器 5GHz 调优

## 一、诊断命令

> **原则**：分步**串行**执行，禁止并发测速或同时 Ping 多个目标；全程只读，不改动虚拟网卡（TUN）、路由或系统 DNS。

### 多个应用同时断线又迅速恢复

先用项目的 Node.js 环境查看最近 6 小时的记录。这个模式只读取系统日志，不做测速、不访问站点、不写入原始日志。小时数可选 1 到 24，默认 1。

```bash
bash scripts/mac-wifi-diag.sh --dns-timeline 6
```

1. 查看系统报告 DNS 无响应、内核重新关联 Wi-Fi、旧连接被重置的先后顺序。脚本按连接编号去重，比较重新关联前后各 15 秒内，物理 Wi-Fi 上已建立的 Mihomo 连接收到的入站 RST。系统可能丢弃或隐藏日志，最近 15 秒的事件可能尚未收齐。零条记录只能说明未观测到。
2. 当前网络正常也要对比普通查询和指定 Wi-Fi 接口的查询。系统联网检测会指定物理网卡。常规查询能进入 TUN，绑定物理接口的查询却可能走不到隧道内的 DNS。只看一次普通解析、信号强度或代理延迟会漏掉这种故障。
3. TUN 开启后，确认更新过网络服务。正常情况下 DNS 指向本机 IPv6 回环，UDP 与 TCP 请求由服务绑定到 TUN 转发。回环传输不要求公网 IPv6。若仍指向隧道内地址，检查回环 53 端口是否有冲突、隧道是否就绪和两种协议的自检结果。请保留防泄漏规则。
4. 如果重置集中在重关联之后，先看新连接能否马上恢复。对于延后出现的超时，用关闭时间减连接时长，核对是不是重关联前的旧连接。收到重置包本身无法定位发包设备。若新连接持续失败，再核对[入口和落地的分流](./linux-host-guide.md#出口探测不一致时如何复核)。
5. 复测覆盖一次睡眠唤醒和原先的故障间隔，同时检查停止 TUN 后是否还原原来的 DNS。只记录次数、时间和是否命中预期出口，不分享原始系统日志。

### macOS（14 / 15 / 26+，不依赖已废弃的 `airport`）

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

- 空载正常但满载延迟飙升到秒级、`RPM < 300` 即为严重上行 Bufferbloat（`300–400` 偏紧，处理见 [第二部分](#二路由器-5ghz-调优)）。
- 切 DFS 后掉回 2.4GHz：`networksetup -setairportpower "$WIFI_DEV" off && sleep 2 && networksetup -setairportpower "$WIFI_DEV" on`，静待 10–15 秒再测。
- 一键串行体检：[`scripts/mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh)。

### Windows 10 / 11（PowerShell，零依赖）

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

## 二、路由器 5GHz 调优

### 1. 安全边界

- **只调无线物理层**：5GHz 干净信道、频宽、OFDMA / MU-MIMO、Wi-Fi 服务优先级、关闭贴脸的光猫同频 Wi-Fi。
- **不碰**：WAN / PPPoE / IPv6 / MAC、SSID 与密码、本机虚拟网卡与路由、系统 DNS；不重启或重置路由器与光猫。
- 只改信道 / 频宽时射频重连 5–10 秒，拨号与公网 IP 不变；改完静待 10–15 秒再复测。

### 2. 信道与频宽决策

| 场景 | 信道 | 频宽 | 说明 |
| :--- | :--- | :--- | :--- |
| 同室近距（RSSI ≥ -55 dBm、SNR ≥ 35 dB）+ Wi-Fi 6/7 + 千兆宽带，`52–64` 无邻居 | `52` DFS | `160 MHz` | 避开拥堵的 `149–161`，协商速率可翻倍；切换后有 60–90 秒 DFS 雷达检测（CAC） |
| 隔墙远距（RSSI < -60 dBm）、频繁雷达避让或 160MHz 邻居重叠 | `36–48`（非 DFS） | `80 MHz` | 抗干扰更稳；Mac 偶发 `-3912` 握手超时时也选它 |
| 扫描到 `-30 ~ -45 dBm` 贴脸同频源 | 先关掉干扰源（多为光猫 Wi-Fi） | — | 常见 MCS 从 7 回升到 11，网关抖动减半 |
| 2.4GHz（IoT / 老设备） | `1 / 6 / 11` | `20 MHz` | 避免跨界信道叠加干扰 |

> [!IMPORTANT]
> - **防回落**：CAC 期间 5GHz 短暂下线，开了「双频合一」的终端会掉到 2.4GHz 且不回漫游，复测前先核验频段，必要时重连。
> - **防静默降级**：部分路由触发雷达避让后，后台仍显示原配置、实际已退回 `149 / 80MHz`，以终端实测信道与 MCS 为准。
> - **空闲跳动不是拥塞**：macOS 空闲 Ping 网关出现 3 ms ↔ 9 ms 周期跳动属省电唤醒，拥塞以绑定物理网卡的满载 RPM 为准。

### 3. Bufferbloat

RPM < 300 且固件支持（OpenWrt / 梅林 / UniFi / pfSense）时启用 **SQM（CAKE / FQ-CoDel）**，整形上限设为实测速率的 85%–90%；非对称宽带只整形上行即可消除「上传时全家卡顿」。无硬件加速的中低端路由**不要**开传统 QoS，会掉速。

### 4. 常见后台路径

| 品牌（默认地址） | 信道与频宽 | 其他 |
| :--- | :--- | :--- |
| 腾达 `192.168.0.1` | 高级设置 → 无线设置 → 信道与频宽 | 同页开启 OFDMA |
| 小米 / Redmi `192.168.31.1` | 常用设置 → Wi-Fi 设置 | 可关「双频合一」；QoS 智能限速建议关闭 |
| TP-Link / 水星 `tplogin.cn` | 路由设置 → 无线设置 → 5G | 高级功能开启 OFDMA / MU-MIMO |
| 华硕 / 梅林 `router.asus.com` | 无线网络 → 一般设置 → 5 GHz | 专业设置开启 OFDMA、MU-MIMO、波束成形 |
| 运营商光猫 `192.168.1.1` | 仅关闭无线：长按机身 `WLAN` 键 3–5 秒，或后台取消「启用无线网络」 | 先确认无设备连在光猫 SSID；切勿改拨号、桥接或 TR069 |

成品家用路由接口各异且需管理员密码，工具只做「只读诊断 + 网关 OUI 品牌识别 + 路径指引 + 改后复测」，不脚本化写配置；OpenWrt / 梅林等具备 SSH + `uci` 的固件才适合自动化。
