# Linux 云主机网络调优与安全加固指南

> 厂商中立的个人工程实践手册，适用 `Debian 12` / `Ubuntu 24.04 LTS`（`x86_64`）。所有示例均用占位符（`<SERVER_IP>` / `<SSH_PORT>`），严禁在公开仓库或日志中出现真实 IP、凭据或商业推荐。

## 一、基线验收与架构解耦

### 1. 先归因，再换机

1. **排除本机 Wi-Fi**：确认未回落 `2.4GHz`、网关 30 包 Ping 抖动 `< 5ms`、绑定物理网卡的满载 `RPM >= 300`（见 [wifi-router-guide.md](./wifi-router-guide.md)）。
2. **排除服务端漂移**：核验 `fq + BBR`、`tcp_fastopen=0`、`tcp_ecn=0`、`nf_conntrack_tcp_loose=1`、`tcp_reordering=3`、`tcp_mtu_probing=2`、`tcp_no_metrics_save=1`，默认路由无激进 `initcwnd`，`/etc/resolv.conf` 仅含可达上游且无 `rotate`。
3. **再判公网瓶颈**：多时段仍有终点丢包 `> 5%` 或 RTT P95 剧烈抖动，才是路由或机房问题。

### 2. 主机基线与只读验收

| 维度 | 推荐基线 | 关键注意 |
| :--- | :--- | :--- |
| 系统 | `Debian 12` / `Ubuntu 24.04 LTS` | 原生支持 `BBR`、`fq`、`systemd`；慎用刚发布的新大版本镜像（部分镜像存在 `grub-pc` 缺目标盘符导致升级中断） |
| CPU / 内存 | `>= 1 vCPU` / `>= 1GB` | `<= 1GB`（含 `768MB` 档）必配 `1GB` Swap 或 `512MB` `zram`；`512MB` 易 OOM |
| 磁盘 | `>= 10GB SSD`（顺序写 `>= 150 MB/s`） | 持续 `< 100 MB/s` 警惕宿主机存储超售与 I/O 僵死；限制 `journald` 为 `200M` |
| 网络 | 独立公网 IPv4 | 便于访问控制与 IP 信誉观测；带公网 IPv6 时须同步锁死代理出站（见 [§四](#四入口--落地与双栈接入规范)） |

新机先查退款窗口、流量上限（常见 24–72h 内 `< 10 GB`）与免责条款，再只读验 IP 多源 GeoIP 一致性、RIR/ASN 原生归属与 DNSBL（警惕跨区广播段与名不副实的「住宅」污标），最后跑同口径串行验收：

```bash
cat /etc/os-release | grep PRETTY_NAME; uname -r; nproc; free -h; df -h /
dd if=/dev/zero of=/var/tmp/cp_io_test bs=64k count=2048 conv=fdatasync; rm -f /var/tmp/cp_io_test
# 多源双向实测真实上下行，避免单 CDN 限速误判或忽略不对称限速
curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s | TTFB: %{time_starttransfer}s\n" "https://speed.cloudflare.com/__down?bytes=25000000"
dd if=/dev/zero bs=1M count=5 2>/dev/null | curl -4 -s -o /dev/null -w "Up: %{speed_upload} B/s\n" -X POST --data-binary @- "https://speed.cloudflare.com/__up"
for ns in 1.1.1.1 1.0.0.1 8.8.8.8 9.9.9.9; do dig +time=1 +tries=1 @"$ns" example.com A | grep -E "Query time:|status:|timed out"; done
mtr -n -r -c 10 <SERVER_IP>   # 早晚各测一次；服务端亦应对三网同靶点分别回测
```

- **同口径对比**：多机横评须在本机绑定物理网卡（如 macOS `en0`）绕开 TUN、全串行零并发实测；严禁部署高频定时脚本反复请求外部站点。

### 3. 架构解耦与异构热备

- **线路与身份解耦**：不要指望单台主机同时满足「晚高峰高速零丢包」与「风控敏感域（AI 平台、账号验证域）洁净零漂移」。更稳且性价比更高的架构是：**优化回国入口机负责常规大流量直出 + 同城加密隧道（~1–2 ms，跨城白增 `10 ms+`）将风控敏感域固定转发至洁净落地机**；落地机只做出口，不承担回国直连。
- **异构热备共用同一落地，禁开自动 Fallback**：备选入口应满足不同厂商、不同上游优化线路与不同机房，共用同一台落地机——手动切入口时敏感服务出口 IP 保持不变。客户端**严禁开启自动 Fallback / 负载均衡**，避免跨 ASN 无感横跳或落地异常时静默回退机房直出触发风控。
- **投入产出比**：链路已达晚高峰零丢包、吞吐充足且落地信誉一致时，为追更低绝对延迟加机器边际收益极低；若上传时全网卡顿，优先在路由器上行开 **SQM / CAKE**（见 [wifi-router-guide.md](./wifi-router-guide.md)）。

## 二、内核网络调优与防重启回退

### 1. 四条幂等基线命令（按顺序执行）

```bash
ssh <host> 'sudo sh -s' < scripts/vps-kernel-tune.sh       # 按内存分级写 sysctl + 预加载模块 + 自检覆写与 initcwnd
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh        # 主网卡热切 fq + 开机持久化（按 dev 关键字解析）
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh        # 3/3 实测可达才保留，禁用 rotate，全失败不改动
ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh   # 假死内核自愈 + 5 分钟断网巡检（6h 防循环冷却）
```

> 静态参考基线见 [`sysctl-bbr-tuning.conf`](./sysctl-bbr-tuning.conf)；生产主机优先跑 `scripts/vps-kernel-tune.sh`，自动适配内存档位、预加载内核模块并立即做冲突自检。

### 2. 按内存分级的参数基准

| 内存档位 | `rmem/wmem_max` & `tcp_rmem/wmem` 上限 | `tcp_mem`（页） | `nf_conntrack_max` | `nf_conntrack hashsize` |
| :--- | :--- | :--- | :--- | :--- |
| `<= 850 MB`（512–768MB） | `16 MB`（`16777216`） | `12288 16384 24576` | `65536` | `16384` |
| `851–1800 MB`（1GB 档） | `16 MB`（`16777216`） | `16384 24576 32768` | `131072` | `32768` |
| `> 1800 MB`（2GB+ 档） | `32 MB`（`33554432`） | `32768 49152 65536` | `262144` | `65536` |

通用核心项（全档位一致）：`default_qdisc=fq`、`tcp_congestion_control=bbr`、`netdev_budget=600`（把每轮软中断预算从内核默认 300 提到 600，配合 `netdev_budget_usecs=8000` 降低高包量下的 `time_squeeze` 丢包）、`netdev_budget_usecs=8000`（修复部分 Ubuntu 镜像默认 `2000` 导致单核 `softnet_stat` `time_squeeze` 飙升）、`tcp_fastopen=0`、`tcp_ecn=0`、`tcp_reordering=3`、`tcp_mtu_probing=2`、`tcp_no_metrics_save=1`、`tcp_slow_start_after_idle=0`、`tcp_notsent_lowat=16384`、`tcp_keepalive_time=120`、`nf_conntrack_tcp_loose=1`、`nf_conntrack_tcp_timeout_established=3600`（替代默认 5 天，快速回收僵尸表项）；默认收发缓冲按档位取 `rmem_default/wmem_default`：`<= 850 MB` 为 `262144`，`1 GB` 及以上为 `524288`（新建 socket 默认窗口翻倍，短连接首包更快进入窗口爬升）；非路由加固开启 `send_redirects=0`、`accept_source_route=0`、`rp_filter=2`、`icmp_ignore_bogus_error_responses=1`、`dmesg_restrict=1`。

### 3. 重启必查的四大静默覆写源

1. **字典序更晚的 `sysctl` 覆盖**：镜像常预置 `999-*.conf` 或 `zz-*.conf`（静默改回 `tcp_fastopen=3`、`nf_conntrack_tcp_loose=0`、`tcp_reordering=300`、`64MB` 缓冲、`tcp_no_metrics_save=0`）。先 `ls /etc/sysctl.d/`，整文件备份移除冲突配置后再 `sysctl --system && ip tcp_metrics flush`。
2. **`initcwnd 10000` 开机回写（两处都要清）**：云镜像可能在 `/etc/network/if-up.d/` **或** `/etc/networkd-dispatcher/routable.d/` 预置 `50-set-initcwnd`，把默认路由强设为 `initcwnd 10000 initrwnd 10000`（首 RTT 灌爆跨洋路由引发尾丢包与 `cwnd` 塌缩）。只删 `if-up.d` 会在重启后被 `networkd-dispatcher` 静默回写——必须两处全删，执行 `ip -4 route replace default via <GW> dev <DEV> proto static && ip tcp_metrics flush`，且**重启后必须复查**。
3. **`nf_conntrack` 模块加载晚于 `sysctl`**：若未在 `/etc/modules-load.d/` 预加载 `nf_conntrack`，开机 `sysctl --system` 会因 `-` 前缀静默跳过 `nf_conntrack_max`，等 UFW 触发加载后内核按小内存默认值初始化为 `5632` / `8192`。使用 `vps-kernel-tune.sh` 即可同步写入 `/etc/modules-load.d/99-vps-tuning.conf` 与 `/etc/modprobe.d/nf_conntrack.conf` 持久化。
4. **不可达 DNS 与 `systemd-resolved`**：静态 `/etc/resolv.conf` 用 `vps-dns-harden.sh`；若 `/etc/resolv.conf` 为符号链接由 `systemd-resolved` 接管（如 `127.0.0.53` 报 `SERVFAIL`），先逐个 `dig` 实测上游，仅把全通节点写入 Netplan（`chmod 600`）与 `/etc/systemd/resolved.conf.d/*.conf`（`DNS=` / `FallbackDNS=` / `DNSSEC=no`），再 `netplan apply && systemctl restart systemd-resolved`。

### 4. 量化验收方法

- **看计数器增量，不看开机累计值**：间隔 5–60 秒跑 `nstat -az TcpOutSegs TcpRetransSegs TcpExtTCPTimeouts TcpExtTCPAbortOnTimeout TcpExtTCPMemoryPressures TcpExtPruneCalled UdpRcvbufErrors`，结合 `ss -uanm` 队列与 `iptables -L ufw-before-input -n -v` 的 `ctstate INVALID` 增量核实（正常应为 `0`）。
- **短传输实测验证 MSS**：启用 `tcp_mtu_probing=2` 时先记录 `tcp_base_mss` 与 `ss -ti` 实际 MSS；如需临时试验 `1200`，须在定时回滚保护下固定线路/文件大小、每轮新建连接串行测至少三次，按中位吞吐与重传增量决策，落在自然波动内则恢复原值。

## 三、系统瘦身、自愈与安全加固

### 1. 瘦身、稳定与系统维护

- **内存与磁盘**：`<= 1GB` 必配 `1GB` `/swapfile` 或 `512MB` `zstd` `zram`（`vm.swappiness=10`）；写入 `/etc/systemd/journald.conf.d/limit.conf`（`SystemMaxUse=200M`）并重启 `systemd-journald`；装 `vnstat` 做零开销月流量统计。
- **停用空载组件**：不用 Snap 卸载 `snapd`；单盘 KVM 核对 `multipath -ll` 为空后停用 `multipathd`；无邮件需求停用 `exim4`（Debian LSB 服务需 `systemctl stop exim4 && update-rc.d exim4 disable && systemctl mask exim4`）；排查并停用含错误键（如 `net.ipv4.default_qdisc`）的云镜像 `tuned` 覆盖。纯落地机若 `x-ui` 零入站，置 `subEnable=false` 关闭无用的 `:2096` 监听。
- **包管理与 SQLite**：`apt-get` 统一加 `-o DPkg::Lock::Timeout=180`，**切勿 `kill -9 dpkg`**；若新镜像升级 `grub-pc` 报缺引导盘符，先用 `lsblk -no PKNAME "$(findmnt -no SOURCE /)"` 查根盘，再 `dpkg-reconfigure grub-pc` 选 `/dev/<DISK>` 后 `dpkg --configure -a`。备份 SQLite WAL 库一律用 `sqlite3 app.db ".backup '/root/backup/app.db'"`，切勿直接 `cp`；回滚前先停服务并删 `-wal` / `-shm`。
- **仅安全补丁自动更新（不自动重启）**：启用 `unattended-upgrades`（若被镜像 mask 先 `systemctl unmask unattended-upgrades`），在 `/etc/apt/apt.conf.d/51clearpath-security-only` 写 `Unattended-Upgrade::Automatic-Reboot "false";`，重大内核更新择维护窗口逐台滚动重启并做重启后持久化复检。

### 2. 后台 `Online` 但全端口超时（假死自愈）

- **定界**：从同区域另一主机同时测目标网关（`.1`）与目标 IP——网关通而目标 100% 丢包即单机假死或单 IP 黑洞；重启后 `journalctl -b -1` 无 OOM 且日志戛然而止，多为虚拟网卡僵死或宿主机 VirtIO 磁盘 I/O 卡死（常伴随顺序写 `< 100 MB/s`）。
- **加固**：所有入口机与落地机均部署 [`vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh)（`hung_task_timeout_secs=60`、`hung_task_panic=1`、`panic=5` + 5 分钟断网巡检、开机 10 分钟保护、网关与 `1.1.1.1` 双目标、连败 3 次才重启、6 小时防循环冷却）。**勿设 `10s` 等过激 `hung_task` 阈值**；宿主机级硬宕仍需控制台硬重启、切异构热备或迁离超售宿主机。

### 3. 防火墙、落地机隔离与 SSH / Fail2ban

- **先查云商外层防火墙再改端口**：修改 SSH 或业务端口前，先确认云商控制台安全组已放行目标端口，机内同步放行并用新终端实测可连后再收回旧端口。
- **UFW 不断线顺序（严禁远程 `ufw reset`）**：
  ```bash
  ufw allow <SSH_PORT>/tcp && ufw default deny incoming && ufw default allow outgoing
  ufw deny out 25/tcp   # 防垃圾邮件污染 IP 信誉
  ufw --force enable && ufw reload && ufw status numbered
  ```
- **落地机最小暴露与纵深防御**：
  - 按协议逐条核对落地业务端口仅对入口机出口 IP 放行（IPv4、IPv6、云防火墙、UFW 逐层检查），管理面板仅监听 `127.0.0.1` 走 SSH `-L` 隧道。入口换址时先加新地址、验证转发成功再删旧地址。
  - **验证端口封闭勿在开 TUN 的本机直接 `nc -z`**（TUN 会本地代接 SYN 造成全端口 `OPEN` 假阳性），必须绑定物理网卡（如 macOS `en0`）或从外部主机实测。
- **SSH 生效策略核验与清理陈旧片段**：
  - 保留当前会话，另开一个禁用复用与密码回退的公钥会话，备份配置并设好定时回滚后再修改，配置 `PasswordAuthentication no`、`KbdInteractiveAuthentication no`、`PermitRootLogin prohibit-password`、`ClientAliveInterval 60`、`ClientAliveCountMax 3`。
  - **不要仅靠字典序 `00-` 压制旧配置**：备份并移除云镜像遗留的 `00-permit-root-password-auth.conf`、`00-*-cloud.conf`、`50-cloud-init.conf`。
  - OpenSSH 多数选项「先读到的生效」，改完必用连接上下文核验实际生效值（有 `Match Host` 时逐个代入复核）：
    ```bash
    read -r peer _ local_ip local_port <<< "$SSH_CONNECTION"
    sshd -t && sshd -T -C "user=root,addr=$peer,host=$peer,laddr=$local_ip,lport=$local_port" |
      grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|pubkeyauthentication|clientaliveinterval) '
    ```
- **Fail2ban 递增封禁（严禁 `mode = aggressive`）**：`sshd` jail 绑定实际 SSH 端口、采用 `backend = systemd` 并保持 **`mode = normal`**，追加 `/etc/fail2ban/jail.d/99-clearpath-increment.local`（`ignoreip = 127.0.0.1/8 ::1 <可信入口IP>`、`bantime.increment = true`、`bantime.factor = 2`、`bantime.maxtime = 1w`），累犯封禁指数升级。**切勿开启 `mode = aggressive`**：该模式会把 Clearpath 看板的周期性 TCP 端口探活（`kex_exchange_identification: Connection closed by remote host`）当成暴力扫描累计封禁，导致客户端出口 IP 或探针 IP 被锁死、SSH 深度体检超时。

## 四、入口 → 落地与双栈接入规范

### 1. 入口机 Xray 四大核心基线

改 `/etc/x-ui/x-ui.db` 前一律先 `sqlite3 ".backup"` 热备，改后用 `xray run -test -c <tmp>` 预检再重启 `x-ui`：

1. **直出锁死 `ForceIPv4`**：`direct`（`freedom`）出站在 `streamSettings.sockopt.domainStrategy` 写 `"ForceIPv4"`（Xray 26.x 现代位置，勿用已废弃的 `settings.domainStrategy`，亦勿用 `UseIPv4`——否则纯 `AAAA` 探针会回退服务端 IPv6 触发泄露告警）。
2. **避免 `features/dns: empty response`**：① 本机未监听 `53` 端口时勿在 `dns.servers` 写 `"localhost"`，亦勿用 Xray 不支持的 `udp+local://`；② `dns.servers` 中的解析器绝不能与指向落地隧道的 IP 路由规则冲突（例如规则已把 `1.1.1.1/32` 送进 `la-hy2` 时，`dns.servers` 应改为实测可达的 `["1.0.0.1", "9.9.9.9", "8.8.8.8"]` + `"queryStrategy": "UseIPv4"`，或置 `dns: null` 走系统 `/etc/resolv.conf`）。
3. **补齐 `fakedns` 与 `metrics`**：入口开启 `sniffing.routeOnly: true` 时，顶层补 `"fakedns": [{"ipPool": "198.18.0.0/15", "poolSize": 65535}]` 并在各活跃入站 `sniffing.destOverride` 加入 `"fakedns"`，防止客户端陈旧 RFC 2544 假地址穿透到落地机被 `ip_is_private` 拒掉；同时补 `"metrics": {"listen": "127.0.0.1:11111", "tag": "metrics_out"}` 消除面板每 2 秒轮询刷屏 `xray metrics unavailable`。
4. **Reality 抗量子握手两端对齐与目标域验通**：Xray `>= v26.9.8` 要求客户端开启 `support-x25519mlkem768`，低于此版本则无法接受 MLKEM。升降级任一端前先核对另一端（Clearpath 主机体检自动比对）；同时避开 Xray `26.12+` 明确提示高风险的常见目标域，换完目标域后务必用真实 VLESS+Reality+MLKEM 端到端握手验通（部分支持 TLS 1.3 + H2 的目标仍会在 Reality 伪造握手下返回 `EOF`）。

### 2. 服务端分流（验证域 + 社交合流全系）

采用「客户端 → 入口机（Xray 路由）→ 落地机」架构时，订阅的 `subClashRules` 仅管客户端是否走入口；是否经落地由入口机 `routing.rules` 决定，且**所有异构热备入口机必须保持完全一致**：

- **独立 AI 平台**：在 `geosite:anthropic` / `geosite:openai` / `geosite:google` 之外，显式补齐精准验证域（`domain:anthropic.auth0.com`、`domain:hcaptcha.com`、`domain:challenges.cloudflare.com`、`domain:withpersona.com`、`domain:yoti.com`）与附属生态域（`domain:antspace.dev`、`domain:claude.app`、`domain:claudestudio.com` 等），避免误拖 `auth0.com` / `cloudflare.com` 全域。
- **社交账号合流 AI（如 Meta Muse）**：`muse.ai`、`meta.ai`、`metaaiusercontent.com` 与 Meta Accounts Center 共用登录态，一旦挑战/支付域（`challenges.cloudflare.com`、`hcaptcha.com`、`stripe.*`）已走落地而主站或账号中心留在入口直出，必触发跨 ASN 分裂。服务端 `domain` 规则加入 `geosite:meta` + 显式兜底 `domain:muse.ai`、`domain:meta.ai`、`domain:metaaiusercontent.com`、`domain:meta.com`，`ip` 规则加入 `geoip:facebook`；客户端 `subClashRules`（置于 `GEOSITE,CN` / `GEOIP,CN` 之前）同步补 `DOMAIN-SUFFIX` 与 `GEOSITE,meta,PROXY`（**切勿**把仅 V2Ray `geoip.dat` 支持的 `GEOIP,facebook` 写入 MMDB 驱动的 Clash 规则）。

### 3. 入口 → 落地隧道与纯 IPv4 落地机 `sing-box`

- **Hysteria2 保活与不对称限速校准**：
  - 入口机 `la-hy2` 必配 `finalmask.quicParams`（`keepAlivePeriod: 15`、`maxIdleTimeout: 60`）、`hysteriaSettings.udpIdleTimeout: 60` 与 `tlsSettings.alpn: ["h3"]`，防 ~30 秒闲置后 QUIC 静默断开造成首节点测速假超时；Xray `26.12+` 已移除 `allowInsecure`，自签落地证书改用 `tlsSettings.pinnedPeerCertSha256` 固定证书 SHA-256 指纹。
  - **先双向实测落地机真实上下行，再设 `force-brutal` 带宽**：部分双 ISP 落地机存在严重不对称限速（例如 TX 上传 `200+ Mbps`，但 RX 下载被硬限在 `45 Mbps`）。若入口机盲目设 `brutalUp: "100 mbps"`，`入口 -> 落地` 方向会直接撞上落地机 RX 限速器引发 50%+ 尾丢包与 `UdpRcvbufErrors`。`brutalUp` 与落地机 `down_mbps` 必须略低于实测 RX 上限（如 `45 Mbps` 限速配 `40 mbps`），`brutalDown` 与落地机 `up_mbps` 按实测 TX 留余量（如 `150 mbps`）。
- **纯 IPv4 落地机 `sing-box 1.12+` 纵深配置**：
  - `dns.strategy: "ipv4_only"`，并在 `direct` 出站与 `route.default_domain_resolver` 同步指定 `strategy: "ipv4_only"`，防止双栈目标报 `cannot assign requested address`。
  - 路由规则除 `sniff`、`protocol: bittorrent -> reject`、`ip_is_private: true -> reject` 外，追加 `network: "tcp", port: [25] -> reject` 及保留网段 `ip_cidr: ["0.0.0.0/8", "100.64.0.0/10", "224.0.0.0/4", "240.0.0.0/4"] -> reject` 做纵深防御。
  - 落地机 `sing-box` 日志偶现 `brunhild.challenges.cloudflare.com: empty result` 属正常（该域名仅发布 AAAA 记录，用于 Turnstile IPv6 探针，在纯 IPv4 落地机返回空结果恰说明隔离生效）。

### 4. 3x-ui 订阅出厂清单、透明反代与双栈防泄露

- **3x-ui 出厂必配**：设 `subTitle` 与干净 `remarkTemplate`（如 `{{INBOUND}}`）；`3x-ui 3.13+` 多入站共享月配额时通过 `client_inbounds` 复用单一客户端并同步 `clients.total_gb`、`inbounds.total/traffic_reset/traffic_reset_day` 与 `client_traffics`，避免多客户端同 `subId` 叠加导致 `Subscription-Userinfo` 总量翻倍；走本机 `127.0.0.1:2097` 反代时为入站设置 `share_addr_strategy="custom"` + `share_addr="<SERVER_IP>"` 并填 `subURI`，避免链接退化为 `@localhost:`；开 `subClashEnableRouting=true`、`subClashRemoteDNS=true` 与完整 `subClashRules`（首条 `<SERVER_IP>/32` 直连防环，Fake-IP 下 `GEOIP` 带 `,no-resolve`）；`3x-ui >= 3.12` 表单登录开 CSRF 校验（无 Token 返回 `403`），接入看板前先 `/usr/local/x-ui/x-ui setting -getApiToken` 签发 Token 并验 `Bearer` 返回 `200` 再投递 `cockpit-handoff.sh`。
- **透明订阅反代（[`vps-sub-dualstack.sh`](../scripts/vps-sub-dualstack.sh)）**：面板订阅收口至 `127.0.0.1:2097`（清空面板 `subDomain` 校验防 `403`），公网 `:2096` 由该脚本代理（监听队列 `64`、请求超时 `15s`、systemd 沙箱加固且保留 `AF_NETLINK` 以便 `ip -6 addr` 探测公网 IPv6）：
  - 注入 `unified-delay: true` 与直接落到入口机的 204 探活地址 `http://cp.cloudflare.com/generate_204`（禁用 `https://` 与会二次入落地隧道的 `www.gstatic.com`）。
  - 自动精简冗长城市名与 `Profile-Title`；检测到公网 IPv6 时自动开启 `ipv6: true` + `dns.ipv6: false`、克隆 IPv6 节点、注入 `IP-CIDR6,<v6>/128,DIRECT,no-resolve` 与 `DIRECT-V4` 及 `v6/v4` `url-test`（`tolerance: 8`、`interval: 60`）；无公网 IPv6 主机自动退回 `ipv6: false`。
- **双栈接入与 macOS PF 防泄露三件套**：客户端顶层 `ipv6: true` + `dns.ipv6: false`；所有非 `IP-CIDR6` 的直连规则（含国内应用进程直连与内网 Bypass）改走 `{ name: DIRECT-V4, type: direct, ip-version: ipv4 }`（Clearpath 合成引擎已自动处理），防止撞上 PF `block drop out quick inet6` 黑洞卡死 3–8 秒；PF 锚点仅对 `user root` 精确放行入口机公网 IPv6 代理端口（`443/8443`）。**新增、更换或下线双栈入口机时，必须同步更新本机 PF IPv6 白名单（删掉旧机 IPv6、补入新机公网 IPv6）并重载 PF 锚点**——订阅刷新不会联动改写内核防火墙，漏同步会被 `block drop` 静默丢包（不回 RST）导致新机 IPv6 节点与 `v6/v4` 自动选路持续超时；验证非 `root` 拦截时须测 IPv6 字面量地址（Fake-IP 下测域名会落到 IPv4 造成误判）。Windows Clash Verge 勿同时开系统代理与 TUN。
- **上线前双 UA + 出口对照验收**：
  ```bash
  curl -sI -A "clash.meta" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | grep -iE "^(Profile-Title|Content-Disposition|Subscription-Userinfo):"
  curl -s -A "clash-verge/2.0" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | grep -E "server:|port:"
  curl -s -A "Shadowrocket/2.2.50" "http://<SERVER_IP>:<SUB_PORT><SUB_PATH>" | base64 -d   # 核验非 @localhost: / @127.0.0.1:
  ```
  并确认 AI 主站、账号中心与验证域均返回同一落地出口 IP，普通对照域（如 `www.cloudflare.com`）仍走入口直出。

### 出口探测不一致时如何复核

入口相当于接入点，落地负责最终连接目标。客户端显示同一代理组时，不同目标仍可能从不同主机出去。主机体检全部通过，也不能代替逐条出口验收。

- **先复现**。分别经本机代理端口、系统 TUN 测试首选探测地址、备用地址及实际映射到的域名。再独立核对业务域名。每项只记「符合预期 / 出口不同 / 无响应」。中性探测出口不同不能直接判定登录流量泄漏。业务二次确认超时要保留未核验状态。
- **按实际命中补齐**。检查入口拿到的是 IP、DNS 映射域名还是嗅探域名。多项匹配条件可能要求同时成立，应将 IP 和域名分别写成两条规则。限制到目标入站、协议与端口，优先保留私网拦截和原有直出规则。不要把整段共享 CDN 或所有 DNS 流量一并改道。
- **逐台上线**。先备份持久配置并对照运行配置，离线校验候选配置，设置超时回滚。先处理备用入口，重载后检查监听、规则顺序和出口。连续两轮通过再确认并处理主入口。不要只修改面板会重新生成的运行文件。
- **验收并区分问题**。验证原有直出仍按预期工作，确认业务出口与普通探测分别符合设计，记录回滚位置。如果多个无关目标同时重置，回查[本机 DNS 与无线重关联](./wifi-router-guide.md#多个应用同时断线又迅速恢复)。只有新连接也持续失败时，才按链路分段测量丢包、队列和吞吐。

### 回程与空闲连接复核

- 三网卡片每轮每个目标发 5 个 ICMP 包，单轮少一个回复就是 20%。先看本轮和最近 24 轮均值。缺少统计行先检查 `ping` 安装及权限。
- **分段复核**：在各主机同一时段分别测试同运营商两个目标，再从主备入口分别执行 `ping -4 -n -M do -s 1252 -i 0.5 -c 40 -W 2 <落地地址>`，核对 1280 字节 IPv4 包是否能通过。一次实测中，落地直测两个目标都少了 3/20 个回复，两条入口到落地却各收齐 40/40。ICMP 往返无法判断单向丢包，也无法证明隧道或应用无损。核对实际出口和业务首包后再决定是否调整线路。
- **业务对照**：在正常流量下运行 `ssh <主机别名> 'sh -s' < scripts/vps-transport-window.sh`，只读统计 20 秒内全机 TCP 发送段、重传、超时、UDP 缓冲区错误和 MTU 探测失败增量。无流量时不能判定健康，缺项或计数器回退时脚本报错。不要把全机重传归因到单条线路。跨运营商持续异常时，保留高峰与低峰的双向路径记录交给上游复核。
- **参数取舍**：按[量化验收方法](#4-量化验收方法)交替测试原值和候选值。一次固定目标、每次上传 1 MiB 的实测中，初始 MSS 1024 与 1200 各测五次，中位吞吐分别为 8.59 和 7.86 MB/s。未观察到稳定收益，恢复原值并移除试验配置。不要将单机结果推广为默认参数。
- 手机空闲后断流：保持测试连接双向空闲 60 秒，在主备入口分别执行 `ssh <HOST> 'sh -s -- <TCP_PORT>' < scripts/vps-tcp-keepalive.sh`。脚本仅输出计数。`idle_60s=0` 表示没有合格样本；`unknown` 是无法解析的连接。连续出现 `no_timer` 时核对服务是否为已接受连接启用了 `SO_KEEPALIVE`，仅调整内核定时参数无法替应用开启它。
- 同一网络分别复测前台、锁屏、切网后的首个请求。仅锁屏失败先核对后台权限，切网后检查客户端重连。每次只改一项，保留原配置和另一台入口，首请求或重传恶化就回退。

## 五、排障速查表

| 现象 | 根因 / 先查项 | 定位命令或参考章节 |
| :--- | :--- | :--- |
| 仅某台电脑慢、同网其他设备正常 | 本机 Wi-Fi 回落 2.4GHz / 干扰 / Bufferbloat | [`mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh) · [wifi-router-guide.md](./wifi-router-guide.md) |
| 公网低丢包，但高重传、乱序、频繁断流 | `initcwnd 10000`（`if-up.d` + `networkd-dispatcher`）、UFW `INVALID` 丢包、`999-/zz-` 覆写 | `ip -4 route show default`、`iptables -L ufw-before-input -n -v` · 见 [§二.3](#3-重启必查的四大静默覆写源) |
| 热点 / PPPoE 小包通，传数据或 SSH 握手卡死 | 路径 MTU 黑洞（1400B/1492B） | 本机 `ping -D -s 1372` vs `-s 1400 <IP>`；服务端确认 `tcp_mtu_probing=2`，客户端 TUN MTU 可调 `1360–1400` |
| 吞吐上不去，或 `nstat` 出现 `TCPMemoryPressures` / `time_squeeze` | 队列非 `fq`、无 BBR、`tcp_mem` 过紧、Ubuntu `netdev_budget_usecs=2000` | `tc qdisc show`、`ss -tin`、`nstat -az`、`cat /proc/net/softnet_stat` · 见 [§二.2](#2-按内存分级的参数基准) |
| 重启后 `nf_conntrack_max` 退回 `5632` / `8192` | `nf_conntrack` 模块加载晚于 `sysctl --system` | 运行 [`vps-kernel-tune.sh`](../scripts/vps-kernel-tune.sh) · 见 [§二.3](#3-重启必查的四大静默覆写源) |
| 入口→落地上传卡顿或 `UdpRcvbufErrors` 增长 | `force-brutal` 超出落地机实际 RX 限速，或 QUIC 闲置断开 | 双向 CDN 实测落地机上下行 · 见 [§四.3](#3-入口--落地隧道与纯-ipv4-落地机-sing-box) |
| 新建连接偶发 1–3 秒卡顿，或 Xray 刷 `features/dns: empty response` | `resolv.conf` 不可达/`rotate`、`dns.servers` 撞上落地路由或写死 `"localhost"` | `cat /etc/resolv.conf`、`dig @<NS>`、核对 `xray` `dns` 与 `routing` · 见 [§二.3](#3-重启必查的四大静默覆写源) / [§四.1](#1-入口机-xray-四大核心基线) |
| `3xui.log` 每 2 秒刷 `xray metrics unavailable` 或 `:2096` 出现 `ListenOverflows` | 模板 `metrics: null`；旧反代默认队列 `5` | 补回环 `metrics` + 重部署 [`vps-sub-dualstack.sh`](../scripts/vps-sub-dualstack.sh) · 见 [§四.1](#1-入口机-xray-四大核心基线) / [§四.4](#4-3x-ui-订阅出厂清单透明反代与双栈防泄露) |
| TCP 通但 TLS/Reality 握手 `EOF` 或 `CONNECT` 超时 | 服务端 DNS `SERVFAIL`；或 Reality MLKEM 两端版本未对齐 | `nslookup <TARGET>`、核对 Xray `>= 26.9.8` ⇔ `support-x25519mlkem768` · 见 [§四.1](#1-入口机-xray-四大核心基线) |
| 主站与登录/验证域出口分裂，频繁触发二次验证 | 入口机 Xray 落地规则漏覆盖验证域或社交合流全系 | 本机 `trace_route` 定界 + 补全所有入口机 Xray 规则 · 见 [§四.2](#2-服务端分流验证域--社交合流全系) |
| 客户端关了 IPv6 仍报「IPv6 泄露」（显示 VPS 自身 IPv6） | 入口机 `direct` 出站用 `UseIPv4` 而非 `ForceIPv4` | 改为 `streamSettings.sockopt.domainStrategy: "ForceIPv4"` · 见 [§四.1](#1-入口机-xray-四大核心基线) |
| 更换/新增双栈入口机后 IPv6 节点全超时或选路卡顿，但同机 IPv4 正常 | 本机 macOS PF 锚点仍残留旧机 IPv6、未放行新机公网 IPv6，被 `block drop out quick inet6` 静默黑洞 | 清理旧机 IPv6、写入新机 IPv6 并重载 PF 锚点，核验非 `root` IPv6 字面量仍被阻断 · 见 [§四.4](#4-3x-ui-订阅出厂清单透明反代与双栈防泄露) |
| 看板报面板失联（HTTP 403）或改 SSH 端口后失联 | `3x-ui >= 3.12` 缺 Bearer `apiToken`；云商外层安全组未放行新端口 | 签发 `apiToken` 验 `200`；先放云商安全组再改机内端口 · 见 [§三.3](#3-防火墙落地机隔离与-ssh--fail2ban) / [§四.4](#4-3x-ui-订阅出厂清单透明反代与双栈防泄露) |
| 看板 SSH 深度体检超时，但节点业务正常、经跳板机 SSH 可连 | Fail2ban `sshd` 开了 `mode = aggressive`，把看板周期性 TCP 探活断开（`kex_exchange_identification`）误封 | 经跳板机查 `fail2ban-client status sshd`，改为 `mode = normal`、`ignoreip` 加可信入口 IP 并 `fail2ban-client unban --all` · 见 [§三.3](#3-防火墙落地机隔离与-ssh--fail2ban) |
| 偶发重启、SSH 无响应或后台 `Online` 全端口超时 | OOM / 磁盘满 / 宿主机存储 I/O 僵死 | `dmesg -T \| grep -i oom`、`df -h`、同区测网关定界 · 见 [§三.2](#2-后台-online-但全端口超时假死自愈) |
| `apt-get upgrade` 在 `grub-pc` 报错缺盘符 | 新镜像 debconf 未绑定根块设备 | `lsblk -no PKNAME "$(findmnt -no SOURCE /)"` + `dpkg-reconfigure grub-pc` · 见 [§三.1](#1-瘦身稳定与系统维护) |
