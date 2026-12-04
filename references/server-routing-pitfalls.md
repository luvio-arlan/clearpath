# 服务端解耦分流与 AI / Google 防风控实战避坑指南

> **AI Agent 速读导引（Machine-Actionable Playbook）**
> - **适用架构**：`全端设备（零改动原订阅） → 高速 CN2 GIA 线路前置机（3x-ui + Xray） → 干净原生/双 ISP 落地机（sing-box + SS2022）`
> - **核心目标**：仅将 **Google（含 Play 下载防送中）** 与 **海外高风控 AI（Claude / OpenAI / Gemini 等）** 固定分流至干净落地机，其余大流量由高速线路机直出；全程不改手机/电脑订阅，不泄露密钥。
> - **安全红线**：本文档所有示例均使用占位符（`<RELAY_IP>` / `<EXIT_IP>` / `<SSH_PORT>` / `<SS_PORT>` / `<SS_PASSWORD>`），真实密钥一律在落地机本地生成并经加密通道注入，严禁明文打印或提交仓库。

---

## 一、5 条架构铁律（AI 执行前置约束）

1. **出口死锁，严禁轮换**：高风控 AI 与 Google 出站必须绑定单一固定落地 IP，**严禁**使用负载均衡、`url-test` 或自动故障切换。
2. **最小流量原则**：落地机只承接 Google、海外 AI 域名与双通道风控探针（`1.1.1.1/32`），其余所有流量保持前置机直出，防止低配高纯净度落地机流量耗尽。
3. **严禁“全量 UDP 走落地机”**：不要为了修 WebRTC 把所有 UDP 都转发给落地机；正确做法是仅拦截 STUN 探测端口（`UDP 3478,19302`）。
4. **先热备 → 预校验 → 再重启 → 四路验真**：修改 3x-ui 配置前必须对 SQLite 做 WAL 安全热备；写入前与重启后均须通过 `xray run -test`；重启后必须做四路双出口对比验证。
5. **最小攻击面**：落地机 UFW 仅放行 `<SSH_PORT>/tcp` 与来自 `<RELAY_IP>` 访问 `<SS_PORT>`（TCP+UDP），其余入站一律 `deny`。

---

## 二、十二大实战血泪避坑清单

### 坑 1：Google Play 下载永远卡「等待中…」（代理日志全绿却下不动）
- **现象**：手机代理日志显示所有 Google 域名均已命中代理，网页可打开，但 Google Play 下载/更新 App 一直卡在「等待中…」。
- **根因**：高速 CN2 GIA 线路机多为广播 IP，若其 Geofeeds / 位置声明失效，Google DNS 会将该 IP 段判定为中国大陆，导致 `services.googleapis.cn` 与下载节点 `rr*.xn--ngstr-lra8j.com` 解析到北京节点（`203.208.x.x`），连接被阻断或黑洞。
- **铁律解法**：
  1. 在前置机路由最前面将以下域名全部导向地理归属明确为美国（或目标海外地区）的干净落地机：
     `geosite:google`、`domain:googleapis.cn`、`domain:xn--ngstr-lra8j.com`、`domain:gvt1.com`、`domain:gvt2.com`、`domain:ggpht.com`。
  2. 客户端侧保持禁代理内 QUIC（`UDP 443 REJECT`），移动端使用**规则模式**而非全局模式。
  3. 生效后在手机 **系统设置 → 应用 → Google Play 商店 → 强制停止 + 清除缓存**，再重新发起下载。

### 坑 2：WebRTC 暴露前置机 IP，导致「TCP 出口 ≠ UDP 出口」
- **现象**：风控检测页显示 TCP 出口为落地机 `<EXIT_IP>`，但 WebRTC 检测出的 UDP 出口却是前置机 `<RELAY_IP>`，双出口不一致触发风控警报。
- **根因**：浏览器 WebRTC 通过 UDP `3478` / `19302` 向 STUN 服务器探测公网 IP，该流量不带域名信息，无法命中域名分流规则，直接从前置机直出。
- **铁律解法**：
  - 在前置机 `outbounds` 确保存在 `{"tag": "block", "protocol": "blackhole"}`。
  - 在 `routing.rules` **业务规则最前面**（排在走落地机规则之前）加入：
    ```json
    { "type": "field", "network": "udp", "port": "3478,19302", "outboundTag": "block" }
    ```
  - **切忌**加“所有 UDP 走落地机”的宽泛规则。

