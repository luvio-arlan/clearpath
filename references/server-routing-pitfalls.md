# 服务端解耦分流、AI/Google 防风控与机房间抗丢包极致调优手册

> **AI Agent 速读导引（Machine-Actionable Playbook · SSOT）**
> - **适用架构（路线 B）**：`全端设备（零改动原订阅） → 高速 CN2 GIA 前置机（3x-ui + Xray 26.x） → 干净双 ISP 纯落地机（sing-box 1.14+ · Hysteria 2 Brutal / SS2022）`
> - **核心目标**：仅将 **Google（含 Play 下载防送中）**、**海外高风控 AI（Claude / OpenAI / Gemini 等）** 与 **双通道探针（`1.1.1.1/32`）** 死锁分流至干净落地机；其余大流量由高速线路机直出；全程不改手机/电脑订阅，不泄露任何密钥。
> - **安全红线**：本文档所有示例均使用占位符（`<RELAY_IP>` / `<EXIT_IP>` / `<SSH_PORT>` / `<HY2_PORT>` / `<SS_PORT>` / `<HY2_PASS>` / `<SS_PASS>` / `<CERT_SHA256>`）。真实密钥一律在落地机本地生成并经加密通道注入，严禁明文打印或提交仓库；TLS 必须使用 `pinnedPeerCertSha256` 证书指纹钉扎，**严禁 `allowInsecure: true`**。

---

## 一、5 条架构铁律（AI 执行前置约束）

1. **出口死锁，严禁轮换**：高风控 AI 与 Google 出站必须绑定单一固定落地 IP，**严禁**负载均衡、`url-test` 或自动故障切换。
2. **最小流量原则**：落地机只承接 Google、海外 AI 域名与双通道风控探针（`1.1.1.1/32`），其余所有流量保持前置机直出，防止低配高纯净度落地机流量耗尽。
3. **严禁“全量 UDP 走落地机”**：修 WebRTC 泄露只需拦截 STUN 探测端口（`UDP 3478,19302 -> block`），切忌把所有 UDP 转发给落地机。
4. **先热备 → 预校验 → 再重启 → 四路验真**：修改 3x-ui 前必须对 SQLite 做 WAL 热备；写入前与重启后均须通过 `xray run -test`；落地机变更前须通过 `sing-box check`；重启后必做四路双出口对比验证。
5. **最小攻击面**：落地机 UFW 仅放行 `<SSH_PORT>/tcp` 与来自 `<RELAY_IP>` 的专属转发端口，其余公网入站一律 `deny`。

---

## 二、机房间传输协议选型（先测后选，拒绝拍脑袋）

部署前先在**前置机与落地机双向执行** `mtr -n -r -c 5 <对方IP>`，按机房间真实链路质量选型：

| 机房间双向实测 | 推荐协议 | 核心原因 | 实测表现 |
| :--- | :--- | :--- | :--- |
| **同城直连、往返 `< 20ms` 且双向丢包 `< 5%`** | **Shadowsocks 2022**（`2022-blake3-aes-128-gcm`，TCP + `sockopt` 保活） | 协议极简、CPU/内存占用最低、无额外封装开销 | 稳定低延迟 |
| **跨运营商 BGP 绕路、往返 `>= 20ms` 或任一方向丢包 `>= 5%`** | **原生 Hysteria 2 + `force-brutal`**（`Xray 26.x` ↔ `sing-box 1.14+`） | **0-RTT 持久 QUIC 隧道**消灭 1s TCP SYN 重传；**独立流零队头阻塞**；Brutal 丢包补偿穿透 20% 丢包。**切忌改用 TCP Mux**（会引发严重队头阻塞） | 同 20% 丢包链路 A/B 实测：`claude.ai` `>500ms` 卡顿 `6/15 → 0/15`，最差 `4318ms → 449ms`，10MB 下载从超时（2.3 Mbps）提升至 **`60.4 Mbps`**（保留 SS2022 作冷备） |

---

## 三、十二大实战血泪避坑清单

### A. Google 与 AI 防风控（坑 1–3）

#### 坑 1：Google Play 下载永远卡「等待中…」（代理日志全绿却下不动）
- **根因**：高速 CN2 GIA 线路机多为广播 IP，若 Geofeeds / 位置声明漂移，Google DNS 会将该段判定为中国大陆，导致 `services.googleapis.cn` 与下载节点 `rr*.xn--ngstr-lra8j.com` 解析到北京黑洞节点（`203.208.x.x`）。
- **铁律解法**：
  1. 在前置机路由最前面将以下 6 条 Google 域名死锁导向干净美西落地机：
     `geosite:google`、`domain:googleapis.cn`、`domain:xn--ngstr-lra8j.com`、`domain:gvt1.com`、`domain:gvt2.com`、`domain:ggpht.com`。
  2. 客户端保持禁代理内 QUIC（`UDP 443 REJECT`），移动端使用**规则模式**（严禁全局模式）。
  3. 生效后在手机 **系统设置 → 应用 → Google Play 商店 → 强制停止 + 清除缓存** 再重新下载。

