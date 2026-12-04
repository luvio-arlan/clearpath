---
name: clearpath
description: >-
  澄径 Clearpath（原 `native-isp-vps`）——面向海外 AI 开发者的 VPS 选配决策与全自动部署、路线 B 服务端解耦分流（含原生 Hysteria 2 Brutal 抗丢包）、本机 Wi-Fi 串行调优、独享 IP 科学养护与防送中合规纠偏 Agent Skill。
  在以下场景主动激活：挑选/对比海外 VPS 或评估加配 CN2 GIA 线路机与干净双 ISP 落地；自建纯 TCP Reality Vision 节点或优化现有 VPS 断流/延迟/丢包；配置服务端解耦分流与 Google Play/Claude 防风控；生成全平台防泄露万能订阅并加固本机 Clash Verge Rev；一键接入 Clearpath 看板；零风控排查本机 Wi-Fi/路由器；或养护独享 IP / 排查 Google 送中与 AI 平台风控盾时。
---

# 澄径 Clearpath · AI Agent 全链路执行手册

> **核心架构**：客户端到入口统一纯 TCP `VLESS + Reality + Vision (443/tcp)` + 跨洋 BBR/FQ 内核与可达 DNS + Xray 防 BT + 万能防泄露订阅（禁 QUIC UDP/443 + `GEOIP,*,no-resolve`）+ 本机 Clash Verge Rev 加固；进阶支持 **路线 B 服务端解耦分流（CN2 GIA 前置 + 双 ISP 纯落地 · Hysteria 2 Brutal / SS2022）**、**Wi-Fi 零风控调优** 与 **独享 IP 科学养护（零刷量反噬）**。

## AI 快速意图路由表（Single Source of Truth）

