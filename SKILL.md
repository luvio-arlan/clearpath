---
name: clearpath
description: >-
  澄径 Clearpath（原 `native-isp-vps`）——面向海外 AI 开发者的 VPS 选配决策与全自动部署、本机 Wi-Fi 深度串行调优、独享 IP 科学养护与防送中合规纠偏 Agent Skill。
  闭环覆盖「数据驱动 VPS 选型与线路/落地架构决策 → SSH 内核调优（FQ+BBR+1GB 友好缓冲+禁 TFO/ECN+120s 保活+可达 DNS）→ 3x-ui 非交互部署 → 纯 TCP VLESS+Reality+Vision 与 Xray sockopt/DNS 缓存/防 BT 加固 → 全平台防泄露/禁 QUIC 万能订阅 → 本机 Clash Verge Rev 加固与 Clearpath 看板自动接入 → 本机 Wi-Fi 串行体检与路由器 5GHz/160MHz/OFDMA 优化（AI 风控零改动）→ 独享 IP 科学养护、防“送中”与官方合规纠偏 SOP」。
  在以下场景主动激活：挑选/对比海外 VPS 套餐与补货监控、评估是否加配 CN2 GIA 线路机或独享静态家宽/ISP 落地、自建独享海外节点、优化现有 VPS 断流/延迟、稳定使用海外 AI 工具、一键生成全平台防泄露订阅、排查本机 Wi-Fi 慢/抖动/信道拥堵并零风控优化路由器、或养护独享双 ISP IP / 排查 Google 送中与 AI 平台风控盾时。
---

# 澄径 Clearpath · 海外 VPS 全自动部署、本机 Wi-Fi 调优与独享 IP 科学养护

> **核心方案**：纯 TCP `VLESS + Reality + Vision (443/tcp)` + 跨洋 TCP/BBR/FQ 内核调优 + Xray `sockopt`/DNS 缓存/路由防 BT + 禁代理内 QUIC UDP/443 + 全平台防泄露万能订阅 + 本机 Clash Verge Rev 并发保活加固 + **本机 Wi-Fi 深度串行体检与路由器 5GHz/160MHz/OFDMA 调优（AI 风控零改动）** + **独享 IP 科学养护与防“送中”合规纠偏（零刷量反噬）**。零手工踩坑，从路由器第一跳到海外独享 IP 全链路高稳纯净。

