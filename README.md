<div align="center">
  <img src="./docs/images/app-icon.png" width="96" height="96" alt="澄径 Clearpath Icon" />
  <h1>澄径 Clearpath</h1>
  <p><sub>一条干净、零泄露、可观测的跨洋直连之路 · 原 Native ISP VPS &amp; Cockpit</sub></p>
  <p><strong>面向海外 AI 开发者的全链路 VPS 自动化部署、本机 Wi-Fi 零风控调优、独享 IP 科学养护 Agent Skill &amp; 跨平台原生桌面领航看板（macOS &amp; Windows）</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Platform-macOS%20%26%20Windows-0ea5e9?style=flat-square" alt="Platform: macOS & Windows" />
    <img src="https://img.shields.io/badge/Protocol-VLESS%20Reality%20Vision%20(TCP%2F443)-10b981?style=flat-square" alt="Protocol: VLESS Reality Vision (TCP/443)" />
    <img src="https://img.shields.io/badge/Architecture-Zero%20VPS%20Agent-6366f1?style=flat-square" alt="Architecture: Zero VPS Agent" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%2B%20Rust%20%2B%20React%2019-f59e0b?style=flat-square" alt="Stack: Tauri v2 + Rust + React 19" />
    <img src="https://img.shields.io/badge/License-MIT-zinc?style=flat-square" alt="License: MIT" />
  </p>
</div>

<p align="center">
  <img src="./docs/images/cockpit-titanium-overview.png" width="100%" alt="澄径 Clearpath — 原色钛合金旗舰总览驾驶舱" />
</p>

---

## 为什么是澄径 Clearpath？

绝大多数海外 VPS 教程只负责把节点「跑起来」，但日常高强度使用 **Claude / ChatGPT / Gemini / Cursor / Antigravity** 时，真正摧毁开发体验与账号安全的是 4 个隐形黑洞：

1. **白天断流 / 晚高峰高抖动**：默认内核队列不是 `fq + BBR`、`resolv.conf` 掺入不可达上游加 `rotate` 导致 1/3 REALITY 握手随机白等 2 秒、代理内 QUIC UDP/443 被运营商 QoS 或 NAT 静默断连。
2. **部署完即“盲飞”，卡顿无法归因**：网页变慢时根本分不清是 **本机 Wi-Fi 掉回 2.4GHz / 5GHz 信道拥堵**、**本机 Clash 规则/IPv6 泄露**，还是 **跨洋三网回程拥堵 / VPS 参数漂移**。
3. **1GB 小鸡装重型探针反噬自身**：在 512MB–1GB 双 ISP VPS 上塞 Prometheus / 常驻 Agent 既吃内存、挤占并发缓冲，又额外暴露监控端口与攻击面。
4. **高价独享双 ISP 被“养脏 / 送中”**：手机后台定位回传、BT 流量泄露、或迷信网上流传的后台 `curl` 刷流量“养 IP”脚本，导致 OpenSSL 指纹穿帮、触发 WAF / DNSBL 黑名单或 Google 送中，直接连累高价值 Claude / ChatGPT 账号弹出风控盾。

---

## 四维全链路闭环架构