#### 坑 2：WebRTC 暴露前置机 IP，导致「TCP 出口 ≠ UDP 出口」
- **根因**：浏览器 WebRTC 通过 UDP `3478` / `19302` 向 STUN 服务器探测公网 IP，该流量无域名信息，绕过域名分流直接从前置机直出。
- **铁律解法**：确保 `outbounds` 含 `{"tag": "block", "protocol": "blackhole"}`，并在 `routing.rules` **业务规则最前面**加入：
  ```json
  { "type": "field", "network": "udp", "port": "3478,19302", "outboundTag": "block" }
  ```

#### 坑 3：收紧落地机 UFW 后，ClaudeShield 突报「系统全局通道暂未连通 (-12)」
- **根因**：双通道守护工具同时测 `claude.ai/cdn-cgi/trace`（代理出口）与 `1.1.1.1/cdn-cgi/trace`（系统全局/TUN 通道）。若前置机旧规则仍把 `1.1.1.1/32` 或 `cursor.com`/`stripe.com` 指向落地机已关闭的旧 `443` 端口，探针超时触发静默暂停。
- **铁律解法**：收紧落地机 UFW 前先全量审计前置机 `routing.rules`，将 `1.1.1.1/32` 与全部 AI/支付辅助域名统一切换至当前活跃落地出站（`<LA_ACTIVE_OUTBOUND>`），确保 `claude.ai` 与 `1.1.1.1` 返回同一 `<EXIT_IP>`。

### B. 3x-ui 与 Xray 持久化（坑 4–6）

#### 坑 4：直接改 `/usr/local/x-ui/bin/config.json`，重启 3x-ui 后配置全丢
- **根因**：3x-ui 每次启动都会从 SQLite `/etc/x-ui/x-ui.db`（`settings.xrayTemplateConfig` 与 `inbounds.sniffing`）重新覆盖生成 `config.json`。
- **铁律解法**：持久化修改必须写入 `x-ui.db`。WAL 模式下热备与回滚命令：
  ```bash
  # WAL 安全热备（严禁直接 cp）
  sqlite3 /etc/x-ui/x-ui.db ".backup '/root/backup-clearpath/x-ui.db'"

  # 回滚必须先停服务并删 -wal / -shm 伴生文件
  systemctl stop x-ui && rm -f /etc/x-ui/x-ui.db-wal /etc/x-ui/x-ui.db-shm && \
  cp -a /root/backup-clearpath/x-ui.db /etc/x-ui/x-ui.db && systemctl start x-ui
  ```

#### 坑 5：把新路由规则插在绝对第 1 位，破坏 3x-ui 流量统计
- **根因**：3x-ui 依赖索引 `0` 的 `{"type":"field","inboundTag":["api"],"outboundTag":"api"}` 处理内部 gRPC 统计通信。
- **铁律解法**：永远保留 `api` 规则在索引 `0`，STUN 拦截放索引 `1`，Google/AI 落地规则放索引 `2` 及以后。

#### 坑 6：Reality 入站未开启嗅探，导致 TLS/QUIC 流量漏过域名规则
- **铁律解法**：前置机 VLESS Reality 入站显式开启：
  ```json
  "sniffing": {
    "enabled": true,
    "destOverride": ["http", "tls", "quic"],
    "metadataOnly": false,
    "routeOnly": true
  }
  ```
  `routeOnly: true` 仅将嗅探域名用于路由分流，不改写底层目标地址，避免 DNS 环路。

### C. 系统、防火墙与运维脚本（坑 7–11）

#### 坑 7：1核1G Ubuntu 24.04 资源吃紧与 `unattended-upgrades` 占锁
- **铁律解法**：所有 `apt-get` 统一加 `-o DPkg::Lock::Timeout=180` 优雅等待（**严禁 `kill -9 dpkg`**）；卸载 `snapd` 并清理 `/snap /var/snap /var/lib/snapd /root/snap`；`/etc/systemd/journald.conf.d/limit.conf` 限 `SystemMaxUse=200M`；持久化 BBR/FQ。

