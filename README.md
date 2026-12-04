<div align="center">
  <img src="./docs/images/app-icon.png" width="96" height="96" alt="澄径 Clearpath Icon" />
  <h1>澄径 Clearpath</h1>
  <p><sub>一条干净、零泄露、可观测的跨洋直连之路 · 原 Native ISP VPS &amp; Cockpit</sub></p>
  <p><strong>面向海外 AI 开发者的全链路 VPS 自动化部署、路线 B 服务端解耦抗丢包、本机 Wi-Fi 零风控调优、独享 IP 科学养护 Agent Skill &amp; 跨平台原生桌面领航看板（macOS &amp; Windows）</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Platform-macOS%20%26%20Windows-0ea5e9?style=flat-square" alt="Platform: macOS & Windows" />
    <img src="https://img.shields.io/badge/Protocol-Reality%20Vision%20%2B%20Hysteria%202%20Brutal-10b981?style=flat-square" alt="Protocol: Reality Vision + Hysteria 2 Brutal" />
    <img src="https://img.shields.io/badge/Architecture-Zero%20VPS%20Agent-6366f1?style=flat-square" alt="Architecture: Zero VPS Agent" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%2B%20Rust%20%2B%20React%2019-f59e0b?style=flat-square" alt="Stack: Tauri v2 + Rust + React 19" />
    <img src="https://img.shields.io/badge/License-MIT-zinc?style=flat-square" alt="License: MIT" />
  </p>
</div>

<p align="center">
  <img src="./docs/images/cockpit-titanium-overview.webp" width="100%" alt="澄径 Clearpath — 简洁白旗舰总览驾驶舱" />
</p>

---

## 为什么是澄径 Clearpath？

绝大多数海外 VPS 教程只负责把节点「跑起来」，但高强度使用 **Claude / ChatGPT / Gemini / Cursor / Antigravity** 时，真正摧毁体验与账号安全的是 4 个隐形黑洞：

1. **白天断流 / 晚高峰抖动**：未持久化 `fq + BBR`、商家镜像高序号 `999-sysctl.conf` 静默覆盖 `tcp_fastopen` 引发 SYN 黑洞、`resolv.conf` 掺坏上游加 `rotate` 导致 1/3 握手白等 2 秒、代理内 QUIC UDP/443 被 QoS。
2. **部署完即“盲飞”，卡顿无法归因**：分不清瓶颈在 **本机 Wi-Fi 掉回 2.4GHz / 信道拥堵**、**Clash 防泄露规则**，还是 **跨洋三网回程 / 机房间丢包 / VPS 内核漂移**。
3. **1GB 小鸡装重型探针反噬自身**：塞入 Prometheus / 常驻 Agent 既吃内存、挤占缓冲，又多暴露公网攻击面。
4. **高价独享双 ISP 被“养脏 / 送中”**：手机后台定位回传、BT 污染，或迷信后台 `curl` 刷流量脚本导致 JA3 指纹撞 WAF，直接连累 Claude / ChatGPT 账号风控。

---

## 四维全链路闭环架构

**澄径 Clearpath** 将 **Day-0 AI Agent Skill 一句话部署**、**Zero-Touch `0600` 原子交接** 与 **Day-2 原生桌面四段式可观测防护** 焊成零手工、零 VPS Agent、可自愈的完整闭环：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  Day-0 · AI Agent Skill (SKILL.md · Stage 0–7)                             │
│  数据驱动选型 → 跨洋 BBR/FQ 内核与可达 DNS → 3x-ui 纯 TCP Reality (443)    │
│  → 可选路线 B 解耦分流 (Hysteria 2 Brutal / SS2022) → 万能防泄露订阅       │
│  → Clash Verge Rev 加固 → 本机 Wi-Fi 零风控调优 → 独享 IP 科学养护         │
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
│   • ipquery.io 风险属性 + 三源 Geo 交叉校验 + 5 大活跃 DoH DNSBL 查询       │
│   • Google 防“送中”三核 + Claude/ChatGPT/Gemini 风控盾 + 出站 25 端口探测  │
│   • 每日静默巡检 · 30 次纯净度曲线 · 漂移通知 · 官方合规纠偏一键复制        │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ 发现 Wi-Fi / 内核 / 防泄露 / IP 异常
                                     ▼
          一键复制「脱敏 AI 诊断修复包」──▶ 发回 AI 按 SKILL.md 定点自愈闭环