**澄径 Clearpath** 将 **Day-0 AI Agent Skill 一句话部署**、**Zero-Touch 本地原子交接** 与 **Day-2 原生桌面四段式可观测防护** 焊成一个零手工、零 VPS Agent、可闭环自愈的完整链路：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  Day-0 · AI Agent Skill (SKILL.md · Stage 0–7)                             │
│  选型建议 → 跨洋 BBR/FQ 内核与可达 DNS → 3x-ui & 纯 TCP Reality (443)       │
│  → 万能防泄露订阅 → Clash Verge Rev 加固 → Wi-Fi 调优 → 独享 IP 科学养护    │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Stage 5.5 · Zero-Touch 0600 原子交接
                                     │ (cockpit-handoff.sh / .ps1 → 导入后覆零粉碎)
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  Day-2 · Clearpath 原生桌面领航看板 (macOS & Windows · Zero VPS Agent)      │
│                                                                            │
│   ① 本机 Wi-Fi 医生       ② 本机 Clash 防泄露盾      ③ 跨洋隧道 & 内核体检  │
│  ───────────────────    ───────────────────────    ─────────────────────── │
│  • 严格串行 4 阶段扫描   • Mihomo IPC 实时透视      • 物理网卡直测真实 RTT │
│  • 5GHz 拥堵与 RPM 测速  • 禁 IPv6 / Fake-IP 验真   • 三网回程 + AI 测速   │
│  • AI 风控零改动一键修   • 禁 QUIC UDP/443 核验     • SSH 11 项内核合规    │
│                                                                            │
│                    ④ 独享 IP 科学养护雷达 (零刷量反噬)                      │
│   ──────────────────────────────────────────────────────────────────────   │
│   • ipquery.io 风险属性 + 多源 Geo 交叉校验 + 5 大活跃 DoH DNSBL 查询       │
│   • Google 防“送中”三核 + Claude/ChatGPT/Gemini 风控盾 + 出站 25 端口探测  │
│   • 每日后台静默巡检 · 30 次纯净度曲线 · 漂移通知 · 官方合规纠偏一键复制   │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ 发现 Wi-Fi / 内核 / 防泄露 / IP 异常
                                     ▼
          一键复制「脱敏 AI 诊断修复包」──▶ 发回 AI 按 SKILL.md 定点自愈闭环