#### 坑 8：UFW 调整顺序失误导致 SSH 断连锁死
- **铁律解法**：严禁远程执行 `ufw reset`。标准不断线顺序：
  1. `ufw allow <SSH_PORT>/tcp comment "SSH"`
  2. `ufw allow from <RELAY_IP> to any port <HY2_PORT> proto udp comment "SJ-to-LA-HY2-UDP"`（及按需放行 `<SS_PORT>` tcp/udp）
  3. 精确 `ufw delete allow <OLD_PORT>/tcp` 清理多余公网端口
  4. `ufw default deny incoming && ufw default allow outgoing && ufw --force enable && ufw reload`
  5. `ufw status numbered` 逐条复核。

#### 坑 9：只测通落地机，未验真「普通流量是否误走落地机」
- **根因**：规则配宽或 `direct` 不在 `outbounds[0]` 会让普通大流量静默灌进小流量落地机刷爆配额。
- **铁律解法（四路沙箱验真法）**：在前置机复用生产 `outbounds` + `routing` 起一个仅监听 `127.0.0.1:18080` 的临时 Xray SOCKS 实例（测完即删），执行四路对比：
  1. `https://claude.ai/cdn-cgi/trace` → **必须 `ip=<EXIT_IP>`**
  2. `https://1.1.1.1/cdn-cgi/trace` → **必须 `ip=<EXIT_IP>`**
  3. `https://www.cloudflare.com/cdn-cgi/trace` → **必须 `ip=<RELAY_IP>`**（若为 `<EXIT_IP>` 立即收紧规则并检查 `outbounds[0] == "direct"`）
  4. `https://services.googleapis.cn/generate_204` → **必须 `HTTP/2 204`**

#### 坑 10：SSH 管道传密钥时，heredoc 抢占 `stdin` 导致空密码落盘
- **根因**：`ssh exit ... | ssh relay 'python3 - << "PY"'` 中 heredoc 会覆盖 `python3` 的 `stdin`。
- **铁律解法**：先 `SECRET=$(cat); export SECRET; test "${#SECRET}" -ge 16` 捕获管道内容，再启动 Python heredoc，写入前跑 `xray run -test`，最后 `unset SECRET`。

#### 坑 11：已写入 `99-vps-tuning.conf`，但 `tcp_fastopen` 仍为 `3`（内核体检 91/100）
- **根因**：部分 VPS 镜像（如 AkkoCloud）预置更高字典序的 `/etc/sysctl.d/999-sysctl.conf`（含 `net.ipv4.tcp_fastopen = 3`），在 `sysctl --system` 与重启时覆盖 `99-vps-tuning.conf`，引发跨海 SYN 黑洞（偶发 1–3s 卡顿）。
- **铁律解法**：用 `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.conf /etc/sysctl.d/` 定位高序号文件并注释冲突项，重载 `sysctl --system` 后用 `sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time` 复核最终运行值。

### D. 机房间丢包极致调优（坑 12）

#### 坑 12：美西机房间 BGP 绕路 + 10%–20% 丢包，TCP SS2022 偶发卡 1–4 秒、吞吐暴跌至 2 Mbps
- **现象**：同为加州两台机，去程正常（~13ms 0% 丢包），但回程绕路拥堵（~62ms + 10%–20% 丢包）。单连接 TCP SS2022 频繁触发 1s SYN RTO 与拥塞降速，实测 `claude.ai` 40% 请求卡顿 `>500ms`（最差 `4318ms`），大文件仅 ~2.3 Mbps 超时。
- **反模式警告**：**切忌开 TCP-over-TCP Mux**（丢 1 个包会卡死所有并发流）。
- **铁律解法（原生 Hysteria 2 + `force-brutal`）**：
  1. 落地机 `sing-box 1.14+` 开 `hysteria2` 入站（ECDSA P-256 自签证书 + `up_mbps`/`down_mbps` 匹配物理带宽 + 纯 `ipv4_only` DNS 缓存，注意 `sing-box 1.14+` 已弃用 `independent_cache`，无需再写）。
  2. 前置机 `Xray 26.x` 用原生 `protocol: "hysteria"` + `tlsSettings.pinnedPeerCertSha256`。**关键语法坑**：Xray 26.x 中 `up`/`down` 写在 `hysteriaSettings` 里会被静默忽略，**必须写在 `streamSettings.finalmask.quicParams`**（`congestion: "force-brutal"`、`brutalUp`/`brutalDown`、`keepAlivePeriod: 15`、8MB/20MB 接收窗口）。

---

## 四、标准配置模板（脱敏占位符 · 直接复用）

### 1. 落地机本地生成证书、指纹与随机密钥