### 坑 3：收紧落地机 UFW 防火墙后，ClaudeShield 突报「系统全局通道暂未连通 (-12)」
- **现象**：切换落地机为 `sing-box` SS2022 并收紧落地机 UFW 后，`claude.ai` 出口已显示落地机 IP（绿灯），但 ClaudeShield 等双通道守护工具报错「系统全局通道暂未连通」并触发静默暂停保护。
- **根因**：
  1. 双通道风控守护工具通常同时测两个地址：`claude.ai/cdn-cgi/trace`（代理出口）与 `1.1.1.1/cdn-cgi/trace`（系统全局/TUN 通道）。
  2. 前置机原有历史规则里，第 N 条旧规则仍把 `1.1.1.1/32` 以及 `cursor.com` / `stripe.com` / `perplexity.ai` 等指向落地机旧的 `443` 端口（如原 3x-ui VLESS 出站）。
  3. 落地机 UFW 收紧后封禁了 `443` 端口，仅放行 `<SS_PORT>`，导致 `1.1.1.1` 撞向死端口超时！
- **铁律解法**：
  - **收紧落地机防火墙前，必须先全量审计前置机 `routing.rules`**，查清所有指向该落地机的旧 `outboundTag`。
  - 将 `1.1.1.1/32` 与保留的 AI 辅助域名规则统一切换至新的 `<LA_SS_OUTBOUND>`，确保 `claude.ai` 与 `1.1.1.1` 走同一活出站且均返回 `<EXIT_IP>`。

### 坑 4：直接编辑 `/usr/local/x-ui/bin/config.json`，重启 3x-ui 后配置全丢
- **根因**：3x-ui 每次启动/重启都会从 SQLite 数据库 `/etc/x-ui/x-ui.db`（`settings.xrayTemplateConfig` 与 `inbounds.sniffing`）重新覆盖生成 `/usr/local/x-ui/bin/config.json`。
- **铁律解法**：
  - 持久化修改必须写入 `/etc/x-ui/x-ui.db`。
  - 备份必须使用 SQLite 热一致性备份（WAL 模式下直接 `cp` 可能损坏库）：
    ```bash
    sqlite3 /etc/x-ui/x-ui.db ".backup '/root/backup-clearpath/x-ui.db'"
    ```
  - 回滚时必须先停服务并**删除 `-wal` / `-shm` 伴生文件**再覆盖主库：
    ```bash
    systemctl stop x-ui && rm -f /etc/x-ui/x-ui.db-wal /etc/x-ui/x-ui.db-shm && \
    cp -a /root/backup-clearpath-latest/x-ui.db /etc/x-ui/x-ui.db && systemctl start x-ui
    ```

### 坑 5：把新路由规则插在绝对第 1 位，破坏 3x-ui 面板流量统计
- **根因**：3x-ui 依赖首条规则 `{"type":"field","inboundTag":["api"],"outboundTag":"api"}` 处理内部 gRPC 统计通信。
- **铁律解法**：永远保留 `inboundTag: ["api"]` 在数组索引 `0`，将 STUN 拦截规则放第 2 条、Google/AI 落地规则放第 3 条。

### 坑 6：Reality 入站未正确开启嗅探，导致 TLS/QUIC 流量漏过域名规则
- **铁律解法**：前置机 VLESS Reality 入站必须显式配置：
  ```json
  "sniffing": {
    "enabled": true,
    "destOverride": ["http", "tls", "quic"],
    "metadataOnly": false,
    "routeOnly": true
  }
  ```
  `routeOnly: true` 仅将嗅探域名用于路由匹配，不改写底层目标地址，避免客户端/服务端 DNS 环路与兼容性异常。

