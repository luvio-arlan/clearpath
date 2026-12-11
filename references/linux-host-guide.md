# Linux 云主机基线与 1C1G 调优排障

> 厂商中立的个人技术笔记，适用 Debian 12 / Ubuntu 24.04。示例均用占位符（`<SERVER_IP>` / `<SSH_PORT>`），严禁提交真实 IP 或凭据；不涉及任何商业推荐或代理配置。

## 一、基线评估与新机验收

### 1. 先归因，再考虑换机

1. **排除本机**：Wi-Fi 未回落 `2.4GHz`、网关 30 包 Ping 抖动 `< 5ms`（见 [wifi-router-guide.md](./wifi-router-guide.md)）。
2. **排除服务端漂移**：已生效 `fq + BBR`、`tcp_fastopen=0`、`tcp_ecn=0`，`resolv.conf` 仅含可达上游（见 [第二部分](#二1c1g-调优与排障踩坑)）。
3. **再看公网**：多时段仍有终点丢包 `> 5%` 或 RTT P95 剧烈抖动，才是路由或机房瓶颈。

### 2. 推荐基线

| 维度 | 建议 | 说明 |
| :--- | :--- | :--- |
| 系统 | `Debian 12` / `Ubuntu 24.04 LTS`（`x86_64`） | 原生支持 `BBR`、`fq`、`systemd` |
| CPU / 内存 | `>= 1 vCPU` / `>= 1GB` | 512MB 易 OOM；1GB 配 512MB `zram` 或 1GB Swap |
| 磁盘 | `>= 10GB SSD` | 限制 `journald` 体积（`SystemMaxUse=200M`） |
| 网络 | 独立公网 IPv4 | 便于访问控制与 IP 信誉观测 |

### 3. 新机验收（只读）

```bash
cat /etc/os-release | grep PRETTY_NAME; uname -r; nproc; free -h; df -h /
curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s | TTFB: %{time_starttransfer}s\n" "https://speed.cloudflare.com/__down?bytes=25000000"
for ns in 1.1.1.1 8.8.8.8 9.9.9.9; do dig +time=1 +tries=1 @"$ns" example.com A | grep -E "Query time:|status:"; done
mtr -n -r -c 10 <SERVER_IP>   # 早晚各测一次，以终点跳丢包与 StDev 为准
```

- **先验 IP，再压测**：开通后先用看板只读核验多源 GeoIP 一致性与 DNSBL（如前任滥用残留），再投入配置或大流量测速；部分服务商退款窗口限制流量（常见 72 小时内 `< 10 GB`），采购前请核对其退款与免责条款。
- 严禁高频探测脚本反复请求外部网站。

### 4. 升级的投入产出比

1. 链路已达「零丢包 + BBR 吞吐充足 + IP 信誉一致」时，为更低绝对延迟加节点边际收益很低。
2. 需要容灾时，备机应满足**不同厂商、不同上游 ASN、不同机房**，并通过同等的丢包与 IP 信誉验收。
3. 上传或同步时全网卡顿多为家用路由器 Bufferbloat：在路由器上行启用 **SQM / CAKE**（限速至实测上行 85%–90%），收益往往大于换主机。

## 二、1C1G 调优与排障踩坑

### 1. 内核与 DNS

| 坑 | 根因 | 解法 |
| :--- | :--- | :--- |
| 写了 `99-vps-tuning.conf`，`tcp_fastopen` 仍为 `3` | 镜像预置字典序更晚的 `999-sysctl.conf` 静默覆盖 | `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.conf /etc/sysctl.d/` 注释冲突项，`sysctl --system` 后复核运行值 |
| 重启后主网卡不再是 `fq` | 网卡早于 `sysctl` 初始化 | [`vps-fq-persist.sh`](../scripts/vps-fq-persist.sh)：热切 + `vps-fq-qdisc.service` 开机复位（按 `dev` 关键字解析网卡，不内联 `awk $5`） |
| 解析随机白等 1–2 秒 | `resolv.conf` 混入被屏蔽的上游且启用 `rotate` | [`vps-dns-harden.sh`](../scripts/vps-dns-harden.sh)：3/3 探测通过才保留（最多 3 个），**永不写 `rotate`**，全失败不改动 |
| `127.0.0.53` 报 `SERVFAIL`，直连 `1.1.1.1` 却正常 | Netplan 预置了机房不可达的上游（如 `1.0.0.1` UDP/53 超时），`systemd-resolved` 降级至 TCP 后卡死 | 先逐个 `dig` 实测上游，仅将全通节点写入 Netplan（`chmod 600`）与 `/etc/systemd/resolved.conf.d/*.conf`（`DNS=` / `FallbackDNS=` / `DNSSEC=no`），`netplan apply && systemctl restart systemd-resolved` |

### 2. 瘦身与稳定性

- **`apt` 占锁**：统一 `apt-get -o DPkg::Lock::Timeout=180 …`，切勿 `kill -9 dpkg`。
- **磁盘 / 内存吃紧**：不用 Snap 就卸载 `snapd`；`/etc/systemd/journald.conf.d/limit.conf` 写 `SystemMaxUse=200M` 后重启 `systemd-journald`；配 512MB `zram` 或 1GB Swap（`vm.swappiness = 10`）；装 `vnstat` 做零开销月度流量统计。
- **SQLite WAL 备份**：不要直接 `cp` 主库，用 `sqlite3 app.db ".backup '/root/backup/app.db'"`；回滚前先停服务并删除 `-wal` / `-shm`。

### 3. 防火墙与 SSH

- **UFW 不断线顺序**（严禁远程 `ufw reset`）：
  ```bash
  ufw allow <SSH_PORT>/tcp && ufw default deny incoming && ufw default allow outgoing
  ufw --force enable && ufw reload && ufw status numbered
  ```
- **SSH 加固**：另开终端验证公钥登录后，写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf`（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`），`sshd -t && systemctl reload ssh`；Fail2ban 守护实际端口（`backend = systemd`、`bantime = 1h`、`maxretry = 5`）。

### 4. 后台 `Online` 但全端口超时（假死）

- **定界**：从同区域另一台主机同时测网关（`.1`）与目标机——网关正常而目标 100% 丢包，即为单机假死或单 IP 黑洞。重启后 `journalctl -b -1` 无 OOM 且日志戛然而止，多为宿主机抖动或虚拟网卡僵死。
- **加固**：[`vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh) 写入 `hung_task_timeout_secs=60` + `hung_task_panic=1` + `panic=5`（D 状态满 60 秒纯内核态重启，**勿设 10 秒等过激阈值**），并安装 5 分钟一次的 `vps-net-watchdog.timer`：开机 10 分钟保护、网关与 `1.1.1.1` 双目标、连续 3 次失联才重启、6 小时防循环冷却。宿主机硬宕或单 IP 黑洞仍需后台重启或冗余备机。

### 5. 排障决策表

| 现象 | 先查 | 命令 |
| :--- | :--- | :--- |
| 只有某台电脑慢 | 本机 Wi-Fi | [`mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh) / [wifi-router-guide.md](./wifi-router-guide.md) |
| 新建连接偶发 1–3 秒卡顿 | `sysctl` 与 DNS | `sysctl net.ipv4.tcp_fastopen`，检查 `/etc/resolv.conf` |
| 吞吐上不去但延迟平稳 | 队列与拥塞算法 | `tc qdisc show` 确认 `fq` + `bbr` |
| 晚高峰多终端同时变慢 | 公网路由 | 双向 `mtr -n -r -c 10 <IP>` |
| 偶发服务重启或 SSH 无响应 | OOM / 磁盘满 | `dmesg -T \| grep -i oom`、`df -h`、`free -h` |
| TCP 端口通但 TLS/Reality 握手即 `EOF` | 服务端系统 DNS `SERVFAIL` 导致回落目标解析失败 | 机内 `nslookup <TARGET_HOST>`、外网 `openssl s_client -connect <SERVER_IP>:<PORT> -servername <TARGET_HOST>` |
| 某类客户端（如 Shadowrocket）开代理后国内外全断、无延迟 | 订阅反代透传 `127.0.0.1` 时未带真实 `Host`，下发了 `@localhost:<PORT>` | `curl -s -A "Shadowrocket/2.2.50" <SUB_URL> \| base64 -d` 核验服务器地址非 `localhost`/`127.0.0.1` |
| TCP 通但 `CONNECT` 超时 / `REALITY authentication failed` | 服务端 Xray `>= v26.9.8` 强制要求 `X25519MLKEM768`，未启用的客户端（如旧版 Shadowrocket）被静默回落 | 服务端将 Xray 降级至 `< v26.9.8`（如 `v26.3.27`），或全客户端升级并开启 `support-x25519mlkem768: true` |

### 6. 订阅反代与客户端验收（双 UA 必测）

- **服务端反代**：若用适配脚本将非 Clash 请求透传给本机面板订阅端口（`127.0.0.1`），必须显式携带 `Host: <SERVER_IP>:<SUB_PORT>`，并在返回前将解码后的 `@localhost:` / `@127.0.0.1:` 兜底替换为 `@<SERVER_IP>:`。
- **上线前双 UA 验收**：
  ```bash
  curl -s -A "clash-verge/2.0" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | grep -E "server:|port:"
  curl -s -A "Shadowrocket/2.2.50" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | base64 -d
  ```
- **客户端避坑**：Windows Clash Verge 勿同时开启「系统代理」与「TUN 虚拟网卡」，日常用「规则」模式；订阅若含 `support-x25519mlkem768: true` 等新特性，需确保客户端内核已更新。