```

### 两种实战生产部署路线

| 路线 | 组成 | 特点与适用场景 |
| :--- | :--- | :--- |
| **路线 A · 单机省心流** | 1 台美西双 ISP VPS（纯 TCP `VLESS + Reality + Vision`） | 零分流心智负担、出口永久固定，适合绝大多数个人与已有干净双 ISP 的开发者 |
| **路线 B · 线路与身份解耦流** | **高速 CN2 GIA 前置机**（3x-ui + Xray 26.x）＋ **美西双 ISP 纯落地机**（`sing-box 1.14+`） | 全端订阅零改动；仅 Google（含 Play 6 域名防送中）、海外 AI 与 `1.1.1.1/32` 死锁走落地，大流量直出前置机；机房间若存在 `>=5%` 丢包自动启用 **原生 Hysteria 2 + `force-brutal`**（证书指纹钉扎，零额外进程，彻底消灭卡顿） |

---

## 硬核技术方案对比

| 对比维度 | 澄径 Clearpath | 传统一键脚本 | VPS 重型监控探针 | 后台 `curl` 刷流量“养 IP” |
| :--- | :--- | :--- | :--- | :--- |
| **VPS 常驻开销与暴露面** | **0 额外进程 / 0 新增端口**（复用 3x-ui 原生 API + 按需 SSH ControlMaster） | 无监控能力 | 常驻占 30–150MB 内存，多开上报端口与凭证面 | 定时拉起外连进程，徒耗流量与 CPU |
| **面板与凭据安全** | **SSH `-L` 加密隧道（fail-closed，绝不降明文）** + 本地 `0600` 原子凭据库 | 多为明文 HTTP 裸奔 | 需跨公网配 Agent Token 与中心 TLS | 常见无审计脚本，存在后门风险 |
| **全链路卡顿归因** | **4 段精准定责**：Wi-Fi 射频/RPM → Clash 防泄露 → 物理网卡真实 RTT & 三网 → 11 项内核体检 | 盲飞靠猜 | 仅见 VPS 负载，看不见 Wi-Fi 与代理链 | 无归因能力 |
| **IP 养护与 AI 风控** | **零刷量纯观测 + 源头防污染**（`ipquery.io` / 5 大活跃 DoH DNSBL / 防送中三核 / BT 阻断 / 官方申诉） | 无防护 | 无 IP 纯净度感知 | **高危反噬**：OpenSSL JA3 撞 WAF 推高欺诈分，害死 AI 账号 |
| **异常自愈闭环** | **一键复制脱敏 AI 诊断修复包** + 跨平台原生双皮肤桌面端（macOS & Windows 零黑框） | 手工翻日志 | 仅告警不修复 | 无自愈能力 |

---

## 产品实机画廊

### 1. 双质感旗舰皮肤：简洁白（浅色） × 曜石黑（暗夜）
主窗口、状态栏微 HUD 与 `360×416` 液态玻璃右键控制台全局同源联动，一键即时切换。

| 简洁白 · Light | 曜石黑 · Obsidian Dark |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.webp" alt="Clearpath — 简洁白总览驾驶舱" /> | <img src="./docs/images/cockpit-obsidian-overview.webp" alt="Clearpath — 曜石黑总览驾驶舱" /> |

### 2. 常驻状态栏微 HUD & 链路 / AI 连通矩阵
<p align="center">
  <img src="./docs/images/cockpit-hud-duo.webp" width="88%" alt="Clearpath 状态栏微 HUD — 简洁白 & 曜石黑" />
</p>
<p align="center">
  <img src="./docs/images/cockpit-network-ai.webp" width="96%" alt="Clearpath 链路延迟、三网回程与 AI 连通矩阵" />
</p>

### 3. VPS 内核 11 项合规体检 & 本机 Clash Verge Rev 防泄露盾
| SSH 内核与安全合规体检（含 BT 防污染与 AI 修复包） | 本机 Mihomo 防护透视与出口 / IPv6 验真（自动识别 Clash Verge Rev / Clash Party / Sparkle） |
| :---: | :---: |
| <img src="./docs/images/cockpit-audit.webp" alt="Clearpath VPS 内核合规体检" /> | <img src="./docs/images/cockpit-shield.webp" alt="Clearpath 本机 Clash 防泄露盾" /> |

---

## 3 步极速上手

### Step 1 · 克隆仓库并安装 Agent Skill

```bash
git clone https://github.com/luvio-arlan/clearpath.git
```

将仓库放入你的 AI 工具 Skills 目录：
- **Antigravity**：`~/.gemini/config/skills/clearpath/`
- **Claude Code**：`~/.claude/skills/clearpath/`
- **Cursor**：`<project>/.cursor/skills/clearpath/`

### Step 2 · 一句话交给 AI 全自动部署并接入看板

直接发给 AI（未买 VPS 时，AI 会先结合 [vps-guide.md](./references/vps-guide.md) 帮你算账选型）：

> 「用 `clearpath` 帮我全自动部署这台海外 VPS，加固本机 Clash Verge Rev，完成独享 IP 防污染检查，并一键安装且自动接入本地 Clearpath 看板。」

### Step 3 · 下载桌面看板安装包或本地构建

- **直接安装（推荐）**：前往 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载 macOS（`.dmg`）或 Windows（`.exe` NSIS），内置应用内自动验签热更新。
- **本地源码运行 / 构建**（Node.js 22+、`pnpm`、Rust 1.90+）：

```bash
cd app && pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 构建本机安装包
```

<details>
<summary><strong>老用户平滑升级说明（native-isp-vps → Clearpath v0.5+）与维护者发版指南</strong></summary>

- **零配置丢失自动迁移**：首次启动 Clearpath v0.5+ 会自动将旧 `~/.config/native-isp-vps/` 下的节点、设置、`0600` 凭据库、24h 历史与体检记录无损复制到 `~/.config/clearpath/`，并完整保留旧目录备份。
- **双目录收件箱兼容**：同时监听 `~/.local/share/clearpath/inbox/` 与旧 `~/.local/share/native-isp-vps/inbox/`。
- **覆盖更新**：应用 `identifier` 保持不变，macOS 请优先使用应用内热更新；Windows NSIS 自动复用旧目录。
- **维护者发版配置**：签名密钥与 Tag 自动发版详见 [docs/release.md](./docs/release.md)。

</details>

---

## AI 友好文档导航（Single Source of Truth）

本项目所有文档按**单一职责（零重复、零漂移）**拆分，人类阅读与 AI Agent 调用均可按需直达：

| 文档路径 | 唯一职责（SSOT） | 适用角色 |
| :--- | :--- | :--- |
| [SKILL.md](./SKILL.md) | AI Agent 主控执行流水线（`Stage 0–7` + 快速意图路由表） | AI Agent / 一键部署 |
| [references/vps-guide.md](./references/vps-guide.md) | 买前数据归因、路线 A/B 成本对比、三网/机房红黑榜与验货标准 | 选型决策 / Stage 0 |
| [references/server-routing-pitfalls.md](./references/server-routing-pitfalls.md) | 路线 B 服务端解耦、**Hysteria 2 Brutal / SS2022 模板**、1C1G 落地机极致调优、实战避坑与 AI 排障决策树 | 进阶分流 / Stage 3.5 |
| [references/wifi-doctor-commands.md](./references/wifi-doctor-commands.md) | macOS / Windows 零外部依赖严格串行 Wi-Fi 诊断命令 | Wi-Fi 体检 / Stage 6 |
| [references/router-tuning-guide.md](./references/router-tuning-guide.md) | AI 风控零改动红线、5GHz 160MHz/DFS 决策树与品牌路由器路径 | 路由器调优 / Stage 6 |
| [AGENTS.md](./AGENTS.md) | 代码库模块地图、AI-Native Garden v3.0 静态架构不变量与提交门禁 | 仓库开发 / 架构守卫 |
| [CHANGELOG.md](./CHANGELOG.md) | 版本发版日志（GitHub Release 自动提取 `## vX.Y.Z`） | 升级与发版 |
| [docs/release.md](./docs/release.md) | 签名密钥、GitHub Secrets 与 Tag 自动发版 / 应用内热更新配置 | 维护者发版 |