### 坑 7：1核1G Ubuntu 24.04 落地机资源吃紧与 `unattended-upgrades` 占锁
- **现象**：新购 1核1G Ubuntu 24.04 刚初始化时，`apt-get` 常报 `Could not get lock /var/lib/dpkg/lock-frontend (held by unattended-upgr)`；长期运行后 `snapd` 与 `journald` 持续蚕食内存与磁盘。
- **铁律解法**：
  - 自动化脚本对所有 `apt-get` 命令统一加 `-o DPkg::Lock::Timeout=180` 优雅等待，**严禁 `kill -9 dpkg`**（会破坏包状态库）。
  - 卸载 `snapd` 并清理 `/snap /var/snap /var/lib/snapd /root/snap`。
  - 限制日志：`/etc/systemd/journald.conf.d/limit.conf` 写入 `SystemMaxUse=200M` 并 `journalctl --vacuum-size=200M`。
  - 持久化 BBR：`/etc/sysctl.d/99-bbr.conf` 写入 `net.core.default_qdisc=fq` 与 `net.ipv4.tcp_congestion_control=bbr`。

### 坑 8：UFW 调整顺序失误导致 SSH 断连锁死
- **铁律解法**：严禁在远程 SSH 会话中直接执行 `ufw reset`。标准无断线顺序：
  1. `ufw allow <SSH_PORT>/tcp comment "SSH"`
  2. `ufw allow from <RELAY_IP> to any port <SS_PORT> proto tcp`
  3. `ufw allow from <RELAY_IP> to any port <SS_PORT> proto udp`
  4. 精确 `ufw delete allow <OLD_PORT>/tcp` 清理多余开放端口
  5. `ufw default deny incoming && ufw default allow outgoing && ufw --force enable && ufw reload`
  6. 用 `ufw status numbered` 逐条复核。

### 坑 9：仅靠 `curl` 测通落地机，未验真“普通流量是否误走落地机”
- **根因**：规则配宽（如漏写 `domain:` 或误加宽泛规则）会导致所有流量灌进小流量落地机，静默刷爆月流量配额。
- **铁律解法（四路沙箱验真法）**：
  在前置机上复用生产 `outbounds` + `routing`，起一个仅监听 `127.0.0.1:18080` 的临时 Xray SOCKS 实例（测完即删），执行四路对比：
  1. `https://claude.ai/cdn-cgi/trace` → 必须返回 `ip=<EXIT_IP>`
  2. `https://1.1.1.1/cdn-cgi/trace` → 必须返回 `ip=<EXIT_IP>`（若使用 ClaudeShield 等双通道守护）
  3. `https://www.cloudflare.com/cdn-cgi/trace` → **必须返回 `ip=<RELAY_IP>`**（若变成 `<EXIT_IP>` 说明规则配宽，立即修正）
  4. `https://services.googleapis.cn/generate_204` → 必须返回 `HTTP/2 204`

### 坑 10：SSH 管道传输密钥时，heredoc 抢占 `stdin` 导致空密码落盘
- **根因**：`ssh exit ... | ssh relay 'python3 - << "PY"'` 中，heredoc 会覆盖 `python3` 的标准输入，导致管道传过来的密钥读为空串。
- **铁律解法**：先 `SS_PASS=$(cat); export SS_PASS` 捕获管道内容，再启动 Python heredoc，并强制 `assert len(ss_pass) >= 16` + 写入前跑 `xray run -test`，最后 `unset SS_PASS`。

### 坑 11：已写入 `99-vps-tuning.conf`，但 `tcp_fastopen` 仍为 `3`（内核体检 91/100）
- **现象**：已按规范写入 `/etc/sysctl.d/99-vps-tuning.conf`（`net.ipv4.tcp_fastopen = 0`）并执行 `sysctl --system`，但 Clearpath 内核体检仍报 `TCP Fast Open = 3`（扣分 91/100），跨海连接偶发 SYN 黑洞导致 1–3 秒首包卡顿。
- **根因**：部分 VPS 商家镜像（如 AkkoCloud）预置了更高字典序的 `/etc/sysctl.d/999-sysctl.conf`（内含 `net.ipv4.tcp_fastopen = 3`）。Linux `sysctl --system` 按文件名排序加载，`999` 晚于 `99` 加载，直接覆盖了我们的配置。
- **铁律解法**：
  1. 排查所有覆盖源：`grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.conf /etc/sysctl.d/`。
  2. 注释掉高序号文件（如 `999-sysctl.conf`）中的冲突项并重载 `sysctl --system`。
  3. 必用 `sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time` 复核最终运行值，确保重启持久生效。