> **按需直达**：
> - 若正在挑选 / 对比海外 VPS、评估某家补货监控或纠结是否加配 CN2 GIA 线路机 / 静态家宽 IP，直接进入 **[Stage 0 · 数据驱动选型与交互式需求引导](#stage-0--数据驱动选型与交互式需求引导)** 并阅读 [vps-guide.md](./references/vps-guide.md)。
> - 若仅需排查本机 Wi-Fi 慢/卡顿/信道拥堵并优化路由器（无需新建 VPS），直接进入 **[Stage 6 · 本机 Wi-Fi 与路由器深度调优（AI 风控零改动）](#stage-6--本机-wi-fi-与路由器深度调优ai-风控零改动)**。
> - 若已有独享节点，需排查 Google 送中、DNSBL 黑名单、AI 平台风控盾或做源头防污染加固，直接进入 **[Stage 7 · 独享 IP 科学养护、防“送中”与官方合规纠偏 SOP](#stage-7--独享-ip-科学养护防送中与官方合规纠偏-sop)**。

---

## Stage 0 · 数据驱动选型与交互式需求引导

### 0.1 选型 / 升级评估 SOP（当用户问“买哪家 / 需不需要加配 / 这个套餐行不行”时执行）

1. **先查本机实测数据再定论（零拍脑袋）**：
   - 若本机存在 Clearpath 遥测目录（`~/.config/clearpath/` 或旧 `~/.config/native-isp-vps/`），先只读核查 `audit_reports.json`、`carrier_history.json` 与 `history.json`（**严禁读取或回显 `secrets.json` 中的明文凭据**）：
     - 先看内核体检是否已满分，排除软件与 Wi-Fi 瓶颈；
     - 再量化三网回程丢包率（特别是电信走 `9929` 的跨网丢包）与本机真实 RTT 中位数/P95，客观告知用户升级后的实际体感收益。
2. **对照 [vps-guide.md](./references/vps-guide.md) 执行 5 项硬核把关**：
   - **路线决策**：在「单机美西双 ISP 省心流」与「美西 CN2 GIA 线路机 + 同城独享静态 ISP SOCKS5 落地」之间按预算与痛点做算账对比；**若现有双 ISP IP 已养熟且干净够用，明确告知无需为了折腾盲目换机**。
   - **三网与机房防坑**：电信必认 `CN2 GIA`（拆穿搬瓦工 `USCA_2` / DC2 普通直连、DC3 CN2 GT 与 `9929` 换 `9929` 无效平替）；避开 384MB–512MB 超售小机与廉价香港/亚太小鸡。
   - **广播 IP 边界**：向用户讲清广播 IP 不影响 CN2 GIA 速度（适合做中转/大带宽直出），但严禁直接裸连高风控 AI 账号。
   - **静态家宽/ISP 落地避坑**：明确其为 `IP:Port:User:Pass`（非 VPS），必须选美西独享静态（Dedicated Static），**坦诚告知“独享 ≠ 处女 IP”**（先月付买 1 颗用 Clearpath 验货，脏则 24h 换/弃，净则长期续费锁死）；且 AI 域名必须死锁单一落地，严禁 `url-test` / `load-balance` 横跳。
   - **反溢价识破**：对比性价比时主动拆穿带 `aff=` 返佣的 ¥150–¥250/月高客单价常驻款与限速高价家宽，给出同线路 1/3 成本的平替方案。

### 0.2 部署前信息确认（准备上机时一次性问清）

1. **是否已购买 VPS？**
   - **未购买**：结合 [vps-guide.md](./references/vps-guide.md) 推荐 **美西原生双 ISP 单机** 或 **美西 CN2 GIA 线路机 + 静态 ISP 落地** + **Debian 11 / 12 (x86_64)** + 独立公网 IPv4 + 至少 1GB 内存，买好后提供登录凭证即可。
   - **已购买**：收集（能自动读取的优先自动读取，未知项向用户确认）：
     - **SSH 凭证**：IP、端口（默认 22）、用户名（通常 `root`）、密码或私钥路径
     - **是否配置链式 AI 落地**：若为纯 IDC / 广播 IP 线路机，确认是否需要将 Claude / OpenAI / Gemini 固定路由至现有双 ISP 节点或独享静态 ISP SOCKS5 出站
     - **月度流量与重置日**：VPS 月总流量（如 `1TB` / `2TB`）与账单重置日（如每月 `25` 号），用于 Clash 卡片与看板展示剩余流量进度条；**默认单机单订阅全员共享全部流量（不限设备数、最纯净省心），除非用户明确要求拆分为多用户独立配额**
     - **本机加固、看板与 Wi-Fi 优化**：是否顺手自动优化本机 Clash Verge Rev（禁 IPv6、Fake-IP DoH、TUN `Mixed` + `Merge` 并发保活）、一键安装并接入本地 **澄径 Clearpath** 领航看板，以及在 **零 AI 风控影响** 的前提下做一次本机 Wi-Fi / 路由器 5GHz 信道与频宽体检调优

> [!IMPORTANT]
> **安全边界**：SSH 密码、3x-ui 账密、UUID 与 Sub ID 严禁写入 Git 仓库或公开文档，交付后提醒用户存入密码管理器。

---

## Stage 1 · 系统验真、内核调优、冗余 DNS 与 Swap

通过 SSH（优先密钥或 `SSH_ASKPASS`/`expect` 免交互）登录后一次执行：

1. **验真系统、硬件、IP 归属与带宽**：
   ```bash
   cat /etc/os-release | grep PRETTY_NAME
   uname -a && free -h && nproc
   curl -s https://ipinfo.io
   curl -s -o /dev/null -w "CF 25MB down: %{speed_download} B/s (time=%{time_total}s)\n" "https://speed.cloudflare.com/__down?bytes=25000000"
   ```
   记录 `country`、`city`、`org` 用于 Stage 3 节点命名。
2. **写入跨洋 TCP 内核调优**：
   - 将 [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) 写入 `/etc/sysctl.d/99-vps-tuning.conf` 并执行 `sysctl --system`。
   - **防商家镜像高序号覆盖**：部分 VPS 镜像预置 `/etc/sysctl.d/999-sysctl.conf`（如自带 `net.ipv4.tcp_fastopen = 3`），因字典序晚于 `99-vps-tuning.conf` 会在 `sysctl --system` 与重启时静默覆盖调优项。写入后务必执行 `sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time` 实测复核；若被覆盖，用 `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.d/` 定位高序号文件并注释冲突项后重载 `sysctl --system`。
   - **必须热切并持久化主网卡队列为 `fq`**（否则未重启前 BBR 无法精准发包，且部分云镜像重启后网卡早于 sysctl 初始化会退回默认队列）：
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
     systemctl daemon-reload && systemctl enable --now vps-fq-qdisc.service
     tc qdisc show
     ```
   - 关键参数说明：1GB 级小内存保持 `256KB` 默认 / `16MB` 上限缓冲（2GB+ 千兆口可升至 `32MB`）；`tcp_fastopen=0` & `tcp_ecn=0` 避免国内运营商 SYN 黑洞；`tcp_keepalive_time=120` 防止 NAT 静默断连；`tcp_mtu_probing=1` + `tcp_slow_start_after_idle=0` + `tcp_notsent_lowat=16384` 降低交互延迟。
3. **探测并加固 `/etc/resolv.conf` 冗余 DNS（只写入实测可达的上游）**：
   > [!WARNING]
   > 部分机房会屏蔽个别公共 DNS（实测有机房 `1.0.0.1` 100% 不可达）。Xray REALITY 对**每条新连接**都会解析一次伪装目标，若 `resolv.conf` 掺入不可达上游并启用 `rotate`，约 1/3 的解析会先等满超时，表现为「新开网页/AI 请求随机慢 2 秒」。因此必须先探测、只保留可达者、按优先级顺序写入且**不使用 `rotate`**。
   ```bash
   command -v dig >/dev/null || apt-get install -y -qq dnsutils >/dev/null 2>&1
   GOOD_DNS=""
   for ns in 1.1.1.1 8.8.8.8 1.0.0.1 8.8.4.4 9.9.9.9; do
     ok=0; for i in 1 2 3; do dig +time=1 +tries=1 @"$ns" www.cisco.com A >/dev/null 2>&1 && ok=$((ok+1)); done
     [ "$ok" -eq 3 ] && GOOD_DNS="$GOOD_DNS $ns"
   done
   echo "reachable upstreams:$GOOD_DNS"
   if [ -n "$GOOD_DNS" ]; then
     # 若为 resolvconf / systemd-resolved 管理的软链接，先解除，避免 DHCP 续约覆盖
     [ -L /etc/resolv.conf ] && rm -f /etc/resolv.conf
     { for ns in $(echo $GOOD_DNS | cut -d' ' -f1-3); do echo "nameserver $ns"; done
       echo "options timeout:1 attempts:2"; } > /etc/resolv.conf
   fi
   for i in 1 2 3 4 5 6; do s=$(date +%s%N); getent ahostsv4 www.cisco.com >/dev/null; echo "$(( ($(date +%s%N) - s) / 1000000 ))ms"; done  # 每次都应 < 100ms
   ```
   记录 `GOOD_DNS` 中前两个上游，Stage 3 的 Xray 内置 DNS 复用它们。
4. **小内存自动加 1GB Swap**：检查 `swapon --show`，若无 Swap 且磁盘充足，创建 1GB `/swapfile`（`chmod 600`、`mkswap`、`swapon` 并写入 `/etc/fstab`）。
5. **检查端口**：确认 `443/tcp` 未被占用。

---

## Stage 2 · 非交互安装 3x-ui 面板

1. 安装依赖：`apt-get update && apt-get install -y curl wget sqlite3 jq tar tzdata openssl ca-certificates`
2. 非交互安装最新官方 3x-ui：
   ```bash
   curl -Ls https://raw.githubusercontent.com/mhsanaei/3x-ui/master/install.sh -o /tmp/3x-ui-install.sh
   export DEBIAN_FRONTEND=noninteractive XUI_NONINTERACTIVE=1 XUI_SSL_MODE=none XUI_DB_TYPE=sqlite XUI_SERVER_IP="<VPS_IP>" XUI_ENABLE_FAIL2BAN=false
   bash /tmp/3x-ui-install.sh
   ```
3. 从输出或 `/etc/x-ui/install-result.env` 提取 `Username`、`Password`、`Port`、`WebBasePath`、`Access URL`、`API Token`。
4. 确认 `systemctl is-active x-ui` 为 `active`，面板端口与订阅端口（默认 `2096`）已监听。

---

## Stage 3 · 部署纯 TCP VLESS + Reality + Vision 与安全加固

统一使用 **纯 TCP `VLESS + Reality + Vision (443/tcp)`**——每条连接独立 TCP 互不连坐、零白天 UDP QoS 断流、全端免脚本开箱即稳。

1. **自动优选低延迟 Reality 伪装目标**（避开 `www.apple.com`，强制 `-4` 防纯 IPv4 机浪费 2s 回退）：
   - 实测 `www.cisco.com`、`www.oracle.com`、`www.shopify.com`、`www.microsoft.com`、`aws.amazon.com`、`www.datadoghq.com`：
     ```bash
     curl -4 -sI --http2 --tlsv1.3 --max-time 3 -w "code=%{http_code} ver=%{http_version} t_conn=%{time_connect} t_tls=%{time_appconnect}\n" -o /dev/null "https://$d"
     ```
   - 选择 `HTTP 200`、`HTTP/2`、`TLS 1.3` 且 `t_conn` 最低的域名作为 Reality `target` / `serverNames`。
2. **静态极简命名**：
   - 基于 `ipinfo.io` 生成 `"<国旗Emoji> <City> · Dual ISP"`（如 `🇺🇸 Los Angeles · Dual ISP`，非双 ISP 用 `Native` 或 `VPS`），写入入站 `remark` 与 `settings.subTitle`。
   - `settings.remarkTemplate` 固定为 **`{{INBOUND}} · Reality`**（严禁写入动态流量变量，以免破坏 Clash `store-selected` 记忆；剩余流量由 `Subscription-Userinfo` 进度条展示）。
   - *写入 SQLite 时使用 Python ASCII Unicode 转义防止终端 Emoji 乱码。*
3. **生成密钥与共享凭证（默认单订阅，按需才拆分）**：
   - 调用 `GET http://127.0.0.1:<PANEL_PORT>/<WEB_BASE_PATH>/panel/api/server/getNewX25519Cert`（Header: `Authorization: Bearer <API_TOKEN>`）生成 Reality `privateKey` / `publicKey`。
   - **默认创建 1 个统一共享客户端**（`email: "Shared"`，生成 1 组 `UUID` `/proc/sys/kernel/random/uuid` 与 16 位 `Sub ID` `openssl rand -hex 8`，多设备/多人共用同一条万能订阅）；**仅当用户明确要求拆分多成员额度时**，再按人生成独立 `UUID`/`Sub ID`。生成 2 个 `Short IDs`（`openssl rand -hex 4`、`openssl rand -hex 8`）。
4. **创建入站并写入生产级 Xray 配置**：
   - 入站参数：`vless` · `443/tcp` · `reality` · uTLS `chrome` · `spiderX: "/"`；客户端 `enable: true`、`flow: "xtls-rprx-vision"`、`limitIp: 0`（不限同时在线设备数）。
   - **入站 `streamSettings.sockopt`**（20s 淘汰僵尸 Socket 触发秒重连）：
     ```json
     "sockopt": {
       "tcpFastOpen": false,
       "tcpNoDelay": true,
       "tcpKeepAliveIdle": 60,
       "tcpKeepAliveInterval": 15,
       "tcpUserTimeout": 20000,
       "tcpcongestion": "bbr"
     }
     ```
   - **流量配额与自动重置**：按用户提供的月总流量或面板已有配置以字节写入 `totalGB`（如 `2000GB = 2147483648000`），同步更新 `inbounds`、`clients`（`total_gb`, `traffic_reset='monthly'`, `traffic_reset_day`）与 `client_traffics`（`total`, `reset_day`）。
   - **强化 `settings.xrayTemplateConfig`**（**防断流红线**：新装 3x-ui v3.12+ 首次启动时 `settings` 表可能尚未写入 `xrayTemplateConfig`，**严禁从 `{}` 局部拼装写回**，否则会丢失 `outbounds`、`api`、`stats` 与 `inbounds[tag=api]`，出现 `xray run -test` 通过但实际 100% 断流的隐蔽故障；若查询为空必须先完整初始化标准模板，包含 `direct` / `blocked` 出站、`api`、`stats` 与 `dokodemo-door` API 入站）：
     1. 内置缓存 DNS：`"dns": {"servers": ["1.1.1.1", "8.8.8.8"], "queryStrategy": "UseIPv4", "disableCache": false}`（`servers` 必须替换为 Stage 1 实测可达的 `GOOD_DNS` 前两个上游）
     2. 长连接 Policy：`policy.levels.0` 写入 `"handshake": 4, "connIdle": 600, "uplinkOnly": 2, "downlinkOnly": 5`（保留 `statsUser*`）
     3. 路由防 BT：`{"type":"field","protocol":["bittorrent"],"outboundTag":"blocked"}`（保留 `api` 与 `geoip:private` 规则）
     4. 纯 IPv4 出站保活：无 IPv6 出口的 VPS 在 `direct`（`freedom`）出站的 `streamSettings.sockopt` 中配置 `"domainStrategy": "UseIPv4"`、`tcpNoDelay: true`、`tcpKeepAliveIdle: 60`、`tcpKeepAliveInterval: 15`（切勿写在已废弃的 `settings.domainStrategy` 中，确保 Xray 26+ 零警告）
     5. （路线 B · 线路机服务端 AI + Google 分流落地，按需启用，完整避坑与排障决策树必读 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md)）在 `outbounds` 追加 `block`（`blackhole`）及落地出站（机房间零丢包优先 `sing-box` Shadowsocks 2022 `2022-blake3-aes-128-gcm`；**若机房间实测存在 `>=5%` 丢包或绕路，必须升级为原生 `Hysteria 2 + force-brutal`**——落地 `sing-box` 开 `hysteria2` + 自签 ECDSA 证书 + `ipv4_only` DNS 缓存，前置 `Xray 26.x` 用 `protocol: "hysteria"` + `pinnedPeerCertSha256` + `finalmask.quicParams`，切忌用 TCP Mux）；Reality 入站开启 `sniffing: {enabled: true, destOverride: ["http","tls","quic"], routeOnly: true}`；在 `routing.rules` 紧接 `api` 规则之后依次写入：① `udp 3478,19302 -> block`（堵死 WebRTC STUN 双出口不一致，**严禁全量 UDP 走落地**）；② Google 防送中域名（`geosite:google`、`googleapis.cn`、`xn--ngstr-lra8j.com`、`gvt1.com`、`gvt2.com`、`ggpht.com`）+ 海外 AI 域名（`geosite:openai`、`geosite:anthropic`、`claude.ai`、`claude.com` 等）+ 双通道探针 `ip: ["1.1.1.1/32"]`（避免 ClaudeShield 告警，且收紧落地 UFW 前须同步迁移所有指向旧落地端口的规则）。部署后必做四路端到端验真：`claude.ai/cdn-cgi/trace` 与 `1.1.1.1/cdn-cgi/trace` 均返回落地 IP，`www.cloudflare.com/cdn-cgi/trace` 返回线路机直出 IP，`services.googleapis.cn/generate_204` 返回 `204`。
5. **最小暴露安全加固（UFW + Fail2ban）**：
   - 安装 `ufw` 与 `fail2ban`，仅放行 SSH 端口、`443/tcp`、订阅端口（`2096/tcp`）、面板端口（`<PANEL_PORT>/tcp`），再执行 `ufw --force enable && systemctl enable ufw`。
   - `/etc/fail2ban/jail.local` 守护实际 SSH 端口，显式配置 `backend = systemd`、`bantime = 1h`、`findtime = 10m`、`maxretry = 5`。
   - （可选进阶 · 面板零公网暴露）看板在配置 SSH 体检私钥后会自动经 `ssh -L` 加密隧道访问面板 API，因此面板端口可以不对公网放行：执行 `ufw delete allow <PANEL_PORT>/tcp`，浏览器管理时先 `ssh -N -L 2053:127.0.0.1:<PANEL_PORT> root@<VPS_IP>`，再打开 `http://127.0.0.1:2053/<WEB_BASE_PATH>`。仅在用户同意改变浏览器访问方式时执行。
6. **服务端核验**：
   - `/usr/local/x-ui/bin/xray-linux-amd64 run -test -c /usr/local/x-ui/bin/config.json` → `Configuration OK`
   - **必查出站非空**：`jq -e '.outbounds | map(.tag) | index("direct") != null and index("blocked") != null' /usr/local/x-ui/bin/config.json`（拦截 `outbounds: []` 静默黑洞）
   - 确认 `tc qdisc show` 为 `fq`、`ss -tulpn` 监听 `443/tcp`、`ufw status` 与 `fail2ban-client status sshd` 正常。

---

## Stage 4 · 配置全平台万能订阅与防泄露分流

利用 3x-ui v3.11+ 原生 Clash/Mihomo 订阅（无需 subconverter）：

1. **写入 SQLite `/etc/x-ui/x-ui.db` 的 `settings` 表**：
   - `subEnable = 'true'`，`subPort = '2096'`
   - `subClashEnable = 'true'`，`subClashPath = '/mihomo/'`
   - `subClashEnableRouting = 'true'`，`subClashAutoDetect = 'true'`，`subClashRemoteDNS = 'true'`
   - `subTitle`：提前写入静态标题（确保首次导入自动命名卡片）
   - `remarkTemplate = '{{INBOUND}} · Reality'`
   - `subClashRules`：顶部写入 `IP-CIDR,<VPS_IP>/32,DIRECT,no-resolve`，紧接 [mihomo-rules.yaml](./references/mihomo-rules.yaml) 全部规则（禁代理内 QUIC UDP/443 + 全系海外 AI 强制代理 + Google Play CDN + 国内直连且 **所有 `GEOIP` 强制带 `,no-resolve`** 保住 Fake-IP `<1ms` 秒发；`MATCH,PROXY` 由面板兜底）。
   - **单机纯净原则**：默认一机一链直连，不主动引入多机分流（若用户确有备机，AI 服务严禁 `load-balance` 或激进 `url-test`，仅可用高粘性 `fallback`）。
2. **公网地址输出避坑**：不要设置 `subDomain`（否则本机 `127.0.0.1` 验真报 `403`）；在 `inbounds` 表设置 `share_addr_strategy = 'custom'`、`share_addr = '<VPS_IP>'`。
3. **清理临时文件并重启**：
   ```bash
   rm -f /tmp/3x-ui-install.sh /tmp/inbound.json /tmp/cookies.txt
   systemctl restart x-ui
   ```
4. **双端验真**：
   - VPS 本机：`curl -s http://127.0.0.1:2096/mihomo/<SubID>` 确认 YAML 合法、节点名静态、含禁 QUIC 规则、`server` 为公网 IP。
   - 用户本机外网：
     - `curl -sI -A "clash-verge/v2.5.10" http://<VPS_IP>:2096/<subPath>/<SubID>` → `200 OK`、`application/yaml`、含 `Profile-Title` 与 `Subscription-Userinfo`
     - `curl -sI -A "Shadowrocket/2400" http://<VPS_IP>:2096/<subPath>/<SubID>` → `200 OK`、`text/plain`（Base64 VLESS）
     - `nc -vz -G 5 <VPS_IP> 443` 确认 `443/tcp` 可达。

---

## Stage 5 · 交付、本机 Clash Verge Rev 加固、看板自动接入与速查排障

1. **清晰交付**：
   - **全平台万能订阅（首选）**：`http://<VPS_IP>:2096/<subPath>/<SubID>`（自动识别 Clash Verge Rev / FlClash / Stash 下发完整 YAML；Shadowrocket / v2rayNG 下发 Base64 VLESS）
   - **强制 Clash YAML 备用链**：`http://<VPS_IP>:2096/mihomo/<SubID>`
   - **移动端要点**：iPhone 小火箭路由选「配置」并关 IPv6；安卓 FlClash 开 Fake-IP 覆写并关 IPv6；支持多设备同时在线。
   - 附 3x-ui 管理后台地址、账密及核验摘要，提醒妥善保存。
2. **本机 Clash Verge Rev 自动加固（macOS 默认路径 `~/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev/`）**：
   - 在**单条脚本内**完成：优雅退出 → 备份配置 → 修改 → 刷新 DNS 缓存 → 重新启动（防止中途断网失联）：
     1. 锁定 `ipv6: false`、`tun.strict-route: true`、`tun.stack: mixed`（切勿使用 `mips`）、`dns-hijack: [any:53, tcp://any:53]`；
     2. 将 [clash-verge-merge.yaml](./references/clash-verge-merge.yaml) 写入当前订阅绑定的 `profiles/<merge_uid>.yaml`（永久开启 `tcp-concurrent`、15s 保活与 `sniffer`）；
     3. 在 `verge.yaml` 开启 `enable_dns_settings: true`，按 [clash-verge-dns.yaml](./references/clash-verge-dns.yaml) 写入 `dns_config.yaml`；
     4. 执行 `dscacheutil -flushcache` 并 `open -a "Clash Verge"`。
   - **切换新主订阅防断网护栏（必做）**：向已有 Clash Verge Rev 添加并切换新主订阅时，必须先在断网前拉取新订阅 YAML，随后在**单条脚本内**完成「退出 → 备份 `profiles.yaml` → 写入新 profile 并切换 `current` → 刷新 DNS 并重启 → 等待 5s 校验 `curl -4 --max-time 8 https://ipinfo.io/ip` 等于新 `<VPS_IP>`；**若不匹配则立即自动回滚至原 `current` UID 并重启**」，确保绝不把用户留在断网状态。
   - **端到端验真**：经 Mihomo Unix Socket（`/var/run/clash-verge-service/users/<UID>/verge-mihomo.sock`）核验配置生效；验证 `curl -4 https://ipinfo.io/ip` 为 VPS IP、`curl -6 --max-time 3 https://ipinfo.io/ip` 无 IPv6 泄露、`https://www.baidu.com` 直连 `200 OK`、`https://api.anthropic.com` 稳定连通。
   - **日常最优开关**：TUN ✅开（`Mixed`）、系统代理 ❌关、DNS 覆写 ✅开、IPv6 ❌关、统一延迟 ✅开、模式 **规则（Rule）**。
3. **Stage 5.5 · 本地领航看板一键安装、免密体检与自动纳管（Zero-Touch Handoff）**：
   - **① 自动检测并安装看板 App**（macOS `/Applications/Clearpath.app`）：
     - 若尚未安装：优先从 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 拉取最新安装包，或在本仓库 `app/` 目录本地打包安装。已安装旧版时优先使用应用内更新：
       ```bash
       cd app && pnpm install && pnpm tauri build --bundles app
       if [ ! -e "/Applications/Native ISP Cockpit.app" ] && [ ! -e "/Applications/Clearpath.app" ]; then
         cp -R "src-tauri/target/release/bundle/macos/Clearpath.app" "/Applications/Clearpath.app" && xattr -cr "/Applications/Clearpath.app"
       fi
       ```
     - 安装后看板内置 `tauri-plugin-updater`，后续仓库推送新版本 GitHub Release Tag 时自动检测并支持应用内一键验签更新。
   - **② 写入专用 SSH 体检公钥（让看板「内核深度体检」与「IP 养护雷达」一键免密可用）**：
     - 在本机生成独立私钥 `~/.ssh/id_ed25519_native_isp`（若不存在），并将对应 `.pub` 追加到 VPS `/root/.ssh/authorized_keys`（`chmod 600`）。
   - **③ 执行 Zero-Touch 安全交接并拉起看板**：
     - 调用 [cockpit-handoff.sh](./scripts/cockpit-handoff.sh)（Windows 使用 [cockpit-handoff.ps1](./scripts/cockpit-handoff.ps1)）将节点交接清单以 `chmod 600`（Windows 当前用户 ACL）原子写入 `~/.local/share/clearpath/inbox/`（Clearpath 同时向后兼容监听旧 `~/.local/share/native-isp-vps/inbox/`）：
       ```bash
       bash scripts/cockpit-handoff.sh <<'EOF'
       {
         "name": "🇺🇸 <CITY> · Dual ISP",
         "flag": "🇺🇸",
         "city": "<CITY>",
         "ispTag": "Dual ISP",
         "host": "<VPS_IP>",
         "vlessPort": 443,
         "panelUrl": "http://<VPS_IP>:<PANEL_PORT>/<WEB_BASE_PATH>",
         "apiToken": "<API_TOKEN>",
         "panelUsername": "<PANEL_USER>",
         "panelPassword": "<PANEL_PASS>",
         "subUrl": "http://<VPS_IP>:2096/<subPath>/<SubID>",
         "mihomoSubUrl": "http://<VPS_IP>:2096/mihomo/<SubID>",
         "realityTarget": "<REALITY_SNI>",
         "monthlyTotalGb": 2000,
         "resetDay": 25,
         "sshPort": <SSH_PORT>,
         "sshUser": "root",
         "sshKeyPath": "$HOME/.ssh/id_ed25519_native_isp",
         "source": "ai-handoff"
       }
       EOF
       open "/Applications/Clearpath.app"
       ```
     - 看板会在 1 秒内捕获该文件、将 `apiToken`/`panelPassword` 以 `0600` 权限原子保存至本地 `~/.config/clearpath/secrets.json` 并**覆零粉碎临时文件**，随后立即点亮状态栏实时网速、延迟与月度配额监控（原色钛合金 / 曜石黑双皮肤可一键切换）。
     - **多节点置顶为主网络环境**：Clearpath 启动时默认将 `~/.config/clearpath/nodes.json` 中第 1 项（索引 `0`）设为当前活跃主节点。若新增节点需作为主环境，待 Handoff 自动导入完成后，可将其在 `nodes.json` 中调整至索引 `0` 并重启看板，即可持久化默认置顶。
   - **④ 反向自愈闭环**：当用户从 Clearpath「内核深度体检」「Wi-Fi 医生」或「IP 养护」页复制「脱敏 AI 修复/调优诊断包」发来时，自动区分归因：VPS 侧漂移项（如 `qdisc != fq`、`DNS 上游不可达`、`Xray 路由未防 BT`、`ipv6Leak=true`、`Swap 未配置`、`面板 API 明文 HTTP`）执行 Stage 1 / Stage 3 / Stage 5 / Stage 5.5 定点修复；本机 Wi-Fi / 路由器问题严格遵守 AI 风控零改动红线执行 Stage 6；IP 送中 / DNSBL 黑名单 / AI 风控盾异常执行 Stage 7。
4. **3 步断流/超时速查**：
   1. 查本机第一跳（Wi-Fi）：确认未掉回 `2.4GHz`、网关 Ping 抖动正常（< 5ms）、无贴脸光猫同频干扰（看板「Wi-Fi 医生」可 6 秒一键验真）；
   2. 查客户端：确认 `tun.stack` 为 `mixed`、存在 `AND,((NETWORK,UDP),(DST-PORT,443)),REJECT` 规则、`Merge` 的 `tcp-concurrent` 与 `keep-alive-idle: 15` 已生效；
   3. 查 VPS 内核与 DNS：确认 `tc qdisc show` 为 `fq`、`tcp_fastopen=0`、`tcp_ecn=0`、`tcp_keepalive_time=120`；`resolv.conf` 中每个上游都可达且无 `rotate`（连续 6 次 `getent ahostsv4 <REALITY_SNI>` 均 < 0.1s；任何一次 ≈1–2s 即为坏上游）、Xray 内置缓存 DNS 只用可达上游、`free -h` 内存与 Swap 健康。

---

## Stage 6 · 本机 Wi-Fi 与路由器深度调优（AI 风控零改动）

> 解决「到底卡在家里 Wi-Fi 还是海外 VPS」的最后一公里难题：严格串行体检、P0/P1/P2 降速元凶定位、本机零风险调优与路由器 5GHz/160MHz/OFDMA 优化，**全程零改动代理 TUN 与节点，100% 不影响 Claude / ChatGPT / Gemini 等海外 AI 风控环境**。

### 核心铁律（必须遵守）

1. **严格串行，禁止并行测速**：Wi-Fi 射频扫描、路由/TUN/服务顺序检查、30 包 Ping、DNS 解析测速、5 跳路由追踪、`networkQuality` 吞吐/RPM 测试必须**逐项串行**执行，绝不同步并发跑测速与 Ping。
2. **AI 风控零改动红线**：
   - 若检测到代理 TUN 网卡（`utun*`、`198.18.0.0/15` Fake-IP、Clash Verge Rev / Mihomo / Sing-box / Surge），**未经用户明确同意，严禁关闭 TUN、严禁改动代理规则/落地节点、严禁修改 WAN/PPPoE/IPv6、严禁重启路由器或光猫**。
   - 在 TUN 透明接管 53 端口 DNS（Fake-IP）的前提下，**不要多此一举修改底层系统 DNS**（收益为零且增加变量）。
   - 仅聚焦本机与路由器无线物理层：Wi-Fi 服务优先级置顶、5GHz 最干净信道、160MHz/80MHz 频宽、OFDMA/MU-MIMO、关闭贴脸光猫 Wi-Fi 干扰源。
3. **实事求是归因**：对比优化前后数据时，明确区分「本地 Wi-Fi 物理层改善（协商速率、下行吞吐、网关 Ping 抖动）」与「远端 VPS / 晚高峰跨洋 TLS 波动」，不夸大、不掩盖。

### 5 步调优闭环

1. **严格串行基线体检（4 阶段）**：
   - 完整跨平台命令见 [wifi-doctor-commands.md](./references/wifi-doctor-commands.md)；macOS 可直接运行 [scripts/mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh)（或在 Clearpath 看板「Wi-Fi 医生」页点击「深度体检 + RPM」直接拿到结构化报告）。
   - 采集 4 阶段数据：① Wi-Fi 射频参数（PHY、频段、信道/频宽、RSSI/Noise/SNR、协商速率、MCS）+ 周边 5GHz 各频段块（`36-48` / `52-64 DFS` / `149-161`）占用与贴脸强干扰源（`-30 ~ -45 dBm` 多为光猫自带 Wi-Fi）；② 路由/TUN 在线状态与网络服务顺序；③ 网关 + `223.5.5.5` + `1.1.1.1` + `8.8.8.8` 30 包串行 Ping、DNS 耗时与 5 跳追踪；④ 上下行吞吐与负载延迟 Bufferbloat / RPM（macOS `networkQuality -v`）。
2. **输出 P0 / P1 / P2 降速元凶排行榜（每条附实测铁证）**：
   - **P0**：2.4GHz 误连或 DFS 回落、极弱信号（SNR < 20 dB）丢包、网关高抖动、或 TUN/规则误绕路导致空载/负载延迟飙升。
   - **P1**：5GHz 同频严重拥堵（含贴脸光猫 Wi-Fi）、近距离卡在 80MHz 未释放千兆潜力、OFDMA 关闭、严重 Bufferbloat（RPM < 300）。
   - **P2**：Wi-Fi 网卡优先级被虚拟网卡/雷电桥接压在下面、路由器低端软 QoS 关闭了硬件 NAT 加速。
3. **电脑端零风控优化（先征求确认或由用户在看板一键执行）**：
   - 将 `Wi-Fi` 移至网络服务顺序第 1 位（macOS：`networksetup -ordernetworkservices "Wi-Fi" ...`；Windows：`Set-NetIPInterface -InterfaceAlias "WLAN" -InterfaceMetric 5`），执行后立刻校验 `utun*` 隧道纹丝不动。
   - 若因 DFS 切换卡在 `2.4GHz`，执行安全重连切回 `5GHz` 并等待 10–15 秒避开刚关联期扫描毛刺。
4. **路由器端无线调优（指引或浏览器代操作）**：
   - 严格参考 [router-tuning-guide.md](./references/router-tuning-guide.md) 的 5GHz 信道/频宽决策树与品牌后台路径；若用户提供后台密码要求代操作，仅通过浏览器子代理执行且**严守 4 条安全红线**（❌ 不改 WAN/PPPoE/MAC/IPv6 · ❌ 不改 SSID/密码 · ❌ 不重启/重置 · ❌ 不盲关访客/IoT）。
   - 无线目标：切换至最干净 5GHz 信道（同室强信号 + Wi-Fi 6/7 且 `52-64` 干净时优选 `52 DFS + 160MHz`；隔墙或高干扰锁定非 DFS + `80MHz`）；开启 `OFDMA` / `MU-MIMO` / `Beamforming`；关闭会禁用硬件 NAT 的普通软 QoS（仅梅林/OpenWrt/UniFi 等高阶路由按需开 SQM CAKE）。
5. **DFS 防回落校验 + 串行复测 + 优化前后硬核对比表**：
   - > [!IMPORTANT]
     > 切到 `52-64 DFS` 信道后路由器会进行 **60–90 秒雷达检测（CAC）**，双频合一设备易自动掉回 `2.4GHz`。复测前必须先校验当前频段确认为 `5GHz` 与目标频宽（否则先重连 `en0`），并等待 **10–15 秒** 避开关联初期离信道扫描毛刺。
   - 串行重跑 `scripts/mac-wifi-diag.sh --quick`（或 Clearpath 看板复测），输出含百分比变化幅度的**优化前后硬核对比表**（信道/频宽、OFDMA、物理协商速率、信号/底噪、上下行吞吐、网关与国内外 30 包 Ping 均值/峰值/抖动、负载延迟/RPM、代理 TUN 与 AI 风控零影响校验）。

---

## Stage 7 · 独享 IP 科学养护、防“送中”与官方合规纠偏 SOP

> 独享双 ISP IP 的纯净度不是靠“刷”出来的，而是靠**零噪音、零污染、零泄露**守出来的。本阶段固化科学养护铁律、源头 5 条防污染红线，以及被误标“送中”或误入黑名单时的官方合规纠偏流程。

### 1. 科学养护铁律（严禁 `curl` 刷流量反噬）

- **严禁在 VPS 上部署任何定时 `curl` / Python 脚本去高频访问 Google Search、银行、电商或流媒体站点来“假装真人养 IP”**。
- **反噬机制**：命令行 `curl` 携带赤裸的 OpenSSL JA3 / HTTP/2 指纹，既没有真实浏览器渲染与 Cookie 生命周期，又极易在周期性请求中撞上 Cloudflare / Akamai WAF 挑战页，反而被风控引擎打上 **自动化爬虫 / 机器人** 标签，直接推高 IP 欺诈分并连累高价值的 **Claude / ChatGPT / Gemini** 账号。
- **正确姿态**：保持真实日常低噪使用 + 借助 **Clearpath「IP 养护雷达」** 每日一次极低频只读观测（`ipapi.is` 双 ISP / DoH 5 大 DNSBL / Google 防送中三核 / AI 平台风控盾 / 出站 25 端口），做到早发现、不折腾。

### 2. 源头防污染与防“送中” 5 条红线

1. **移动端位置隔离（头号防送中红线）**：使用独享节点期间，关闭手机 **Google 位置记录（Timeline / 位置信息记录）** 以及 Google Maps 等非必要 App 的后台定位权限，避免手机采集的国内 GPS 坐标或周边国内 Wi-Fi BSSID 经独享代理回传 Google，将干净美西 IP 喂成“送中”（CN）。
2. **链路防泄露**：全端严守纯 TCP `VLESS + Reality + Vision`、禁用 IPv6、禁用代理内 QUIC `UDP/443`、开启 Clash Fake-IP DNS 覆写，杜绝真实本土出口或 DNS 特征泄露。
3. **阻断 P2P / BT 污染**：确保服务端 Xray 路由包含 `{"type":"field","protocol":["bittorrent"],"outboundTag":"blocked"}`（Clearpath「内核体检」第 11 项自动核验），彻底阻断迅雷 / qBittorrent 等 P2P 流量经 VPS 出口触发版权投诉或黑名单封禁。
4. **邮件端口防滥用**：保持出站 `TCP 25` 端口默认封堵（不可被利用发垃圾邮件），杜绝因木马或误配置中继邮件而被拉入 Spamhaus / Barracuda 等 DNSBL 黑名单。
5. **独享低噪纪律**：绝不将独享节点混入公共订阅池、合租机场或多人滥用群组，绝不在该出口上运行端口扫描、批量爬虫或高并发压测脚本。

### 3. 可选移动端防定位上报 Mihomo 扩展规则（按需启用）

> [!NOTE]
> 默认 [mihomo-rules.yaml](./references/mihomo-rules.yaml) **不强制拦截** Google 定位域名，以免影响正常地图导航与定位分享。**仅当移动端已发生 Google 送中、且用户希望在保留代理的同时阻断后台位置记录上报时**，再按需在移动端覆写规则顶部添加以下 2 条规则：

```yaml
# 可选按需：仅在移动端遭遇 Google 送中且无需 Google 位置记录时启用
- DOMAIN,locationhistory-pa.googleapis.com,REJECT
- DOMAIN,geomobileservices-pa.googleapis.com,REJECT
```

### 4. 异常预警与官方合规纠偏 SOP

当 Clearpath「IP 养护雷达」告警 **Google 送中（CN / google.cn）**、**DNSBL 黑名单命中** 或 **Claude / ChatGPT / Gemini 出现风控盾**（或用户粘来脱敏 AI 诊断修复包）时，按以下 3 步处置：

1. **先查源头止血（不堵漏洞，申诉回来还会再脏）**：
   - 检查是否近期有手机连着节点开启了 Google 后台定位 / Timeline；
   - 核对 Clearpath「防泄露盾」确认 `IPv6 零泄露` 与 `禁 QUIC` 生效；
   - 核对 Clearpath「内核体检」第 11 项确认 `Xray 路由防 BT 污染` 通过，且「IP 养护」中出站 `TCP 25` 端口为封堵状态。
2. **Google 送中官方纠偏**：
   - 在 Clearpath「IP 养护」页点击 **复制官方纠偏申诉信息**（自动汇总纯净归属国、城市、ASN 与脱敏核验摘要）；
   - 打开 Google 官方 IP 位置报错表单 [`https://support.google.com/websearch/workflow/9308722`](https://support.google.com/websearch/workflow/9308722)，提交该独享 IP 的正确归属地区（通常数天至两周内由 Google 自动刷新生效，期间切勿反复刷量）。
3. **DNSBL 黑名单 / 情报库误伤申诉**：
   - 先核验 Clearpath 已自动过滤的 Spamhaus `127.255.255.*` 策略码，确认属于**真实命中**（而非公共 DNS 解析器策略拦截）；
   - 通过 Clearpath「IP 养护」内置官方链接直达对应名单（Spamhaus / Barracuda / SpamCop / AbuseIPDB 等）核查具体触发原因，确认出口已完全静默无滥用后再按官方指引提交除名（Delist）申请。