---

## 仓库结构地图

```text
clearpath/
├── SKILL.md                          # AI Agent 主控手册（Stage 0–7 + 意图路由表）
├── AGENTS.md                         # 仓库工程规范与 AI-Native Garden v3.0 门禁
├── README.md                         # 项目全景文档、实机画廊与 SSOT 导航
├── CHANGELOG.md                      # 发版变更日志
├── docs/                             # 主标（brand/）、2x Retina WebP 实机截图（images/）与 release.md 发版签名配置
├── references/
│   ├── vps-guide.md                  # 买前选型、成本对比与红黑榜
│   ├── server-routing-pitfalls.md    # 路线 B 解耦分流（Hysteria 2 Brutal / SS2022）、1C1G 调优、避坑与排障决策树
│   ├── sysctl-bbr-tuning.conf        # 1GB 友好跨洋 TCP 内核调优（FQ + BBR + 抗断流）
│   ├── mihomo-rules.yaml             # 禁 QUIC UDP/443 + 海外 AI 防泄露 + GEOIP no-resolve 规则
│   ├── clash-verge-dns.yaml          # Clash Verge Rev 防 IPv6 / DNS 污染 Fake-IP 配置
│   ├── clash-verge-merge.yaml        # Clash Verge Rev 订阅 Merge（并发建连 + 15s 保活 + 嗅探）
│   ├── wifi-doctor-commands.md       # macOS / Windows 严格串行 Wi-Fi 诊断命令
│   └── router-tuning-guide.md        # 5GHz 信道 / 160MHz / OFDMA 决策树与路由器红线
├── scripts/
│   ├── check.mjs / check.sh          # 跨平台统一质量门禁（lint-arch + 前端单测/构建/预算 + clippy + cargo test + Windows 交叉 clippy）
│   ├── lint-arch.mjs                 # 零依赖静态架构守卫
│   ├── check-budget.mjs              # 按入口（托盘 HUD / 主窗口）的前端产物体积预算
│   ├── cockpit-handoff.sh / .ps1     # macOS / Windows Zero-Touch 原子交接脚本
│   └── mac-wifi-diag.sh              # macOS 严格串行 Wi-Fi 只读体检脚本
├── app/                              # Clearpath 原生桌面端（Tauri v2 + Rust + React 19）
│   ├── src/                          # views / components / lib (tauri.ts 唯一 IPC 门面) / types
│   └── src-tauri/src/                # platform / wifi / ip_care* / ssh / panel_tunnel / xui / mihomo/ / metrics / storage/ / tray/
└── .github/workflows/                # ci.yml（macOS + Windows 门禁）与 release-app.yml（双端自动发版）
```

---

## 免责声明

本项目仅提供标准 Linux 运维自动化、跨洋网络调优、本机 Wi-Fi 诊断与合规 IP 状态观测参考，请严格遵守所在地区法律法规与服务商使用条款。切勿将个人服务器 IP、SSH 密钥、面板账密、第三方情报 API Key、签名私钥或订阅链接提交至任何公开仓库。