| 用户意图 | 直达阶段 | 必读权威参考（SSOT） |
| :--- | :--- | :--- |
| 选 VPS / 算成本 / 评补货 / 退旧机 | **[Stage 0](#stage-0--数据驱动选型与交互式需求引导)** | [vps-guide.md](./references/vps-guide.md) |
| 全新部署单机 VPS（路线 A） | **[Stage 1 → 5.5](#stage-1--系统验真内核调优冗余-dns-与-swap)** | [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) · [mihomo-rules.yaml](./references/mihomo-rules.yaml) |
| 线路机 + 落地机解耦 / Google Play 送中 / AI 卡顿 / ClaudeShield 告警 | **[Stage 3.5](#stage-35--路线-b-服务端解耦分流与抗丢包极致调优按需)** | [server-routing-pitfalls.md](./references/server-routing-pitfalls.md) |
| 本机 Clash Verge Rev 加固 / Clearpath 看板交接 / 断流排查 | **[Stage 5](#stage-5--交付本机加固看板自动纳管与速查排障)** | [clash-verge-dns.yaml](./references/clash-verge-dns.yaml) · [clash-verge-merge.yaml](./references/clash-verge-merge.yaml) |
| 本机 Wi-Fi 慢、抖动、路由器 5GHz 调优（AI 风控零改动） | **[Stage 6](#stage-6--本机-wi-fi-与路由器深度调优ai-风控零改动)** | [wifi-doctor-commands.md](./references/wifi-doctor-commands.md) · [router-tuning-guide.md](./references/router-tuning-guide.md) |
| 独享 IP 养护 / Google 送中 / DNSBL 黑名单 / AI 风控盾 | **[Stage 7](#stage-7--独享-ip-科学养护防送中与官方合规纠偏-sop)** | Clearpath「IP 养护雷达」脱敏诊断包 |

> [!IMPORTANT]
> **安全边界**：SSH 密码、3x-ui 账密、UUID、Sub ID、SS/HY2 密钥严禁写入 Git 仓库或明文打印到公开文档；本地凭据仅走 `0600` 原子交接并覆零粉碎临时文件。

---

## Stage 0 · 数据驱动选型与交互式需求引导

### 0.1 买前归因与选型把关（零拍脑袋）
1. **先查本机实测数据**：若存在 `~/.config/clearpath/`（或旧 `~/.config/native-isp-vps/`），先只读核查 `audit_reports.json`、`carrier_history.json` 与 `history.json`（**严禁读取 `secrets.json`**），量化内核是否满分、三网回程丢包与本机真实 RTT，再给出升级收益判断。
2. **按 [vps-guide.md](./references/vps-guide.md) 执行 5 项硬核把关**：
   - 对比「路线 A 单机双 ISP」与「路线 B CN2 GIA 前置 + 年付特价双 ISP 纯落地」成本与体验；**若现有双 ISP 已养熟且够用，劝阻盲目换机**。
   - 电信必认 `CN2 GIA`；避开搬瓦工 `USCA_2`/`USCA_3`、384–512MB 港/亚超售小鸡、高价真家宽“焦虑税”与社媒 `aff=` 返佣溢价款。
   - 明确**广播 IP 边界**（适合前置/大流量，严禁裸连高风控 AI 与 Google Play）与**静态 ISP 验货红线**（先月付 1 颗，不达标 24h / 500MB 内原路退款）。

### 0.2 上机前一次问清
1. **未购机**：推荐 `Debian 12` / `Ubuntu 24.04 (x86_64)` + 独立公网 IPv4 + `>= 1GB` 内存（详见 [vps-guide.md](./references/vps-guide.md)）。
2. **已购机**：收集 SSH 凭证（IP/端口/用户/密码或私钥）、是否启用路线 B 落地、月度流量与重置日（**默认单订阅全员共享总流量**，除非用户明确要求拆多成员独立配额），以及是否顺手加固本机 Clash Verge Rev、接入 Clearpath 看板和做 Wi-Fi 体检。

---

## Stage 1 · 系统验真、内核调优、冗余 DNS 与 Swap

SSH 免交互登录后一次执行（Ubuntu 24.04 新机 `apt-get` 统一加 `-o DPkg::Lock::Timeout=180` 防 `unattended-upgrades` 占锁，切勿 `kill -9 dpkg`）：

1. **验真系统、硬件、IP 归属与基准带宽**：
   ```bash
   cat /etc/os-release | grep PRETTY_NAME
   uname -a && free -h && nproc
   curl -s https://ipinfo.io
   curl -s -o /dev/null -w "CF 25MB down: %{speed_download} B/s (time=%{time_total}s)\n" "https://speed.cloudflare.com/__down?bytes=25000000"
   ```
   记录 `country`、`city`、`org` 用于 Stage 3 命名；确认 `443/tcp` 未被占用。

2. **写入跨洋 TCP 内核调优 + 防商家高序号覆盖 + 持久化 `fq`**：
   - 将 [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) 写入 `/etc/sysctl.d/99-vps-tuning.conf` 并执行 `sysctl --system`。
   - **必防高序号覆盖（防 91/100 扣分）**：部分 VPS 镜像预置 `/etc/sysctl.d/999-sysctl.conf`（如含 `net.ipv4.tcp_fastopen = 3`），字典序晚于 `99-vps-tuning.conf` 会静默覆盖调优项。写入后务必执行 `sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time` 实测复核；若被覆盖，用 `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.d/` 定位并注释冲突项后重载 `sysctl --system`。
   - **热切并 systemd 持久化主网卡队列 `fq`**（防止重启后网卡早于 sysctl 初始化回退默认队列）：
     ```bash
     IFACE=$(ip route show default | awk '/default/ {print $5; exit}')
     tc qdisc replace dev "$IFACE" root fq
     cat >/etc/systemd/system/vps-fq-qdisc.service <<'EOF'
     [Unit]
     Description=Ensure FQ qdisc for BBR on default interface
     After=network-online.target
     Wants=network-online.target

     [Service]
     Type=oneshot
     ExecStart=/bin/sh -c 'IFACE=$(ip route show default | awk "/default/ {print \$5; exit}"); [ -n "$IFACE" ] && /sbin/tc qdisc replace dev "$IFACE" root fq'
     RemainAfterExit=yes

     [Install]
     WantedBy=multi-user.target
     EOF
     systemctl daemon-reload && systemctl enable --now vps-fq-qdisc.service && tc qdisc show
     ```
   - 关键基线：1GB 级内存保持 `256KB / 16MB` 缓冲（2GB+ 千兆口可升至 `32MB`）；`tcp_fastopen=0` & `tcp_ecn=0` 避国内 SYN 黑洞；`tcp_keepalive_time=120` 防 NAT 静默断连。

3. **探测并加固 `/etc/resolv.conf` 冗余 DNS（只写可达上游，严禁 `rotate`）**：
   > [!WARNING]
   > 部分机房屏蔽个别公共 DNS。Xray REALITY 对每条新连接都会解析伪装目标，若 `resolv.conf` 掺入坏上游并启用 `rotate`，约 1/3 握手会随机白等 2 秒超时。必须先测后写、仅留可达者且**禁用 `rotate`**。
   ```bash
   command -v dig >/dev/null || apt-get -o DPkg::Lock::Timeout=180 install -y -qq dnsutils >/dev/null 2>&1
   GOOD_DNS=""
   for ns in 1.1.1.1 8.8.8.8 1.0.0.1 8.8.4.4 9.9.9.9; do
     ok=0; for i in 1 2 3; do dig +time=1 +tries=1 @"$ns" www.cisco.com A >/dev/null 2>&1 && ok=$((ok+1)); done
     [ "$ok" -eq 3 ] && GOOD_DNS="$GOOD_DNS $ns"
   done
   if [ -n "$GOOD_DNS" ]; then
     [ -L /etc/resolv.conf ] && rm -f /etc/resolv.conf
     { for ns in $(echo $GOOD_DNS | cut -d' ' -f1-3); do echo "nameserver $ns"; done
       echo "options timeout:1 attempts:2"; } > /etc/resolv.conf
   fi
   for i in 1 2 3 4 5 6; do s=$(date +%s%N); getent ahostsv4 www.cisco.com >/dev/null; echo "$(( ($(date +%s%N) - s) / 1000000 ))ms"; done
   ```
   记录 `GOOD_DNS` 前两个上游，供 Stage 3 Xray 内置 DNS 复用。

4. **小内存加 1GB Swap**：若 `swapon --show` 为空且磁盘充足，创建 1GB `/swapfile`（`chmod 600`、`mkswap`、`swapon` 并持久化到 `/etc/fstab`）。

---

## Stage 2 · 非交互安装 3x-ui 面板

1. 安装依赖：`apt-get -o DPkg::Lock::Timeout=180 update && apt-get -o DPkg::Lock::Timeout=180 install -y curl wget sqlite3 jq tar tzdata openssl ca-certificates`
2. 非交互安装官方 3x-ui：
   ```bash
   curl -Ls https://raw.githubusercontent.com/mhsanaei/3x-ui/master/install.sh -o /tmp/3x-ui-install.sh
   export DEBIAN_FRONTEND=noninteractive XUI_NONINTERACTIVE=1 XUI_SSL_MODE=none XUI_DB_TYPE=sqlite XUI_SERVER_IP="<VPS_IP>" XUI_ENABLE_FAIL2BAN=false
   bash /tmp/3x-ui-install.sh
   ```
3. 从输出或 `/etc/x-ui/install-result.env` 提取 `Username`、`Password`、`Port`、`WebBasePath`、`Access URL`、`API Token`，确认 `systemctl is-active x-ui` 为 `active` 且订阅端口 `2096` 已监听。

---

## Stage 3 · 纯 TCP VLESS + Reality + Vision 与安全加固

统一采用 **纯 TCP `VLESS + Reality + Vision (443/tcp)`**——每条连接独立 TCP 互不连坐、零白天 UDP QoS 断流、全端免脚本开箱即稳。

1. **优选低延迟 Reality 伪装目标**（强制 `-4`，避开 `www.apple.com`）：
   - 实测 `www.cisco.com`、`www.oracle.com`、`www.shopify.com`、`www.microsoft.com`、`aws.amazon.com`、`www.datadoghq.com`，选取 `HTTP 200` + `HTTP/2` + `TLS 1.3` 且 `time_connect` 最低者：
     ```bash
     curl -4 -sI --http2 --tlsv1.3 --max-time 3 -w "code=%{http_code} ver=%{http_version} t_conn=%{time_connect}\n" -o /dev/null "https://$d"
     ```
2. **静态极简命名**：写入 `"<国旗Emoji> <City> · Dual ISP"`（或 `CN2 GIA` / `Native`）到入站 `remark` 与 `settings.subTitle`；`settings.remarkTemplate` 固定为 `{{INBOUND}} · Reality`（严禁动态流量变量以免破坏 Clash 记忆）。*写入 SQLite 时用 Python ASCII Unicode 转义防 Emoji 乱码。*
3. **生成密钥与共享凭证**：调用 `getNewX25519Cert` 生成 Reality 密钥对；默认建 1 个共享客户端（`email: "Shared"`、`limitIp: 0`、`flow: "xtls-rprx-vision"`）+ 2 个 Short ID。
4. **写入生产级 Xray 配置（入站 + `settings.xrayTemplateConfig`）**：
   - 入站 `streamSettings.sockopt`：`tcpFastOpen: false`、`tcpNoDelay: true`、`tcpKeepAliveIdle: 60`、`tcpKeepAliveInterval: 15`、`tcpUserTimeout: 20000`、`tcpcongestion: "bbr"`；同步写入月总流量字节与 `traffic_reset='monthly'` / `reset_day`。
   - **防空出站红线**：新装 3x-ui v3.12+ 首次启动时 `settings.xrayTemplateConfig` 可能为空，**严禁从 `{}` 局部拼装写回**（会导致 `outbounds: []` 静默黑洞）；若为空须完整初始化 `direct` / `blocked` 出站、`api`、`stats` 与 `dokodemo-door` API 入站。
   - `xrayTemplateConfig` 必含 4 项基线：
     1. **内置缓存 DNS**：`"dns": {"servers": ["<GOOD_DNS_1>", "<GOOD_DNS_2>"], "queryStrategy": "UseIPv4", "disableCache": false}`
     2. **长连接 Policy**：`policy.levels.0` 写入 `"handshake": 4, "connIdle": 600, "uplinkOnly": 2, "downlinkOnly": 5`（保留 `statsUser*`）
     3. **路由防 BT**：`{"type":"field","protocol":["bittorrent"],"outboundTag":"blocked"}`（保留索引 `0` 的 `api` 与 `geoip:private` 规则）
     4. **纯 IPv4 出站保活**：在 `direct` 出站 `streamSettings.sockopt` 中写 `"domainStrategy": "UseIPv4"`、`tcpNoDelay: true`、`tcpKeepAliveIdle: 60`、`tcpKeepAliveInterval: 15`（切勿写已废弃的 `settings.domainStrategy`）。
5. **最小暴露安全加固（UFW + Fail2ban + SSH 禁密）**：
   - 安装 `ufw` 与 `fail2ban`，仅放行 SSH、`443/tcp`、`2096/tcp`、`<PANEL_PORT>/tcp` 后启用；`/etc/fail2ban/jail.local` 守护实际 SSH 端口（`backend = systemd`、`bantime = 1h`、`findtime = 10m`、`maxretry = 5`）。
   - 确认 `/root/.ssh/authorized_keys` 公钥登录无误后，写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf` 关闭密码登录（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`）并 `sshd -t && systemctl reload ssh`。
   - *（可选进阶）* 配置 Clearpath SSH 体检公钥后，看板自动经 `ssh -L` 加密隧道访问面板，可按用户同意进一步关停公网 `<PANEL_PORT>/tcp`。
6. **服务端核验**：
   - `/usr/local/x-ui/bin/xray-linux-amd64 run -test -c /usr/local/x-ui/bin/config.json` → `Configuration OK`
   - `jq -e '.outbounds | map(.tag) | index("direct") != null and index("blocked") != null' /usr/local/x-ui/bin/config.json`（拦截空出站）
   - 核验 `tc qdisc show` 为 `fq`、`ss -tulpn` 监听 `443/tcp`、`ufw status` 与 `fail2ban-client status sshd` 正常。

### Stage 3.5 · 路线 B 服务端解耦分流与抗丢包极致调优（按需）

> 当入口为广播 IP / CN2 GIA 线路机、后端接干净双 ISP 落地机时执行。**完整 5 条架构铁律、实战避坑清单、脱敏双协议模板、1C1G 落地机极致瘦身与排障决策树均以 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md) 为唯一权威标准，执行前必读。**

1. **先做 WAL 热备 + 双向 `mtr` 选协议**：
   - 修改前执行 `sqlite3 /etc/x-ui/x-ui.db ".backup '/root/backup-clearpath/x-ui.db'"`。
   - 两机双向执行 `mtr -n -r -c 5 <对方IP>`：
     - **往返 `< 20ms` 且双向丢包 `< 5%`** → 落地机 `sing-box` 用 **SS2022**（`2022-blake3-aes-128-gcm`）；
     - **存在绕路或任一方向丢包 `>= 5%`** → 升级为原生 **Hysteria 2 + `force-brutal`**（落地 `sing-box 1.14+` 开 `hysteria2` + 自签 ECDSA P-256 证书 + `ipv4_only` DNS 缓存；前置 `Xray 26.x` 用 `protocol: "hysteria"` + `tlsSettings.pinnedPeerCertSha256` 证书指纹钉扎 + `finalmask.quicParams`，**严禁 `allowInsecure: true`、TCP Mux 与盲目超配 Brutal 带宽**）。
2. **落地机最小攻击面与 1C1G 极致调优**：UFW 仅放行 `<SSH_PORT>/tcp` 与来自 `<RELAY_IP>` 的专属转发端口（变更前先审计前置机旧规则，防 `1.1.1.1/32` 撞死端口触发 ClaudeShield 告警）；按 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md) 四.4 停用无用 KVM 守护、启用 `512MB zstd zram`、`sing-box` 调度提优（`Nice=-10`）、扩充 32MB UDP 缓冲、装 `vnstat`（供 Clearpath 自动统计整机月流量）并关闭 SSH 密码登录。
3. **前置机精确分流（写入 `x-ui.db`，不改临时 `config.json`）**：
   - Reality 入站开启 `sniffing: {"enabled": true, "destOverride": ["http","tls","quic"], "metadataOnly": false, "routeOnly": true}`。
   - `outbounds[0]` 保持 `direct`；`routing.rules` 保留 `api` 在索引 `0`，依次写入：① `udp 3478,19302 -> block`（堵 WebRTC STUN 泄露，禁全量 UDP 走落地）；② 6 条防送中 Google 域名（`geosite:google`、`googleapis.cn`、`xn--ngstr-lra8j.com`、`gvt1.com`、`gvt2.com`、`ggpht.com`）+ 海外 AI 域名（`geosite:openai`、`geosite:anthropic`、`claude.ai`、`claude.com` 等）+ 双通道探针 `ip: ["1.1.1.1/32"]` 全部死锁指向活跃落地出站。
4. **必做四路端到端验真**：`claude.ai/cdn-cgi/trace` 与 `1.1.1.1/cdn-cgi/trace` → `<EXIT_IP>`；`www.cloudflare.com/cdn-cgi/trace` → `<RELAY_IP>`；`services.googleapis.cn/generate_204` → `HTTP/2 204`。

---

## Stage 4 · 配置全平台万能订阅与防泄露分流

利用 3x-ui v3.11+ 原生 Clash/Mihomo 订阅（零 subconverter）：

1. **写入 `/etc/x-ui/x-ui.db` `settings` 表**：`subEnable='true'`、`subPort='2096'`、`subClashEnable='true'`、`subClashPath='/mihomo/'`、`subClashEnableRouting='true'`、`subClashAutoDetect='true'`、`subClashRemoteDNS='true'`、`subTitle`（静态）、`remarkTemplate='{{INBOUND}} · Reality'`。
2. **`subClashRules`**：首行 `IP-CIDR,<VPS_IP>/32,DIRECT,no-resolve`，紧接 [mihomo-rules.yaml](./references/mihomo-rules.yaml) 全量规则（禁代理内 QUIC UDP/443 + 海外 AI 强代 + Google Play CDN + 国内直连且 **所有 `GEOIP` 必须携带 `,no-resolve`**）。
3. **公网地址输出避坑**：不设 `subDomain`（防本机 `127.0.0.1` 验真 `403`）；在 `inbounds` 设 `share_addr_strategy='custom'`、`share_addr='<VPS_IP>'`。
4. **清理重启并双端验真**：删除 `/tmp/3x-ui-install.sh` 等临时文件并 `systemctl restart x-ui`；分别用 `clash-verge/v2.5.10`（应返 YAML + `Profile-Title` + `Subscription-Userinfo`）与 `Shadowrocket/2400`（应返 Base64 VLESS）UA 验真 `200 OK`，并 `nc -vz -G 5 <VPS_IP> 443`。

---

## Stage 5 · 交付、本机加固、看板自动纳管与速查排障

1. **清晰交付**：万能订阅（`http://<VPS_IP>:2096/<subPath>/<SubID>`）、强制 Clash YAML 备用链（`/mihomo/<SubID>`）、移动端要点（小火箭选「配置」关 IPv6；FlClash 选「规则模式」开 Fake-IP 关 IPv6）及面板凭据摘要。
2. **本机 Clash Verge Rev 自动加固（macOS 默认 `~/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev/`）**：
   - 在**单条脚本内**完成「优雅退出 → 备份 → 修改 → 刷 DNS → 重启」：锁定 `ipv6: false`、`tun.strict-route: true`、`tun.stack: mixed`、`dns-hijack: [any:53, tcp://any:53]`；写入 [clash-verge-merge.yaml](./references/clash-verge-merge.yaml) 与 [clash-verge-dns.yaml](./references/clash-verge-dns.yaml)（开启 `enable_dns_settings: true`）。
   - **切新主订阅防断网护栏**：先拉取新订阅 YAML，再在单条脚本内切换 `current` 并重启，5s 后校验 `curl -4 --max-time 8 https://ipinfo.io/ip` 等于新 `<VPS_IP>`，**失败则立即回滚原 `current` 并重启**。
   - **日常最优开关**：TUN ✅开（`Mixed`）、系统代理 ❌关、DNS 覆写 ✅开、IPv6 ❌关、统一延迟 ✅开、模式 **规则（Rule）**。
3. **Stage 5.5 · Clearpath 看板安装与 Zero-Touch 安全交接**：
   - 安装最新版 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest)（或 `app/` 目录 `pnpm tauri build --bundles app`）；生成独立免密体检密钥 `~/.ssh/id_ed25519_native_isp` 并将 `.pub` 追加到 VPS `/root/.ssh/authorized_keys`（`chmod 600`）。
   - 执行 [cockpit-handoff.sh](./scripts/cockpit-handoff.sh)（Windows 用 [cockpit-handoff.ps1](./scripts/cockpit-handoff.ps1)）向 `~/.local/share/clearpath/inbox/` 原子投递 JSON 清单（`name`/`flag`/`city`/`ispTag`/`host`/`vlessPort`/`panelUrl`/`apiToken`/`panelUsername`/`panelPassword`/`subUrl`/`mihomoSubUrl`/`realityTarget`/`monthlyTotalGb`/`resetDay`/`sshPort`/`sshUser`/`sshKeyPath`/`source:"ai-handoff"`），看板 1 秒内以 `0600` 吸收至 `~/.config/clearpath/secrets.json` 并覆零粉碎临时文件。
   - **多节点置顶**：Clearpath 默认以 `nodes.json` 索引 `0` 为活跃主节点，需置顶新节点时将其移至索引 `0` 并重启看板。
   - **反向自愈闭环**：收到用户从 Clearpath 复制的「脱敏 AI 诊断修复包」时，按归因分流：VPS/路由漂移 → Stage 1/3/3.5/5；Wi-Fi/路由器 → Stage 6；IP 送中/DNSBL/AI 风控 → Stage 7。
4. **3 步断流/卡顿速查**：
   1. **查第一跳 Wi-Fi**：未掉 `2.4GHz`、网关抖动 `< 5ms`、无贴脸光猫干扰；
   2. **查客户端**：`mode: rule`、`tun.stack: mixed`、`UDP 443 REJECT`、`tcp-concurrent` & `keep-alive-idle: 15`；
   3. **查 VPS 与机房间链路**：`tc qdisc show` 为 `fq`、`tcp_fastopen=0`、`tcp_ecn=0`、`resolv.conf` 均可达且无 `rotate`；路线 B 额外双向跑 `mtr` 确认无丢包或已走 Hysteria 2 Brutal。

---

## Stage 6 · 本机 Wi-Fi 与路由器深度调优（AI 风控零改动）

> 严格串行排查最后一公里瓶颈，**100% 不触碰代理 TUN 与落地节点**。完整跨平台命令见 [wifi-doctor-commands.md](./references/wifi-doctor-commands.md)，5GHz 信道/频宽决策树与品牌路由器路径见 [router-tuning-guide.md](./references/router-tuning-guide.md)。

### 核心铁律
1. **严格串行，禁止并发测速**：射频扫描、路由/TUN/服务顺序、30 包 Ping、DNS 耗时、5 跳追踪与 RPM 吞吐测试必须逐项串行。
2. **AI 风控零改动红线**：检测到代理 TUN 时，**严禁关 TUN、严禁改代理节点/规则、严禁改 WAN/PPPoE/IPv6、严禁重启路由器或光猫、严禁多此一举改系统 DNS**；仅调优无线物理层与网卡优先级。

### 5 步调优闭环
1. **4 阶段串行基线体检**：运行 [scripts/mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh)（或看板「Wi-Fi 医生」/ [wifi-doctor-commands.md](./references/wifi-doctor-commands.md)），采集射频与周边 5GHz 频段块占用、路由/TUN/服务顺序、网关与内外网 30 包 Ping + DNS + 5 跳追踪、上下行吞吐与 RPM。
2. **输出 P0 / P1 / P2 元凶榜（附实测铁证）**：P0（2.4GHz 回落 / SNR < 20dB / 网关高抖动）→ P1（5GHz 同频或贴脸光猫干扰 / 80MHz 未释放 / OFDMA 关闭 / RPM < 300）→ P2（Wi-Fi 网卡优先级靠后 / 低端软 QoS 关闭硬件 NAT）。
3. **本机零风控优化**：将 Wi-Fi 服务/跃点数置顶并立即校验 `utun*` 纹丝不动；DFS 掉回 2.4GHz 时安全重连 5GHz 并等 10–15s。
4. **路由器无线调优**：按 [router-tuning-guide.md](./references/router-tuning-guide.md) 切换最干净 5GHz 信道、匹配 160MHz/80MHz、开启 OFDMA/MU-MIMO、关闭贴脸光猫 Wi-Fi（代操作严守 4 条红线）。
5. **DFS 防回落校验 + 串行复测对比**：切 `52–64 DFS` 须等 **60–90 秒 CAC** 并核验当前确为 `5GHz`（双频合一易掉 `2.4GHz`），静待 10–15s 后串行复测，输出优化前后百分比对比表。

---

## Stage 7 · 独享 IP 科学养护、防“送中”与官方合规纠偏 SOP

> 独享双 ISP IP 的纯净度靠**零噪音、零污染、零泄露**守出来，绝非靠脚本“刷”出来。

### 1. 科学养护铁律（严禁 `curl` 刷流量反噬）
- **严禁部署任何定时 `curl` / Python 脚本高频刷 Google / 银行 / 流媒体“养 IP”**——赤裸 OpenSSL JA3 指纹撞 WAF 会直接推高欺诈分并连累 Claude / ChatGPT / Gemini 账号。
- **正确姿态**：保持真实日常低噪使用 + 借助 Clearpath「IP 养护雷达」每日低频只读观测（`ipquery.io` 风险属性 + `ipwho.is`/`ipinfo.io` 三源 Geo + **5 大活跃 DoH DNSBL**：Barracuda / SpamCop / UCEPROTECT L1 / DroneBL / Blocklist.de + Google 防送中三核 + Claude/ChatGPT/Gemini 风控盾 + 出站 25 端口）。

### 2. 源头防污染 5 条红线
1. **移动端位置隔离**：关闭手机 Google 位置记录（Timeline）与非必要后台定位，防止国内 GPS/Wi-Fi BSSID 经独享代理喂给 Google 触发“送中”。
2. **链路防泄露**：纯 TCP Reality Vision + 禁 IPv6 + 禁代理内 QUIC + Clash Fake-IP 覆写。
3. **阻断 BT / P2P**：保持 Xray 路由 `protocol: ["bittorrent"] -> blocked`（内核体检第 11 项验真）。
4. **封堵出站 25 端口**：防垃圾邮件牵连拉黑。
5. **独享低噪纪律**：不混共享池，不跑端口扫描、批量爬虫或高并发压测。

### 3. 可选移动端防定位上报扩展规则（仅已送中时按需启用）
```yaml
# 默认 mihomo-rules.yaml 不强拦定位；仅移动端已触发 Google 送中时置顶启用
- DOMAIN,locationhistory-pa.googleapis.com,REJECT
- DOMAIN,geomobileservices-pa.googleapis.com,REJECT
```

### 4. 异常预警与官方合规纠偏 SOP
1. **先堵漏止血**：排查手机后台定位、防泄露盾（IPv6/QUIC）、内核体检防 BT 与出站 25 端口。
2. **Google 送中官方纠偏**：从 Clearpath「IP 养护」复制官方纠偏摘要，提交至 [`https://support.google.com/websearch/workflow/9308722`](https://support.google.com/websearch/workflow/9308722)（通常数天至两周刷新，期间切勿刷量）。
3. **DNSBL / 情报库误伤申诉**：核验已自动过滤 `127.255.255.*` 公共解析器策略码，确认属真实命中且出口已静默后，经看板内置官方链接提交 Delist 申诉。