```

---

## 硬核技术方案对比

为什么我们**坚决零 VPS 后台探针**、**坚决拒绝后台 `curl` 刷流量“养 IP”**？一张表看清本质差异：

| 对比维度 | 澄径 Clearpath | 传统一键代理脚本 | VPS 重型监控探针 | 后台 `curl` 刷流量“养 IP”脚本 |
| :--- | :--- | :--- | :--- | :--- |
| **VPS 常驻内存与端口** | **0 额外进程 / 0 新增端口**（仅复用 3x-ui 原生 API + 按需 SSH ControlMaster） | 无监控能力 | 常驻 Agent 占用 30–150MB 内存，多暴露上报端口与凭证面 | 定时拉起大量子进程与外连请求，徒耗流量与 CPU |
| **面板传输与凭据安全** | **SSH `-L` 加密隧道（fail-closed，断线宁停不降明文）** + 本地 `0600` 原子凭据库 | 多为明文 HTTP 公网裸奔 | 需跨公网配置 Agent Token 与中心端 TLS | 常见无审计第三方脚本，存在后门与凭据泄露风险 |
| **全链路卡顿归因能力** | **4 段全链路定责**：Wi-Fi 射频/RPM → Clash 防泄露 → 物理网卡真实 RTT & 三网回程 → VPS 11 项内核体检 | 盲飞，出问题全靠猜 | 仅看到 VPS 负载，完全看不见本机 Wi-Fi 与代理链 | 无归因能力 |
| **IP 养护与 AI 风控安全** | **零刷量纯观测 + 源头防污染**（双 ISP / DNSBL / 防送中三核 / BT 阻断 / 官方合规纠偏 SOP） | 无保护，易被 BT 与定位污染 | 无 IP 纯净度与送中感知 | **高危反噬**：OpenSSL JA3 指纹穿帮 + 撞 Cloudflare/Akamai WAF 反向推高欺诈分，害死 Claude/ChatGPT |
| **跨平台桌面体验** | **macOS + Windows 原生双皮肤**（钛合金/曜石黑）、状态栏微 HUD、液态玻璃右键控制台、零黑框子进程 | 无桌面客户端 | 仅浏览器 Web 后台 | 仅黑框命令行 |
| **异常自愈闭环** | **一键复制脱敏 AI 诊断修复包**（自动汇总 Wi-Fi + 内核 + IP 养护异常），粘回 AI 秒级定点修复 | 纯手工翻日志排障 | 仅告警不修复 | 无自愈能力 |

---

## 产品实机画廊

### 1. 双质感旗舰皮肤：原色钛合金（浅色） × 曜石黑（暗夜）
主窗口、状态栏微 HUD 与液态玻璃右键控制台全局同源联动，支持一键即时切换。

| 原色钛合金 · Brushed Titanium | 曜石黑 · Obsidian Dark |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.png" alt="Clearpath — 原色钛合金总览驾驶舱" /> | <img src="./docs/images/cockpit-obsidian-overview.png" alt="Clearpath — 曜石黑总览驾驶舱" /> |

### 2. 双形态交互：常驻状态栏微 HUD 与液态玻璃控制台（零 Dock 占用）
点击收起至状态栏，实时跳动 `↓网速 · 延迟`；左键呼出毛玻璃微 HUD，右键弹出 `360×416` 苹果控制中心比例液态玻璃控制台（macOS 顶部贴边 / Windows 任务栏自下而上弹出）。

<p align="center">
  <img src="./docs/images/cockpit-hud-duo.png" width="88%" alt="Clearpath 状态栏微 HUD — 原色钛合金 & 曜石黑" />
</p>

### 3. 链路时序、三网回程、海外 AI 连通矩阵与零 IPv6 泄露验真
<p align="center">
  <img src="./docs/images/cockpit-network-ai.png" width="96%" alt="Clearpath 链路延迟、AI 连通矩阵与防泄露验真" />
</p>

### 4. VPS 内核 11 项合规体检 & 本机 Clash Verge Rev 防泄露盾
| SSH 内核与安全合规体检（含 BT 防污染与 AI 修复包） | 本机 Clash Verge Rev / Mihomo 防护透视 |
| :---: | :---: |
| <img src="./docs/images/cockpit-audit.png" alt="Clearpath VPS 内核合规体检" /> | <img src="./docs/images/cockpit-shield.png" alt="Clearpath 本机 Clash 防泄露盾" /> |

---

## 核心特性全景

### 一、AI Agent Skill（[SKILL.md](./SKILL.md) · `clearpath` · Stage 0–7）
- **Stage 0–1 · 数据驱动选配与跨洋内核调优**：[vps-guide.md](./references/vps-guide.md) 实战选配手册（结合本机遥测归因、单机双 ISP vs CN2 GIA＋独享静态 ISP 解耦架构、三网/机房/广播 IP/高价返佣避坑）；一键落盘 `fq + BBR`（含 systemd 持久化防止重启回退）、1GB 友好缓冲（`256KB / 16MB`）、禁 `tcp_fastopen` & `tcp_ecn`、120s 保活、1GB Swap，以及**先探测后写入的可达 DNS 模板（严禁 `rotate`）**。
- **Stage 2–4 · 纯 TCP Reality Vision + 万能防泄露订阅**：非交互部署 3x-ui 与纯 TCP `VLESS + Reality + Vision (443/tcp)` + Xray `sockopt`（`tcpUserTimeout=20000`）+ 路由阻断 BitTorrent + UFW / Fail2ban 最小暴露；3x-ui 原生 UA 识别一条链通吃 Clash Verge Rev / FlClash / Stash / Shadowrocket / v2rayNG，内置禁代理内 QUIC UDP/443 与全系 `GEOIP,*,no-resolve` 秒发分流。
- **Stage 5 & 5.5 · 本机加固与 Zero-Touch 看板纳管**：一键加固本机 Clash Verge Rev（禁 IPv6、Fake-IP DoH、TUN `Mixed`、`Merge` 并发保活），生成专用免密 SSH 体检公钥，通过 [cockpit-handoff.sh](./scripts/cockpit-handoff.sh) / [cockpit-handoff.ps1](./scripts/cockpit-handoff.ps1) 以 `0600` / 当前用户 ACL 原子交接至 Clearpath 并自动覆零粉碎临时清单。
- **Stage 6 · 本机 Wi-Fi 与路由器零风控调优**：严格串行 4 阶段诊断、5GHz 信道 / 160MHz / OFDMA 决策树与 DFS 60–90s 防回落复测，**绝不关代理 TUN、绝不改落地节点与 WAN/IPv6**，100% 保护 AI 风控环境。
- **Stage 7 · 独享 IP 科学养护与防“送中”合规纠偏 SOP**：明确禁用伪造刷流量反噬脚本，落地 5 条防污染红线、可选移动端防定位上报扩展规则，以及遭遇 Google 送中 / DNSBL 误伤时的官方申诉与纠偏全流程。

### 二、Clearpath 跨平台原生桌面端（`app/` · macOS & Windows · Tauri v2 + Rust + React 19）
- **零 VPS 额外探针 · 低开销分层轮询**：复用 3x-ui 原生 API（Token 优先 + Cookie 兜底）与本机 Mihomo IPC（macOS Unix Socket / Windows Named Pipe）；窗口收起自动降频 `2s → 15s`，隐藏窗口不广播高频遥测，Windows 全部子进程强制 `CREATE_NO_WINDOW` 零闪黑框。
- **液态玻璃右键控制台 & 跨平台精致交互**：零额外 WebView 内存开销，右键即弹 `360×416` 快捷控制中心（实时节点卡、多节点快切、核心页直达、一键复制订阅/地址、皮肤与托盘模式切换、安全退出）；Windows 端原生无边框窗体 + 自下而上托盘动效 + 开机自启与单实例守护。
- **全链路真实测速与三网回程**：macOS `IP_BOUND_IF` / Windows `IP_UNICAST_IF` 绑定物理网卡绕过 TUN 直测 VPS 真实 TCP RTT（绝不触碰 Reality 端口）；SSH `ControlMaster` 复用探测电信/联通/移动三网回程质量与海外 AI 端点 HTTP/2 延迟。
- **本机 Wi-Fi 深度医生（AI 风控零改动）**：实时分阶段流式进度条、周边 5GHz 三频段块拥堵与贴脸光猫干扰识别、本机→网关→国内→海外→VPS 全链路延迟阶梯、Bufferbloat RPM、常见路由器品牌自动识别，以及真正可用的一键自动调优（Wi-Fi 优先级置顶 / DFS 重连 5GHz / 清理过期缓存 + 调优前后对比）。
- **独享 IP 科学养护雷达**：免 Key HTTPS 源 `ipquery.io`（代理/VPN/Tor/机房属性与综合风险分）联合 `ipwho.is` / `ipinfo.io` 三源 Geo 交叉验真，叠加 5 大活跃 DoH DNSBL（Barracuda / SpamCop / UCEPROTECT L1 / DroneBL / Blocklist.de，并内置 `127.255.255.*` 策略码防误报）；通过 SSH 或经验证的本机代理只读探测 Google 防“送中”三核、ChatGPT / Claude（`api.anthropic.com` + `cdn-cgi/trace` 防 CF 误报）/ Gemini 风控状态与出站 25 端口；支持每日静默巡检、30 次评分趋势、漂移通知、可选 AbuseIPDB/IPQS Key（本地 `0600` 文件保护）及官方纠偏与申诉摘要复制。
- **SSH 内核 11 项深度体检**：一键只读验真 `FQ / BBR / 缓冲 / TFO / ECN / 保活 / UFW / Fail2ban / Swap / DNS 上游可达性 / Xray 路由防 BT 污染`，按节点持久化检测记录并自动汇入脱敏 AI 诊断修复包。
- **安全边界与自动热更新**：面板 API 强制走 SSH `-L` 加密隧道（fail-closed）；凭据与可选情报 Key 仅以 `0600` / 当前用户 ACL 原子落盘于 `~/.config/clearpath/`（`secrets.json` / `intel_keys.json`）并走 `OnceLock` 内存缓存（无 Keychain 无限弹窗、绝不进 Git）；WebView 严格 CSP；推送 Tag 后由 GitHub Actions 自动构建 macOS + Windows (NSIS) 签名包与 `latest.json`，支持应用内一键验签热更新。

---

## 3 步极速上手

### Step 1 · 克隆仓库并安装 Agent Skill

```bash
git clone https://github.com/luvio-arlan/clearpath.git
```

将仓库放入你使用的 AI 工具 Skills 目录：
- **Antigravity**：`~/.gemini/config/skills/clearpath/`
- **Claude Code**：`~/.claude/skills/clearpath/`
- **Cursor**：`<project>/.cursor/skills/clearpath/`

### Step 2 · 一句话交给 AI 全自动部署并自动接入 Clearpath

把下面这句话直接发给 AI（还未买 VPS 时，AI 会先结合 [references/vps-guide.md](./references/vps-guide.md) 帮你选型）：

> 「用 `clearpath` 帮我全自动部署这台海外 VPS，加固本机 Clash Verge Rev，完成独享 IP 防污染检查，并一键安装且自动接入本地 Clearpath 看板。」

### Step 3 · 下载安装包或本地开发构建（可选）

- **直接安装（推荐）**：前往 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载对应 macOS（`.dmg`）或 Windows（`.exe` NSIS 安装包）最新版本，内置应用内自动热更新。
- **本地源码运行 / 构建**（前置：Node.js 22+、`pnpm`、Rust 1.90+）：

```bash
cd app
pnpm install