```bash
# 生成 10 年期 ECDSA P-256 内部证书与公钥指纹（公钥 SHA-256 可安全传给前置机）
openssl ecparam -name prime256v1 -genkey -noout -out /etc/sing-box/hy2.key
openssl req -new -x509 -days 3650 -key /etc/sing-box/hy2.key -out /etc/sing-box/hy2.crt \
  -subj "/CN=hy2.internal" -addext "subjectAltName=DNS:hy2.internal"
chmod 600 /etc/sing-box/hy2.key /etc/sing-box/hy2.crt
openssl x509 -in /etc/sing-box/hy2.crt -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f'

# 分别生成高熵随机密码（按需使用，严禁明文留档）
sing-box generate rand --base64 24   # -> <HY2_PASS>
sing-box generate rand --base64 16   # -> <SS_PASS>
```

### 2. 落地机 `/etc/sing-box/config.json`（`0600` · `sing-box 1.14+` 零警告）

> 主推 `hy2-in`（抗丢包极致版）+ `ss-in`（零开销冷备），内置纯 IPv4 内存 DNS 缓存；若机房间 0 丢包可只保留 `ss-in`。变更前必跑 `sing-box check -c /etc/sing-box/config.json`。

```json
{
  "log": { "level": "warn", "timestamp": true },
  "dns": {
    "servers": [
      { "type": "udp", "tag": "cf-dns", "server": "1.1.1.1" },
      { "type": "udp", "tag": "gg-dns", "server": "8.8.8.8" }
    ],
    "strategy": "ipv4_only"
  },
  "inbounds": [
    {
      "type": "hysteria2",
      "tag": "hy2-in",
      "listen": "0.0.0.0",
      "listen_port": 38445,
      "up_mbps": 100,
      "down_mbps": 100,
      "users": [{ "name": "relay", "password": "<HY2_PASS>" }],
      "tls": {
        "enabled": true,
        "alpn": ["h3"],
        "certificate_path": "/etc/sing-box/hy2.crt",
        "key_path": "/etc/sing-box/hy2.key"
      }
    },
    {
      "type": "shadowsocks",
      "tag": "ss-in",
      "listen": "0.0.0.0",
      "listen_port": 38443,
      "method": "2022-blake3-aes-128-gcm",
      "password": "<SS_PASS>"
    }
  ],
  "outbounds": [{ "type": "direct", "tag": "direct" }],
  "route": {
    "default_domain_resolver": { "server": "cf-dns", "strategy": "ipv4_only" }
  }
}
```

### 3. 前置机 Xray 出站与路由核心片段（写入 `x-ui.db` 的 `xrayTemplateConfig`）

> 丢包/绕路机房将路由 `outboundTag` 指向 `la-hy2`；零丢包同城直连可指向 `la-ss2022`。确保 `direct` 位于 `outbounds[0]`。

```json
{
  "outbounds": [
    {
      "tag": "direct",
      "protocol": "freedom",
      "streamSettings": {
        "sockopt": { "domainStrategy": "UseIPv4", "tcpNoDelay": true, "tcpKeepAliveIdle": 60, "tcpKeepAliveInterval": 15 }
      }
    },
    { "tag": "block", "protocol": "blackhole" },
    {
      "tag": "la-hy2",
      "protocol": "hysteria",
      "settings": { "version": 2, "address": "<EXIT_IP>", "port": 38445 },
      "streamSettings": {
        "network": "hysteria",
        "security": "tls",
        "tlsSettings": {
          "serverName": "hy2.internal",
          "alpn": ["h3"],
          "pinnedPeerCertSha256": "<CERT_SHA256>"
        },
        "hysteriaSettings": { "version": 2, "auth": "<HY2_PASS>", "udpIdleTimeout": 60 },
        "finalmask": {
          "quicParams": {
            "congestion": "force-brutal",
            "brutalUp": "100 mbps",
            "brutalDown": "100 mbps",
            "keepAlivePeriod": 15,
            "maxIdleTimeout": 60,
            "initStreamReceiveWindow": 8388608,
            "maxStreamReceiveWindow": 8388608,
            "initConnReceiveWindow": 20971520,
            "maxConnReceiveWindow": 20971520
          }
        }
      }
    },
    {
      "tag": "la-ss2022",
      "protocol": "shadowsocks",
      "settings": {
        "servers": [
          { "address": "<EXIT_IP>", "port": 38443, "method": "2022-blake3-aes-128-gcm", "password": "<SS_PASS>" }
        ]
      },
      "streamSettings": {
        "sockopt": { "tcpNoDelay": true, "tcpKeepAliveIdle": 30, "tcpKeepAliveInterval": 10 }
      }
    }
  ],
  "routing": {
    "domainStrategy": "AsIs",
    "rules": [
      { "type": "field", "inboundTag": ["api"], "outboundTag": "api" },
      { "type": "field", "network": "udp", "port": "3478,19302", "outboundTag": "block" },
      {
        "type": "field",
        "domain": [
          "geosite:google",
          "domain:googleapis.cn",
          "domain:xn--ngstr-lra8j.com",
          "domain:gvt1.com",
          "domain:gvt2.com",
          "domain:ggpht.com",
          "geosite:openai",
          "geosite:anthropic",
          "domain:claude.ai",
          "domain:claude.com"
        ],
        "outboundTag": "la-hy2"
      },
      { "type": "field", "ip": ["1.1.1.1/32"], "outboundTag": "la-hy2" }
    ]
  }
}
```