### 坑 12：美西机房间 BGP 绕路 + 10%–20% 丢包，TCP SS2022 偶发卡 1–4 秒、吞吐仅 2 Mbps
- **现象**：两台同州/邻城美西机器（如圣何塞 ↔ 洛杉矶）之间去程正常（~13ms），但回程绕路拥堵（~62ms + 10%–20% 随机丢包）。此时前置机用 TCP SS2022 转发，新连接有 10%–20% 概率撞上 TCP 1 秒 SYN 重传，实测 `claude.ai` P90 TTFB 高达 `1214ms`（峰值 `4318ms`），大流量下载直接跌至 ~2 Mbps 超时。
- **反模式警告**：**切忌在丢包链路上开 TCP-over-TCP Mux**——TCP Mux 会造成严重队头阻塞（丢 1 个包卡死所有并发 AI/Google 流）。
- **铁律解法（零额外进程 · 原生 Hysteria 2 + Brutal 拥塞控制）**：
  1. **落地机（`sing-box 1.14+`）**：新增原生 `hysteria2` 入站（本地生成 ECDSA P-256 自签证书 + `alpn: ["h3"]` + `up_mbps`/`down_mbps` 匹配物理带宽如 `100`），并配置 `dns`（`1.1.1.1`/`8.8.8.8` + `strategy: "ipv4_only"`）与 `route.default_domain_resolver`；UFW 仅放行来自 `<RELAY_IP>` 的 `<HY2_PORT>/udp`。
  2. **前置机（`Xray 26.x`）**：新增原生 `protocol: "hysteria"` 出站（`streamSettings.network: "hysteria"` + `security: "tls"` + `tlsSettings.pinnedPeerCertSha256` 证书指纹钉扎，**严禁 `allowInsecure: true`**）；**注意 Xray 26.x 语法**：Brutal 限速与保活参数必须写在 `streamSettings.finalmask.quicParams`（`congestion: "force-brutal"`、`brutalUp`/`brutalDown`、`keepAlivePeriod: 15`、8MB/20MB 接收窗口），写在 `hysteriaSettings` 里会被静默忽略。
  3. **实测收益**：同链路沙箱 A/B 对比，`claude.ai` `>500ms` 卡顿从 `6/15` 归零至 **`0/15`**，P90 从 `1214ms` 降至 **`386ms`**，峰值从 `4318ms` 降至 **`449ms`**，10MB 吞吐从超时（~2.3 Mbps）暴涨至 **`60.4 Mbps`**（保留 `la-ss2022` 作冷备可秒级回切）。

---

## 三、标准配置模板（脱敏占位符）

### 1. 落地机 `/etc/sing-box/config.json`（权限 `0600`）
> 密钥在落地机本地执行 `sing-box generate rand --base64 16` 生成。

```json
{
  "log": {
    "level": "warn",
    "timestamp": true
  },
  "inbounds": [
    {
      "type": "shadowsocks",
      "tag": "ss-in",
      "listen": "0.0.0.0",
      "listen_port": 38443,
      "method": "2022-blake3-aes-128-gcm",
      "password": "<SS_PASSWORD>"
    }
  ],
  "outbounds": [
    {
      "type": "direct",
      "tag": "direct"
    }
  ]
}
```

### 2. 前置机 Xray 出站与路由核心片段（写入 `x-ui.db` 的 `xrayTemplateConfig`）

