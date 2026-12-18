# Linux 云主机基线与 1C1G 调优排障

> 厂商中立的个人技术笔记，适用 Debian 12 / Ubuntu 24.04。示例均用占位符（`<SERVER_IP>` / `<SSH_PORT>`），严禁提交真实 IP 或凭据；不涉及任何商业推荐或代理配置。

## 一、基线评估与新机验收

### 1. 先归因，再考虑换机

1. **排除本机**：Wi-Fi 未回落 `2.4GHz`、网关 30 包 Ping 抖动 `< 5ms`（见 [wifi-router-guide.md](./wifi-router-guide.md)）。
2. **排除服务端漂移**：已生效 `fq + BBR`、`tcp_fastopen=0`、`tcp_ecn=0`、`nf_conntrack_tcp_loose=1`、`tcp_reordering=3`、`tcp_mtu_probing=2`，默认路由无激进 `initcwnd`（如 `10000`），`resolv.conf` 仅含可达上游（见 [第二部分](#二1c1g-调优与排障踩坑)）。
3. **再看公网**：多时段仍有终点丢包 `> 5%` 或 RTT P95 剧烈抖动，才是路由或机房瓶颈。

### 2. 推荐基线

| 维度 | 建议 | 说明 |
| :--- | :--- | :--- |
| 系统 | `Debian 12` / `Ubuntu 24.04 LTS`（`x86_64`） | 原生支持 `BBR`、`fq`、`systemd`；慎用刚发布的新大版本云镜像（如部分 `Debian 13` 镜像存在 `grub-pc` 缺目标盘符导致升级中断） |
| CPU / 内存 | `>= 1 vCPU` / `>= 1GB` | `<= 1GB`（含 `768MB` 档位）开机必配 `1GB` Swap 或 `512MB` `zram`；`512MB` 易 OOM |
| 磁盘 | `>= 10GB SSD`（顺序写 `>= 150 MB/s`） | 限制 `journald` 体积（`SystemMaxUse=200M`）；持续 `< 100 MB/s` 警惕宿主机存储超售与 I/O 僵死 |
| 网络 | 独立公网 IPv4 | 便于访问控制与 IP 信誉观测；若带公网 IPv6，须同步检查代理出站防泄露策略（见 §二.7） |

### 3. 新机验收（只读、同口径串行）

```bash
cat /etc/os-release | grep PRETTY_NAME; uname -r; nproc; free -h; df -h /
dd if=/dev/zero of=/var/tmp/cp_io_test bs=64k count=2048 conv=fdatasync; rm -f /var/tmp/cp_io_test   # 128MB 顺序写，< 100 MB/s 警惕存储超售
curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s | TTFB: %{time_starttransfer}s\n" "https://speed.cloudflare.com/__down?bytes=25000000"
for ns in 1.1.1.1 8.8.8.8 9.9.9.9; do dig +time=1 +tries=1 @"$ns" example.com A | grep -E "Query time:|status:"; done
mtr -n -r -c 10 <SERVER_IP>   # 早晚各测一次；服务端亦应对电/联/移同靶点分别回测，核验三网是否偏科
```

- **先查条款再验 IP，最后跑大流量测速**：采购前核对退款窗口、流量上限（VPS 常见 24–72h 内 `< 10 GB`，静态 IP / 代理服务可严至 `24h / 500 MB`）、通道扣费及「路由 / GeoIP 不符拒退」免责条款；新购避开代理以防触发人工风控审核，新厂商或异构备机优先短周期（月付）验证稳定性后再考虑长付。
- **IP 纯净度与原生归属核验**：开通后先用看板只读核验多源 GeoIP 一致性、RIR/ASN 原生归属、IP 类型标签与 5 源 DNSBL。警惕**跨区广播 IP**（易致应用商店锁区或偶发跨区 GeoIP 漂移）以及名不副实的「静态住宅 / 家宽」标签（可能实为跨洲广播段、`DCH`/`Proxy` 污标且高延迟、无自助换 IP）。
- **同口径横向对照**：多台主机横评须在本机绑定物理网卡（如 macOS `en0`）绕开 TUN、全串行零并发实测直连 ICMP / TCP-443 与单线程国际吞吐；采用「入口 → 落地」解耦架构时，同步在入口机实测到落地机的单跳延迟（同城宜 `1–2 ms`），并用长周期（百小时级）低频观测暴露偶发丢包或宿主机僵死。
- 严禁高频探测脚本反复请求外部网站。

### 4. 架构解耦、异构容灾与升级投入产出比

1. **线路与身份彻底解耦**：不要指望单台主机同时满足「晚高峰高速零丢包」与「风控敏感服务（如 AI 平台、账号验证域）洁净零漂移」。住宅 / 双 ISP 段主机直连回国常在晚高峰突发高丢包且带宽受限；更稳且综合成本更低的方案是**高质回国优化入口机负责常规大流量直出 + 同城加密隧道（~1–2 ms）将风控敏感域固定转发至洁净原生 / 双 ISP 落地机**。入口与落地尽量同城部署（跨城数百公里会白增 `10 ms+` 往返），落地机只做同城出口、不承担回国直连。
2. **异构热备共用同一落地，禁开客户端自动 Fallback**：高可用场景下，备选入口应满足**不同厂商、不同上游优化线路（如不同运营商精品回程组合）、不同机房**，并通过同等丢包验收后**共用同一台同城落地机**——手动切入口时敏感服务出口 IP 保持不变。**严禁在客户端开启自动 Fallback / 负载均衡**，避免连接在多 ASN 入口间无感横跳，或落地异常时静默回退机房直出触发风控。
3. **升级投入产出比**：链路已达「晚高峰零丢包 + 单线程吞吐充足 + 落地 IP 信誉一致」时，为追更低绝对延迟加节点边际收益很低；上传或同步时全网卡顿多为家用路由器 Bufferbloat，在路由器上行启用 **SQM / CAKE**（限速至实测上行 85%–90%），收益往往大于换主机。

## 二、1C1G 调优与排障踩坑

### 1. 内核与 DNS

| 坑 | 根因 | 解法 |
| :--- | :--- | :--- |
| 写了 `99-vps-tuning.conf`，`tcp_fastopen` / `nf_conntrack_tcp_loose` / 缓冲上限仍被覆盖 | 镜像预置字典序更晚的 `999-*.conf` 或 `zz-*.conf`（如云商预设 `zz-*-tcp.conf`）静默覆盖（常见破坏项：`tcp_fastopen=3`、`nf_conntrack_tcp_loose=0`、`tcp_reordering=300`、1C1G 下 `64MB` 缓冲、`tcp_synack_retries=2`、`tcp_no_metrics_save=0`） | 整文件备份并移除/禁用冲突的 `999-*.conf` / `zz-*.conf`，用 [`sysctl-bbr-tuning.conf`](./sysctl-bbr-tuning.conf) 覆盖 `99-vps-tuning.conf` 后执行 `sysctl --system` 并逐项复核运行值 |
| 公网 `mtr` 零丢包，但 TCP 重传率 > 2%、乱序 > 30%、频繁超时断流且偶发降速到几十 KB/s | 镜像预置 `/etc/network/if-up.d/50-set-initcwnd` 等脚本把默认路由强设为 `initcwnd 10000 initrwnd 10000`，新连接首 RTT 突发灌爆跨洋路由与网关缓冲，触发尾丢包后 `cwnd` 塌缩至 `4` 并被 `tcp_metrics` 缓存 | `ip -4 route show default` 核验；移走/禁用 `if-up.d` 脚本，执行 `ip -4 route replace default via <GW> dev <DEV> proto static` 去除 `initcwnd/initrwnd`，再 `ip tcp_metrics flush` 清空污染缓存 |
| UFW 开启后业务端口（如 443）持续丢包断流，`iptables` 显示 `ctstate INVALID` 计数飙升 | `nf_conntrack_tcp_loose=0` 叠加 UFW 的 `ctstate INVALID -> DROP`，跨洋乱序、重传或 NAT 抖动下的正常 `ACK`/`ACK PSH` 被直接丢弃 | 设为 `net.netfilter.nf_conntrack_tcp_loose = 1` 并重载 `sysctl --system`，验证 `iptables -L ufw-before-input -n -v` 的 `INVALID` 增量为 0 |
| 手机热点（蜂窝网络）或 PPPoE 下频繁卡死 10–30 秒、SSH 卡在 `expecting SSH2_MSG_KEX_ECDH_REPLY` | 接入链路存在 1400B/1492B PMTU 黑洞且丢弃 ICMP `Fragmentation Needed`；`tcp_mtu_probing=1` 需等多次 RTO 超时才降 MSS | `ping -D -s 1372` 与 `-s 1400` 定位路径 MTU；服务端设 `net.ipv4.tcp_mtu_probing = 2` 主动探测；蜂窝/PPPoE 场景下客户端 TUN MTU 可调至 `1360`–`1400` |
| Xray 日志海量 `features/dns: empty response` | Xray `dns.servers` 写了 `1.1.1.1`，同时 `routing.rules` 又把 `1.1.1.1/32` 分流给上游中转出站（如 UDP 隧道），导致内核 DNS 多绕一跳；另注意 Xray 不支持 `udp+local://` 前缀（会被误当作域名报 `record not found`） | 将 `dns.servers` 改为 `["localhost", "8.8.8.8"]`（直走已加固的 `/etc/resolv.conf` 且避开分流环绕），并用 `xray run -test -c` 校验后重载 |
| 重启后主网卡不再是 `fq` | 网卡早于 `sysctl` 初始化 | [`vps-fq-persist.sh`](../scripts/vps-fq-persist.sh)：热切 + `vps-fq-qdisc.service` 开机复位（按 `dev` 关键字解析网卡，不内联 `awk $5`） |
| 解析随机白等 1–2 秒 | `resolv.conf` 混入被屏蔽的上游且启用 `rotate` | [`vps-dns-harden.sh`](../scripts/vps-dns-harden.sh)：3/3 探测通过才保留（最多 3 个），**永不写 `rotate`**，全失败不改动 |
| `127.0.0.53` 报 `SERVFAIL`，直连 `1.1.1.1` 却正常 | Netplan 预置了机房不可达的上游（如 `1.0.0.1` UDP/53 超时），`systemd-resolved` 降级至 TCP 后卡死 | 先逐个 `dig` 实测上游，仅将全通节点写入 Netplan（`chmod 600`）与 `/etc/systemd/resolved.conf.d/*.conf`（`DNS=` / `FallbackDNS=` / `DNSSEC=no`），`netplan apply && systemctl restart systemd-resolved` |

### 2. 瘦身与稳定性

- **`apt` 占锁与 `grub-pc` 缺盘符**：统一 `apt-get -o DPkg::Lock::Timeout=180 …`，切勿 `kill -9 dpkg`。若新镜像（如部分 `Debian 13`）升级 `grub-pc` 时因 debconf 缺少引导盘符中断，先用 `lsblk -no PKNAME "$(findmnt -no SOURCE /)"` 查真实根磁盘（如 `vda` / `sda`），再 `dpkg-reconfigure grub-pc` 选中对应 `/dev/<DISK>` 后执行 `dpkg --configure -a`。
- **磁盘 / 内存吃紧**：不用 Snap 就卸载 `snapd`；`/etc/systemd/journald.conf.d/limit.conf` 写 `SystemMaxUse=200M` 后重启 `systemd-journald`；`<= 1GB`（含 `768MB` 档位）开机必配 `1GB` Swap 或 `512MB` `zram`（`vm.swappiness = 10`）；装 `vnstat` 做零开销月度流量统计。
- **SQLite WAL 备份**：不要直接 `cp` 主库，用 `sqlite3 app.db ".backup '/root/backup/app.db'"`；回滚前先停服务并删除 `-wal` / `-shm`。

### 3. 防火墙与 SSH

- **先查云商外层防火墙再改端口**：部分云主机在控制台外层强制启用安全组/防火墙（默认仅放行 `22` / `443` 等端口）。修改 SSH 端口或新增面板/业务端口前，**须先在云商面板放行目标端口**，并在主机内同步放行 UFW、另开新终端实测新端口可连后再关闭旧会话或收回 `22`。
- **UFW 不断线顺序**（严禁远程 `ufw reset`）：
  ```bash
  ufw allow <SSH_PORT>/tcp && ufw default deny incoming && ufw default allow outgoing
  ufw --force enable && ufw reload && ufw status numbered
  ```
- **SSH 加固**：另开终端验证公钥登录后，写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf`（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`），`sshd -t && systemctl reload ssh`；Fail2ban 守护实际端口（`backend = systemd`、`bantime = 1h`、`maxretry = 5`）。

### 4. 后台 `Online` 但全端口超时（假死）

- **定界**：从同区域另一台主机同时测网关（`.1`）与目标机——网关正常而目标 100% 丢包，即为单机假死或单 IP 黑洞。重启后 `journalctl -b -1` 无 OOM 且日志戛然而止，多为宿主机抖动、虚拟网卡僵死或宿主机 VirtIO 磁盘 I/O 硬卡死（常伴随后台面板转圈及日常顺序写 `< 100 MB/s` 的超售慢盘特征）。
- **加固**：[`vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh) 写入 `hung_task_timeout_secs=60` + `hung_task_panic=1` + `panic=5`（D 状态满 60 秒纯内核态重启，**勿设 10 秒等过激阈值**），并安装 5 分钟一次的 `vps-net-watchdog.timer`：开机 10 分钟保护、网关与 `1.1.1.1` 双目标、连续 3 次失联才重启、6 小时防循环冷却。宿主机级 VirtIO 存储僵死、硬宕或单 IP 黑洞超出 guest 自愈能力，仍需控制台硬重启、手动切换异构热备或迁离超售宿主机。

### 5. 排障决策表

| 现象 | 先查 | 命令 |
| :--- | :--- | :--- |
| 只有某台电脑慢 | 本机 Wi-Fi | [`mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh) / [wifi-router-guide.md](./wifi-router-guide.md) |
| 公网低丢包但业务频繁断流、高重传/高乱序 | 镜像 `initcwnd`、UFW `INVALID` 丢包与 `999-*.conf` / `zz-*.conf` 覆写 | `ip route show default`、`iptables -L ufw-before-input -n -v`、`sysctl net.netfilter.nf_conntrack_tcp_loose net.ipv4.tcp_reordering net.core.rmem_max`、`nstat -az TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts TcpExtTCPAbortOnTimeout` |
| 热点/PPPoE 下小包能通但传数据或 SSH 握手卡死 | PMTU 黑洞 | 本机 `ping -D -s 1372 <IP>` vs `-s 1400 <IP>`；服务端确认 `net.ipv4.tcp_mtu_probing = 2` |
| 手机空闲后旧连接卡住，新连接仍能打开网页 | 在同一接入网区分空闲失效、VPN 退出和网络切换 | [检查实际入口的空闲 TCP 计时器并复测](#8-手机端空闲断流与-tcp-保活) |
| 新建连接偶发 1–3 秒卡顿 | `sysctl` 与 DNS | `sysctl net.ipv4.tcp_fastopen`，检查 `/etc/resolv.conf` 及服务端日志 `features/dns` |
| 吞吐上不去但延迟平稳 | 队列与拥塞算法 | `tc qdisc show` 确认 `fq` + `bbr`；`ss -tin` 查 `cwnd` 与 `rcv_ooopack` |
| 晚高峰多终端同时变慢 | 公网路由 | 双向 `mtr -n -r -c 10 <IP>` |
| 偶发服务重启或 SSH 无响应 | OOM / 磁盘满 / 宿主机存储 I/O 卡死 | `dmesg -T \| grep -i oom`、`df -h`、`free -h`、轻量顺序写基准 |
| 改完 SSH 端口后直接失联，后台重启仍超时 | 云商控制台外层强制防火墙/安全组仅放行默认端口（如 `22` / `443`） | 登录云商面板放行 `<SSH_PORT>`，必要时通过 VNC 回退 `sshd` 端口并重测 |
| `apt-get upgrade` 在 `grub-pc` 阶段缺盘符报错 | 云镜像 debconf 的 `grub-pc/install_devices` 未绑定当前根块设备（新大版本镜像高发） | `lsblk -no PKNAME "$(findmnt -no SOURCE /)"` 查真实根盘，`dpkg-reconfigure grub-pc` 选中 `/dev/<DISK>` 后 `dpkg --configure -a` |
| TCP 端口通但 TLS/Reality 握手即 `EOF` | 服务端系统 DNS `SERVFAIL` 导致回落目标解析失败 | 机内 `nslookup <TARGET_HOST>`、外网 `openssl s_client -connect <SERVER_IP>:<PORT> -servername <TARGET_HOST>` |
| 某类客户端（如 Shadowrocket）开代理后国内外全断、无延迟 | 订阅反代透传 `127.0.0.1` 时未带真实 `Host`，下发了 `@localhost:<PORT>` | `curl -s -A "Shadowrocket/2.2.50" <SUB_URL> \| base64 -d` 核验服务器地址非 `localhost`/`127.0.0.1` |
| TCP 通但 `CONNECT` 超时 / `REALITY authentication failed` / 端口有包但流量计数为 0 | Reality 抗量子握手两端不一致：服务端 Xray `>= v26.9.8` 要求 `X25519MLKEM768`，低于它的 Xray 又无法接受 MLKEM；新版 3x-ui 订阅默认下发 `support-x25519mlkem768: true` | **先对齐再动手**：读面板 Xray 版本 + `curl -s -A "clash.meta" <SUB_URL> \| grep -c support-x25519mlkem768`。订阅已开 MLKEM（Clearpath 内置 Mihomo 支持）→ 服务端保持 / 升级到 `>= v26.9.8`，**勿单独降级 Xray**；仅当必须兼容旧客户端才降级，且同步关闭订阅的 MLKEM。Clearpath「主机体检 · Reality 抗量子握手两端对齐」会自动比对 |
| 主站出口一致，但登录 / 人机验证 / 身份风控域名走不同出口（漏分流、频繁触发二次验证） | 「入口机服务端分流 → 落地出站」架构下，客户端已把流量送入同一入口节点，但入口机 Xray 规则只配了 `geosite:anthropic`，未覆盖第三方验证域，导致其掉入入口机默认直出 | **先定界再改源头**：先用本机内核 `trace_route` 确认域名均命中同一入口节点；再检查入口机 `/usr/local/x-ui/bin/config.json` 指向落地出站的 `domain` 规则，补齐第三方验证域（`anthropic.auth0.com`、`hcaptcha.com`、`challenges.cloudflare.com`、`withpersona.com`、`yoti.com`）与附属生态域，改完做主站/验证域/普通流量对照验证 |
| 看板报「面板管理接口失联 / 面板登录失败（HTTP 403）」，但 SSH 与节点流量均正常 | `3x-ui >= 3.12` 对 `/login` 表单启用 CSRF 校验，仅传面板账密会被拒，接入清单缺少 Bearer `apiToken` | 先在目标机执行 `/usr/local/x-ui/x-ui setting -getApiToken` 签发管理员 Token，用 `curl -H "Authorization: Bearer <TOKEN>" http://<SERVER_IP>:<PANEL_PORT>/<BASE_PATH>/panel/api/server/status` 验 `200`，再通过 `cockpit-handoff.sh` 连同 `apiToken` 投递；严禁跳过 Token 仅传账密接入 |
| 客户端已关 `ipv6: false`，切换到带公网 IPv6 的新 VPS 后仍报「IPv6 泄露」（返回的是 VPS 自身 IPv6） | Fake-IP 把纯 `AAAA` 探针域（如 `api6.ipify.org`）交给服务端解析；Xray `direct` 出站若设为 `UseIPv4`，在目标无 `A` 记录时仍会回退 VPS 的 IPv6 出站 | 将入口机 `xrayTemplateConfig` 中 `freedom`（`direct`）出站的 `domainStrategy` 从 `UseIPv4` 改为 **`ForceIPv4`**（严格禁止代理出站回退 IPv6，不影响主机系统自身 IPv6），重启 `x-ui` 后复测防泄露 |

### 6. 频繁断流 3 分钟快速定界清单（实战精华）

按「先查主机内核与防火墙 → 再查链路 PMTU → 再查应用 DNS 与中转 → 最后查公网回程」顺序，避免误判为线路故障而盲目换机：

1. **查路由初始窗口**：`ip -4 route show default` 不应出现 `initcwnd 10000` 等离谱值；同步查 `/etc/network/if-up.d/`，移除后 `ip route replace` + `ip tcp_metrics flush`。
2. **查 UFW `INVALID` 静默丢包**：`iptables -L ufw-before-input -n -v` 若 `ctstate INVALID DROP` 达数万包且 `dmesg` 在业务端口持续丢 `ACK`/`ACK PSH`，立即确认 `nf_conntrack_tcp_loose=1`。
3. **查 `sysctl` 字典序覆写**：`ls /etc/sysctl.d/` 警惕镜像自带的 `999-*.conf` 或 `zz-*.conf`（如云商预设 `zz-*-tcp.conf` 会晚于 `99-*.conf` 加载并覆盖 `tcp_wmem`/`tcp_fastopen`）；备份移除冲突文件后 `sysctl --system && ip tcp_metrics flush`，再用 `nstat -az TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts TcpExtTCPAbortOnTimeout TcpExtPruneCalled` 与 `ss -tin`（看 `cwnd`、`reordering`、`rcv_ooopack`）量化前后对比。
4. **查路径 MTU 黑洞**：macOS 绑定物理网卡，用 IPv4 `ping -D -s 1372` / `-s 1400` / `-s 1472` 对比目标与对照地址。先核对接口 MTU，普通 IPv4 回显包还要加 28 字节头部。若本机报 `Message too long`，该包没有上路，不能据此判定手机路径丢包。服务端核对 `tcp_mtu_probing`。
5. **查应用层 DNS 与超时**：核查代理内核日志是否有大量 `features/dns: empty response`（避免内部 DNS 地址撞上中转分流规则），并确保 `tcpUserTimeout` 留足跨洋抖动余量（如 `30000`–`35000ms`）。
6. **查公网与中转对照**：服务端对三网 DNS 跑 `mtr -n -r -c 10`，若有落地机则对比直出与中转段的重传率与 `INVALID` 丢包，快速锁定问题节点。

### 7. 订阅反代、元数据完备与客户端验收（双 UA 必测）

- **服务端反代与源头防 DNS 泄露**：将面板订阅监听收口至 `127.0.0.1:2097`，在公网 `:2096` 前置轻量透明代理（仅向 Clash/Mihomo YAML 响应注入 `unified-delay: true`、`dns` + `sniffer`，并为 `proxy-groups` 中未指定测速地址的策略组补全 `url: http://www.gstatic.com/generate_204`；Shadowrocket/v2rayN base64 原样透传）。反代转发时注意清空面板 `subDomain` 校验（或透传匹配的 `Host` 头防 `403`），并在返回前将解码后的 `@localhost:` / `@127.0.0.1:` 兜底替换为 `@<SERVER_IP>:`。
  - **为何源头必补 `unified-delay: true` + `http://` 测速 URL**：美西直连（单程 RTT ~165 ms）叠加 `VLESS + Reality（MLKEM768）+ xtls-rprx-vision` 时，若客户端未启用统一延迟或默认用 `https://` 测速，会把 TCP + Reality + 目标站 TLS + HTTP 整套冷启动（4–5 个 RTT）全计入延迟，导致面板虚高到 `800–1200 ms`（而复用连接下的真实 RTT 仅 ~170 ms）。订阅源头统一注入后，遵循配置的 Mihomo 客户端可直接对齐真实 RTT；若移动端 FlClash 等客户端开启了全局测速覆写，需在客户端将测速链接同步改为 `http://www.gstatic.com/generate_204` 并开启「统一延迟」。
- **3x-ui 多表订阅出厂必配（避免导入后显示裸 IP 或无流量进度条）**：
  1. `subTitle`：设置易读订阅名称，驱动响应头 `Profile-Title`（base64）与 `Content-Disposition`。
  2. `remarkTemplate`：设为 `{{INBOUND}} · Reality` 等干净模板，避免节点名被拼接 `-Shared|📊` 尾巴。
  3. **流量配额与月重置**：新版 3x-ui 响应头 `Subscription-Userinfo` 读取 `client_traffics` 表——必须同步写入 `clients.total_gb`、`inbounds.total/traffic_reset/traffic_reset_day` 与 `client_traffics` 记录，确保 `total > 0`。
  4. **分流规则**：启用 `subClashEnableRouting=true`、`subClashRemoteDNS=true` 与完整 `subClashRules`（首条放行 `<SERVER_IP>/32` 直连防环，Fake-IP 下 `GEOIP` 须带 `,no-resolve`）。
  5. **面板 API Token（看板接入必带）**：`3x-ui >= 3.12` 的 `/login` 开启 CSRF 防护（非浏览器表单返回 `403`）；接入 Clearpath 看板前必须先执行 `/usr/local/x-ui/x-ui setting -getApiToken` 签发 Token，并用 `Authorization: Bearer <TOKEN>` 实测 `/panel/api/server/status` 返回 `200` 后再连同 `apiToken` 投递 `cockpit-handoff.sh`，避免接入即误报「面板管理接口失联」。
  6. **直出出站强制 `ForceIPv4`**：带公网 IPv6 的 VPS 在 `xrayTemplateConfig` 的 `direct`（`freedom`）出站必须使用 `domainStrategy: "ForceIPv4"` 而非 `UseIPv4`（`UseIPv4` 对纯 `AAAA` 域名会回退服务端 IPv6，触发「IPv6 泄露」告警并造成机房 `/64` 双栈出口分裂）。
- **上线前响应头 + 双 UA 验收**：
  ```bash
  curl -sI -A "clash.meta" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | grep -iE "^(Profile-Title|Content-Disposition|Subscription-Userinfo):"
  curl -s -A "clash-verge/2.0" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | grep -E "server:|port:"
  curl -s -A "Shadowrocket/2.2.50" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | base64 -d
  ```
- **客户端避坑**：Windows Clash Verge 勿同时开启「系统代理」与「TUN 虚拟网卡」，日常用「规则」模式；订阅若含 `support-x25519mlkem768: true`，客户端内核与服务端 Xray（`>= v26.9.8`）都必须支持，升级或降级任一端前先核对另一端；采用入口 + 落地解耦架构时，客户端**禁开自动 Fallback / 负载均衡**（改用手动切入口，避免风控敏感会话跨 ASN 横跳或落地故障时静默回退机房直出）。
- **服务端分流覆盖第三方验证域（单改订阅无法解决）**：采用「客户端 → 入口机（Xray 服务端路由）→ 落地机」解耦架构时，订阅的 `subClashRules` 仅控制客户端是否将流量送进入口机；是否经落地机出站由入口机 `xrayTemplateConfig` 的 `routing.rules` 决定。`geosite:anthropic` 仅含自有域，须显式补齐 `domain:anthropic.auth0.com`、`domain:hcaptcha.com`、`domain:challenges.cloudflare.com`、`domain:withpersona.com`、`domain:yoti.com`（精准匹配验证子域，避免误拖 `auth0.com` / `cloudflare.com` 全域）及附属生态域（如 `domain:antspace.dev`、`domain:claude.app`、`domain:claudestudio.com` 等），并同步写入 `subClashRules`（置于 `GEOSITE,CN` / `GEOIP,CN` 之前）作为客户端兜底。修改 `/etc/x-ui/x-ui.db` 前先 `sqlite3 ".backup"` 热备，并将合并后的临时配置通过 `xray run -test -c` 预校验后再重启 `x-ui`；验收时在入口机启临时 `127.0.0.1` SOCKS 沙箱，确认主站与 5 个验证域均经落地出站且返回落地出口 IP，而普通对照域（如 `www.cloudflare.com`）仍由入口机直出。

### 8. 手机端空闲断流与 TCP 保活

先记下手机系统、FlClash 与内核版本、出站模式、断流时间及时区。固定一个入口，分别在 Wi-Fi 和蜂窝网络测试。桌面测速和主机体检正常，只能说明各自探测的链路当时可用。

| 断流时的现象 | 下一步 |
| :--- | :--- |
| VPN 图标消失或前台服务退出 | 查按需运行、后台限制和系统 VPN 事件 |
| 只在 Wi-Fi 与蜂窝切换后出现 | 检查网络改变后的新连接能否重建。源地址变化后，TCP 保活无法迁移旧连接 |
| 新连接也失败，或仅部分域名失败 | 对齐手机错误时间，分别核对 DNS、握手、客户端覆写和服务端分流。订阅能下载不代表手机实际应用了其中的设置 |
| 同一网络空闲后旧连接挂起，新建连接正常 | 记录空闲时长，检查入站套接字，验证中间设备回收空闲连接的假设 |

**先查连接。** 看板的 `tcp_keepalive_time` 只代表[内核默认值](https://docs.kernel.org/networking/ip-sysctl.html#tcp-variables)，须应用启用 `SO_KEEPALIVE` 才有意义。[Mihomo 文档](https://wiki.metacubex.one/config/general/#tcp-keep-alive)注明 Android 强制禁用 TCP 保活，不能仅凭订阅里的 `keep-alive-idle` 判断手机发了探测包。[Xray 的 TCP 监听实现](https://github.com/XTLS/Xray-core/blob/main/transport/internet/system_listener.go)也可能默认关闭保活。核对实际内核版本和运行状态。

保持一条测试连接空闲至少 60 秒，在 Linux 入口按实际 TCP 监听端口运行[只读脚本](../scripts/vps-tcp-keepalive.sh)。主备分开测，不要粘贴原始连接列表。

```bash
ssh <HOST> 'sh -s -- <TCP_PORT>' < scripts/vps-tcp-keepalive.sh
```

- `idle_60s` 只计收发队列均为空、双向数据均空闲至少 60 秒、没有其他计时器占用的已建立连接。`keepalive` 和 `no_timer` 分别表示[当前可见保活计时器](https://man7.org/linux/man-pages/man8/ss.8.html)和未见计时器。按端口汇总，不能识别具体手机或证明探测已获应答。
- `excluded` 表示活跃、有排队数据或有其他计时器的连接，`unknown` 表示信息不全。`idle_60s=0` 时没有可判读样本。查询失败时脚本返回非零状态。多次观察再判断。

**单变量验证。** 仅当症状与空闲相关且多次未见保活时，保留备用入口作对照。先用 SQLite 在线备份并保护备份权限，记录原值。对 TCP 主入站，可在管理端将以下两个示例字段合并进 `streamSettings.sockopt`，保留已有选项。在隔离环境用同版本 Xray 做配置校验和握手验证，安排可短暂重连的时段生效。

```json
{ "tcpKeepAliveIdle": 45, "tcpKeepAliveInterval": 15 }
```

45 秒是空闲到首次探测的时间，15 秒是未获应答时的重试间隔。频繁探测会增加流量和耗电，按实测空闲失效时间调整。不要同时改 MTU、DNS 或全局超时。

**验收与回滚。** 确认主备均能新建连接。主入口用新连接重复采样，随后让同一条 TLS 连接空闲超过两个探测周期，再发请求并确认没有自动重连。测试目标本身应支持足够长的空闲时间。在原手机复测锁屏唤醒、同网空闲和切网后的新连接，比较调整前后同条件的失败次数。若握手异常、耗电明显增加或复测无收益，恢复该入站原字段并重载复核，避免整库回退覆盖其他变更。