### 4. 本地容灾备份命令（脱敏模板）

```bash
mkdir -p ~/vps-backups/exit ~/vps-backups/relay
scp -P <EXIT_SSH_PORT> root@<EXIT_IP>:/etc/sing-box/config.json ~/vps-backups/exit/
scp -P <RELAY_SSH_PORT> root@<RELAY_IP>:/etc/x-ui/x-ui.db ~/vps-backups/relay/
scp -P <RELAY_SSH_PORT> root@<RELAY_IP>:/usr/local/x-ui/bin/config.json ~/vps-backups/relay/
```

---

## 五、AI 故障排查决策树

| 故障现象 | 第一排查点 | 根因判断 | 标准修复动作 |
| :--- | :--- | :--- | :--- |
| Google Play 下载一直「等待中…」 | 前置机查 `services.googleapis.cn` 解析与路由规则 | 广播 IP 送中或漏配 6 条 Google 域名；或手机开了全局模式 | 补齐 6 条 Google 域名死锁走美西落地 + 手机切规则模式并清 Play 缓存 |
| ClaudeShield 报「系统全局通道暂未连通」 | 前置机查 `1.1.1.1/32` 命中的 `outboundTag` 及端口 | `1.1.1.1/32` 指向已被 UFW 封禁的旧端口，或未与 `claude.ai` 同出站 | 将 `1.1.1.1/32` 统一切换至当前活跃落地出站（如 `la-hy2`） |
| WebRTC 显示前置机 IP，TCP 显示落地 IP | 前置机查 `routing.rules` 索引 `1` | 缺 UDP `3478,19302` 拦截规则 | 在业务规则最前加 `udp 3478,19302 -> block`（禁全量 UDP 走落地） |
| `www.cloudflare.com/cdn-cgi/trace` 也显示落地 IP | 前置机沙箱四路验真 | 规则配宽或 `outbounds[0]` 不是 `direct` | 确保 `direct` 居 `outbounds[0]`，收紧匹配规则 |
| 重启 `x-ui` 后刚改的规则消失 | 检查改的是 `config.json` 还是 `x-ui.db` | 直接改了渲染文件而非 SQLite 源表 | 写入 `/etc/x-ui/x-ui.db` 的 `xrayTemplateConfig` 与 `inbounds.sniffing` |
| `apt-get` 报 `dpkg/lock-frontend` 占用 | `ps -ef \| grep unattended` | 系统自动安全更新正在执行 | 加 `-o DPkg::Lock::Timeout=180` 等待释放，切勿 `kill -9` |
| 写入 `99-vps-tuning.conf` 后 `tcp_fastopen` 仍为 `3` | `grep -rn tcp_fastopen /etc/sysctl.d/` | 商家镜像预置 `999-sysctl.conf` 晚于 `99` 加载覆盖了配置 | 注释高序号文件冲突项，执行 `sysctl --system` 并复核运行值 |
| AI 偶发卡 1–4 秒、经落地机下载仅 ~2 Mbps | 两机双向 `mtr -n -r -c 5 <对方IP>` | 机房间 BGP 绕路且存在 `>=5%` 丢包，TCP 触发 SYN RTO 与降速 | 升级机房间协议为原生 `Hysteria 2 + force-brutal`（`pinnedPeerCertSha256` + `finalmask.quicParams`），禁 TCP Mux |
| Clearpath 看板显示落地机高延迟 / 83 分 | 查落地机 `ufw status` 与系统负载 `uptime` | 落地机为最小攻击面已关闭公网面板/443 端口，看板回退经代理测 SSH 绕路 | 属预期看板假象（只要本机实测 `claude.ai` 与机房间 Hysteria 2 正常即可，**勿为刷分重开公网端口**） |