```json
{
  "outbounds": [
    { "tag": "direct", "protocol": "freedom" },
    { "tag": "block", "protocol": "blackhole" },
    {
      "tag": "la-ss2022",
      "protocol": "shadowsocks",
      "settings": {
        "servers": [
          {
            "address": "<EXIT_IP>",
            "port": 38443,
            "method": "2022-blake3-aes-128-gcm",
            "password": "<SS_PASSWORD>"
          }
        ]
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
        "outboundTag": "la-ss2022"
      },
      { "type": "field", "ip": ["1.1.1.1/32"], "outboundTag": "la-ss2022" }
    ]
  }
}
```

### 3. 本地容灾备份命令（脱敏模板）

```bash
mkdir -p ~/vps-backups/exit ~/vps-backups/relay

# 备份落地机 sing-box 配置
scp -P <EXIT_SSH_PORT> root@<EXIT_HOST>:/etc/sing-box/config.json ~/vps-backups/exit/

# 备份前置机 3x-ui 数据库与渲染后的 Xray 配置
scp -P <RELAY_SSH_PORT> root@<RELAY_HOST>:/etc/x-ui/x-ui.db ~/vps-backups/relay/
scp -P <RELAY_SSH_PORT> root@<RELAY_HOST>:/usr/local/x-ui/bin/config.json ~/vps-backups/relay/
```

---

## 四、AI 故障排查决策树

| 故障现象 | 第一排查点 | 根因判断 | 标准修复动作 |
| --- | --- | --- | --- |
| Google Play 下载一直「等待中…」 | 前置机查 `services.googleapis.cn` 解析 IP 与路由规则 | 广播 IP 送中或未匹配 `googleapis.cn` / `xn--ngstr-lra8j.com` | 补齐 6 条 Google 域名分流至干净美西落地机 + 手机清 Play 商店缓存 |
| ClaudeShield 报「系统全局通道暂未连通」 | 前置机查 `1.1.1.1/32` 命中的 `outboundTag` 及对应端口 | `1.1.1.1/32` 指向已被 UFW 封禁的旧端口，或未与 `claude.ai` 同出站 | 将 `1.1.1.1/32` 切换至当前活跃的 `<LA_SS_OUTBOUND>` |
| WebRTC 显示前置机 IP，TCP 显示落地机 IP | 前置机查 `routing.rules` 前置位 | 缺 UDP `3478,19302` 拦截规则 | 在业务规则最前加 `udp 3478,19302 -> block`（禁全量 UDP 走落地） |
| `www.cloudflare.com/cdn-cgi/trace` 也显示落地 IP | 前置机沙箱四路验真 | 路由规则配宽或默认出站顺序错位 | 确保 `direct` 为 `outbounds[0]`，检查是否误加兜底规则 |
| 重启 `x-ui` 后刚改的规则消失 | 检查修改的是 `config.json` 还是 `x-ui.db` | 直接改了渲染文件而非 SQLite 源表 | 写入 `/etc/x-ui/x-ui.db` 的 `settings.xrayTemplateConfig` 与 `inbounds.sniffing` |
| `apt-get` 报 `dpkg/lock-frontend` 被占用 | `ps -ef \| grep unattended` | 系统自动安全更新正在执行 | 加 `-o DPkg::Lock::Timeout=180` 等待释放，切勿 `kill -9` |
| 写入 `99-vps-tuning.conf` 后 `tcp_fastopen` 仍为 `3` | `grep -rn tcp_fastopen /etc/sysctl.d/` | 商家镜像预置 `999-sysctl.conf` 字典序晚于 `99` 覆盖了配置 | 注释高序号文件中的冲突项，执行 `sysctl --system` 并复核运行值 |
| AI 偶发卡 1–4 秒、大文件经落地机仅 ~2 Mbps | 前置机 `mtr -n -r -c 5 <EXIT_IP>` 与反向 `mtr` | 机房间 BGP 绕路且存在 10%–20% 丢包，TCP 触发 SYN RTO 与降速 | 机房间改用原生 `Hysteria 2 + force-brutal`（`pinnedPeerCertSha256` + `finalmask.quicParams`），禁 TCP Mux |