# 开发模式运行（含状态栏微 HUD、右键控制中心与双皮肤）
pnpm tauri dev

# 构建本机安装包
pnpm tauri build
```

> 仓库维护者如需配置推送 Tag 自动发版与客户端签名热更新，请参阅 [app/RELEASE.md](./app/RELEASE.md)。

### 老用户平滑升级说明（`native-isp-vps` → `Clearpath v0.5.0`）

- **零配置丢失 · 自动无损迁移**：升级并首次启动 Clearpath v0.5.0 后，程序会自动检测旧目录 `~/.config/native-isp-vps/`，将全部节点、设置、`0600` 凭据库、24h 历史、三网回程与体检记录无损复制迁移至 `~/.config/clearpath/`，并**完整保留旧目录作为备份不删除**。
- **双目录收件箱向后兼容**：本地收件箱同时监听 `~/.local/share/clearpath/inbox/` 与旧 `~/.local/share/native-isp-vps/inbox/`，旧版交接脚本同样即投即收。
- **覆盖更新**：应用 `identifier` 保持不变。macOS 应用内更新会替换正在运行的 `.app`；Windows 安装器会复用已注册的旧版安装目录。macOS 用户如已安装旧版，请优先使用应用内更新，直接拖入新名称的 `.app` 会保留两份。

---

## 仓库结构地图

```text
clearpath/
├── SKILL.md                          # AI Agent 技能主文件（clearpath · Stage 0–7 全链路部署/Wi-Fi/IP 养护）
├── AGENTS.md                         # 仓库工程规范与 AI-Native Garden v3.0 架构不变量
├── README.md                         # 旗舰项目文档与实机画廊
├── CHANGELOG.md                      # 发版变更日志（Release 工作流自动提取 ## vX.Y.Z）
├── LICENSE                           # MIT License
├── docs/
│   ├── brand/                        # 澄径 Clearpath 钛银翡翠矢量主标（clearpath-icon.svg / 1024px PNG）
│   └── images/                       # 高清 2x Retina 产品实机截图与图标
├── references/
│   ├── vps-guide.md                  # 主流海外 VPS 客观选型与实战避坑速查
│   ├── server-routing-pitfalls.md    # 服务端解耦分流（SS2022 + 3x-ui）与 AI / Google 防风控实战避坑指南（AI 友好）
│   ├── sysctl-bbr-tuning.conf        # 1GB 友好跨洋 TCP 内核调优（FQ + BBR + 抗断流）
│   ├── mihomo-rules.yaml             # 禁 QUIC UDP/443 + 海外 AI 防泄露 + GEOIP no-resolve 分流规则
│   ├── clash-verge-dns.yaml          # Clash Verge Rev 防 IPv6 / DNS 污染 Fake-IP 配置
│   ├── clash-verge-merge.yaml        # Clash Verge Rev 订阅 Merge 配置（并发建连 + 15s 保活 + 嗅探）
│   ├── wifi-doctor-commands.md       # macOS / Windows 严格串行 Wi-Fi 与本地网络诊断手册
│   └── router-tuning-guide.md        # 5GHz 信道 / 160MHz / OFDMA 决策树与路由器调优红线
├── scripts/
│   ├── check.mjs                     # 跨平台统一质量门禁（lint-arch + 前端单测/类型/构建 + clippy + cargo test）
│   ├── check.sh                      # Unix 快捷入口（调用 scripts/check.mjs）
│   ├── lint-arch.mjs                 # 零依赖静态架构守卫（IPC/事件双向契约、CSP、零黑框、版本/日志一致性、DNS/GEOIP 护栏）
│   ├── cockpit-handoff.sh            # macOS / Linux Zero-Touch 0600 原子交接脚本
│   ├── cockpit-handoff.ps1           # Windows 当前用户 ACL 原子交接 PowerShell 脚本
│   └── mac-wifi-diag.sh              # macOS 严格串行 Wi-Fi 只读体检脚本（零风控改动）
├── app/                              # Clearpath 原生跨平台桌面端（Tauri v2 + Rust + React 19）
│   ├── src/
│   │   ├── views/                    # OverviewTab / NetworkTab / UsersTab / WifiDoctorTab / ShieldTab / AuditTab / IpCareTab / SettingsTab / PopoverHud / TrayContextMenu
│   │   ├── components/               # CarrierQualityCard / WifiRouterGuideCard / GaugeRing / SparklineChart / WindowControls / Modal 等
│   │   ├── lib/                      # tauri.ts 唯一 IPC 门面及 quota / format / platform / diagnostic 等领域逻辑与单测
│   │   └── types/                    # 严格类型定义（零逃生舱）
│   ├── src-tauri/src/
│   │   ├── platform/                 # process.rs (唯一 Command::new + CREATE_NO_WINDOW) / uplink.rs / fs_sec.rs / window.rs
│   │   ├── wifi/                     # 跨平台 Wi-Fi 深度串行体检与零风控自动调优引擎
│   │   ├── ip_care.rs                # 独享 IP 科学养护雷达探测引擎（ipquery.io / 5 大活跃 DoH DNSBL / SSH 防送中 & AI 风控盾）
│   │   ├── ip_care_eval.rs           # IP 纯净度评分、策略码防误报、多源 Geo 一致性与漂移评估
│   │   ├── ip_care_models.rs         # IP 养护数据模型
│   │   ├── ssh.rs / panel_tunnel.rs  # 唯一 SSH 构建器 + 面板 API SSH -L fail-closed 加密隧道
│   │   ├── ssh_audit.rs / carrier_probe.rs # 11 项内核/BT/DNS 合规体检 + 零 Agent 三网回程探测
│   │   ├── local_probe.rs / mihomo.rs / xui.rs # 物理网卡直测 RTT / Mihomo IPC / 3x-ui 遥测
│   │   └── storage.rs / poller.rs / inbox.rs / state.rs / commands.rs # 0600 原子存储与无损迁移 / 分层轮询 / 双目录收件箱
│   └── RELEASE.md                    # GitHub Releases 签名密钥与客户端自动热更新配置说明
└── .github/workflows/
    ├── ci.yml                        # macOS + Windows 双平台质量门禁矩阵
    └── release-app.yml               # GitHub Tag 自动构建 macOS + Windows (NSIS) 签名包与 updater latest.json
```

---

## 免责声明

本项目仅提供标准 Linux 运维自动化、跨洋网络调优、本机 Wi-Fi 诊断与合规 IP 状态观测参考，请严格遵守所在地区法律法规与服务商使用条款。切勿将个人服务器 IP、SSH 密钥、面板账密、第三方情报 API Key、签名私钥或订阅链接提交至任何公开仓库。
