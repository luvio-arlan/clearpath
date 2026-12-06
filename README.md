<div align="center">
  <img src="./docs/images/app-icon.png" width="96" height="96" alt="澄径 Clearpath Icon" />
  <h1>澄径 Clearpath</h1>
  <p><sub>个人极客开源分享 · Linux 网络环境配置、跨地域链路可观测性与本机 Wi-Fi 诊断工程实践</sub></p>
  <p><strong>面向开发者的零 Agent 服务器网络基线调优手册、本机 Wi-Fi 射频诊断、IP 信誉观测与跨平台原生桌面监控看板（macOS &amp; Windows）</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Nature-Geek%20Tech%20Sharing-8b5cf6?style=flat-square" alt="Nature: Geek Tech Sharing" />
    <img src="https://img.shields.io/badge/Platform-macOS%20%26%20Windows-0ea5e9?style=flat-square" alt="Platform: macOS & Windows" />
    <img src="https://img.shields.io/badge/Architecture-Zero%20Server%20Agent-6366f1?style=flat-square" alt="Architecture: Zero Server Agent" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%2B%20Rust%20%2B%20React%2019-f59e0b?style=flat-square" alt="Stack: Tauri v2 + Rust + React 19" />
    <img src="https://img.shields.io/badge/License-MIT-zinc?style=flat-square" alt="License: MIT" />
  </p>
</div>

> [!NOTE]
> **项目定位**：本项目为个人极客开源技术分享仓库，聚焦 **Linux 网络协议栈调优、跨地域云主机链路可观测性、本机 Wi-Fi 射频排障、开发环境配置自动化（Agent Skill）以及 Tauri v2 + Rust 跨平台桌面工程实践**。本项目纯属技术研究与配置分享，不提供任何网络接入、服务器托管或商业服务，使用前请先阅读文末[开源定位与法律合规声明](#开源定位与法律合规声明)。

<p align="center">
  <img src="./docs/images/cockpit-titanium-overview.webp" width="100%" alt="澄径 Clearpath — 简洁白旗舰总览驾驶舱" />
</p>

---

## 为什么做这个技术分享？

在日常维护远程 Linux 开发机、跨地域云主机与本地多端开发环境时，真正耗费工程师排障时间的往往不是“能不能连上”，而是 4 个难以直观看见的底层网络盲区：

1. **Linux 内核网络配置静默漂移**：忘记持久化 `fq + BBR` 队列算法、云厂商镜像内置高序号 `999-sysctl.conf` 静默覆盖 `tcp_fastopen` 导致握手异常，或 `/etc/resolv.conf` 中混入不可达 DNS 上游造成随机超时。
2. **多段链路卡顿无法归因**：高延迟或抖动发生时，难以快速区分瓶颈在 **本机 Wi-Fi 回落 2.4GHz / 信道拥堵 / Bufferbloat**、**本机网络路由与 DNS 栈**，还是 **公网跨地域路由抖动 / 远端服务器内核基线异常**。
3. **1GB 轻量云主机难以承受重型监控 Agent**：部署 Prometheus Exporter 或常驻监控守护进程既挤占小内存与 TCP 缓冲区，又额外引入公网暴露面与运维成本。
4. **公网 IP 信誉度与环境一致性缺乏被动观测**：需要以只读、合规的方式持续校验云主机公网 IP 的公开 DNSBL 状态、多源 GeoIP 一致性与端口基线，避免盲目高频脚本探测带来副作用。

---

## 四段式可观测架构与环境配置闭环

**澄径 Clearpath** 将 **AI 辅助环境配置规范（`SKILL.md`）**、**本地 `0600` 原子配置交接** 与 **跨平台原生桌面观测看板（Zero Server Agent）** 结合，形成一套轻量、透明、可复现的极客网络运维与排障工作流：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  环境配置与运维笔记 (SKILL.md + references/)                                │
│  主机网络基线评估 → Linux TCP BBR/FQ 与可达 DNS 调优 → 1C1G 轻量主机优化   │
│  → 本地网络配置模板 → 本机 Wi-Fi 串行诊断与路由器 5GHz 射频调优指南         │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ 本地 0600 原子配置导入
                                     │ (cockpit-handoff.sh / .ps1 → 导入后覆零清理)
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  Clearpath 原生桌面观测看板 (macOS & Windows · Zero Server Agent)           │
│                                                                            │
│   ① 本机 Wi-Fi 射频诊断    ② 本机网络栈与路由透视    ③ 公网链路 & 内核审计  │
│  ─────────────────────    ──────────────────────    ────────────────────── │
│  • 严格串行 4 阶段扫描     • 本地 IPC 实时状态透视   • 物理网卡直测真实 RTT │
│  • 5GHz 拥堵与 RPM 测速    • IPv6 / DNS 状态核验     • 多线路回程与端点测速 │
│  • 一键本机网络自愈调优    • 出口网络一致性检查      • SSH 11 项内核只读体检│
│                                                                            │
│                    ④ 云主机公网 IP 信誉与一致性雷达（只读观测）              │
│   ──────────────────────────────────────────────────────────────────────   │
│   • 公开 IP 属性查询 + 多源 GeoIP 交叉校验 + 5 大活跃 DoH DNSBL 查询        │
│   • 常用开发 API 端点可达性测试 + 出站端口合规基线探测                      │
│   • 每日静默巡检 · 30 次历史信誉曲线 · 状态漂移通知 · 公开申诉指引          │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ 发现 Wi-Fi / 内核 / 链路 / IP 基线异常
                                     ▼
          一键复制「脱敏诊断上下文快照」──▶ 辅助人工复盘或交给 AI 定位根因
```

---

## 核心工程亮点（极客向架构设计）

| 工程维度 | 澄径 Clearpath 的实现思路 | 传统重型监控探针 | 纯手工命令行排障 |
| :--- | :--- | :--- | :--- |
| **远端开销与攻击面** | **Zero Server Agent（0 额外常驻进程 / 0 新增端口）**，按需复用 SSH `ControlMaster` 与既有状态接口 | 常驻占用 30–150MB 内存，新增暴露端口与鉴权面 | 无持续观测能力 |
| **通道与凭据安全** | **SSH `-L` 本地加密隧道（fail-closed，绝不降级明文）** + 本地 `0600` / 用户 ACL 原子存储 | 需维护跨公网 TLS 与中心 Token | 临时记录零散，易误提交 |
| **真实物理延迟测量** | macOS `IP_BOUND_IF` / Windows `IP_UNICAST_IF` 绑定物理网卡直测真实 RTT，隔离虚拟网卡干扰 | 仅可见服务端内部负载 | 容易被本机虚拟网卡误导 |
| **四段式链路归因** | **Wi-Fi 射频/RPM → 本机网络栈 → 物理网卡真实 RTT 与回程 → 11 项 Linux 内核审计** | 看不到客户端局域网与本机栈 | 切换多套工具，排障割裂 |
| **跨平台原生工程** | Tauri v2 + Rust（MSRV 1.90）+ React 19，Windows 零黑框子进程，内置静态架构门禁 `lint-arch.mjs` | Web 后台为主，无桌面级 Wi-Fi 诊断 | 跨 OS 命令差异大 |

---

## 桌面看板实机画廊

### 1. 双主题原生界面：简洁白（浅色） × 曜石黑（暗夜）
主窗口、状态栏微 HUD 与 `360×416` 液态玻璃弹出控制台全局同源联动，一键即时切换。

| 简洁白 · Light | 曜石黑 · Obsidian Dark |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.webp" alt="Clearpath — 简洁白总览驾驶舱" /> | <img src="./docs/images/cockpit-obsidian-overview.webp" alt="Clearpath — 曜石黑总览驾驶舱" /> |

### 2. 常驻状态栏微 HUD & 链路延迟 / 端点连通性矩阵
<p align="center">
  <img src="./docs/images/cockpit-hud-duo.webp" width="88%" alt="Clearpath 状态栏微 HUD — 简洁白 & 曜石黑" />
</p>
<p align="center">
  <img src="./docs/images/cockpit-network-ai.webp" width="96%" alt="Clearpath 链路延迟、回程路由与开发端点连通矩阵" />
</p>

### 3. Linux 内核 11 项只读体检 & 本机网络栈透视
| SSH Linux 内核与安全基线只读体检（附脱敏诊断包） | 本机网络规则透视与出口 / IPv6 一致性核验 |
| :---: | :---: |
| <img src="./docs/images/cockpit-audit.webp" alt="Clearpath Linux 内核合规体检" /> | <img src="./docs/images/cockpit-shield.webp" alt="Clearpath 本机网络状态透视" /> |

---

## 快速体验与本地构建

### 方式 1 · 直接体验桌面观测看板（推荐）

前往 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载对应平台的桌面安装包：
- **macOS**：`.dmg`（支持应用内验签自动更新）
- **Windows**：`.exe`（NSIS 当前用户安装，无控制台黑框闪烁）

### 方式 2 · 本地源码编译与二次开发

前置依赖：Node.js 22+、`pnpm`、Rust 1.90+（以及对应平台的 Tauri v2 构建工具链）。

```bash
git clone https://github.com/luvio-arlan/clearpath.git
cd clearpath/app
pnpm install

pnpm tauri dev        # 启动开发模式
pnpm tauri build      # 构建本机安装包
```

运行仓库统一质量门禁（静态架构守卫 + 前端单测/构建/体积预算 + Rust `clippy` & `cargo test`）：

```bash
node scripts/check.mjs
```

### 方式 3 · 作为 AI Agent 环境配置 Skill 参考（可选）

如果你想在本地 AI 编程助手中复用本仓库的 Linux 内核调优、Wi-Fi 射频诊断与排障笔记，可将仓库放到对应工具的 Skills 目录：
- **Antigravity**：`~/.gemini/config/skills/clearpath/`
- **Claude Code**：`~/.claude/skills/clearpath/`
- **Cursor**：`<project>/.cursor/skills/clearpath/`

例如用于本机局域网排障或 Linux 服务器内核基线检查：
> 「参考 `clearpath` 的 Wi-Fi 诊断步骤帮我排查本机 5GHz 信道与延迟抖动，并检查我的 Linux 开发机 `sysctl` BBR/FQ 配置是否生效。」

<details>
<summary><strong>版本平滑迁移说明（native-isp-vps → Clearpath v0.5+）与维护者发版指南</strong></summary>

- **零配置丢失自动迁移**：首次启动 Clearpath v0.5+ 会自动将旧 `~/.config/native-isp-vps/` 下的配置、设置、`0600` 本地凭据库与历史记录无损复制到 `~/.config/clearpath/`，并保留旧目录备份。
- **双目录收件箱兼容**：同时监听 `~/.local/share/clearpath/inbox/` 与旧 `~/.local/share/native-isp-vps/inbox/`。
- **覆盖更新**：应用 `identifier` 保持不变，macOS 支持应用内热更新，Windows NSIS 自动复用旧目录。
- **维护者发版配置**：签名密钥与 Tag 自动发版详见 [docs/release.md](./docs/release.md)。

</details>

---

## 技术文档导航（Single Source of Truth）

本项目文档按**单一职责（零重复、零漂移）**拆分，方便开发者查阅与按需学习：

| 文档路径 | 唯一职责（SSOT） | 适用场景 |
| :--- | :--- | :--- |
| [AGENTS.md](./AGENTS.md) | 代码库模块地图、开源合规红线、AI-Native Garden v3.0 架构不变量与提交门禁 | 源码阅读 / 贡献开发 |
| [SKILL.md](./SKILL.md) | 自动化环境配置与运维排障编排手册（AI Agent 工作流参考） | 环境配置 / 运维自动化 |
| [references/sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) | 1GB 内存友好型 Linux TCP 拥塞控制（FQ + BBR）内核调优配置 | Linux 内核调优 |
| [references/wifi-doctor-commands.md](./references/wifi-doctor-commands.md) | macOS / Windows 零外部依赖严格串行 Wi-Fi 射频诊断命令集 | 本机 Wi-Fi 排障 |
| [references/router-tuning-guide.md](./references/router-tuning-guide.md) | 5GHz 信道规划、160MHz / DFS 决策树与常见路由器调优笔记 | 局域网与路由器优化 |
| [references/vps-guide.md](./references/vps-guide.md) | 云主机硬件规格、网络基线评估与验货指标笔记 | 服务器选型参考 |
| [references/server-routing-pitfalls.md](./references/server-routing-pitfalls.md) | 1C1G 轻量云主机极致调优、跨地域链路排障与踩坑记录 | 进阶网络排障 |
| [CHANGELOG.md](./CHANGELOG.md) | 版本发版日志（GitHub Release 自动提取 `## vX.Y.Z`） | 版本变更记录 |
| [docs/release.md](./docs/release.md) | 签名密钥、GitHub Secrets 与双端 CI/CD 自动发版配置 | 维护者发版 |

---

## 仓库结构地图

```text
clearpath/
├── README.md                         # 项目技术介绍、实机画廊与合规声明
├── AGENTS.md                         # 仓库工程规范、开源定位记忆与静态架构门禁
├── SKILL.md                          # 环境配置与运维排障工作流手册
├── CHANGELOG.md                      # 发版变更日志
├── LICENSE                           # MIT 开源许可证
├── docs/                             # 图标素材（brand/）、实机截图（images/）与发版文档（release.md）
├── references/
│   ├── sysctl-bbr-tuning.conf        # 1GB 友好 Linux TCP 内核调优配置（FQ + BBR）
│   ├── wifi-doctor-commands.md       # macOS / Windows 严格串行 Wi-Fi 只读诊断命令
│   ├── router-tuning-guide.md        # 5GHz 信道 / 160MHz / OFDMA 局域网调优笔记
│   ├── vps-guide.md                  # 云主机选型与网络基线评估笔记
│   ├── server-routing-pitfalls.md    # 轻量云主机调优与跨地域链路排障踩坑笔记
│   ├── mihomo-rules.yaml             # 本地网络分流与 DNS 解析规则配置示例
│   ├── clash-verge-dns.yaml          # 本地 Fake-IP / DNS 解析配置示例
│   └── clash-verge-merge.yaml        # 本地客户端合并配置示例
├── scripts/
│   ├── check.mjs / check.sh          # 跨平台统一质量门禁（lint-arch + 单测/构建/预算 + clippy + cargo test）
│   ├── lint-arch.mjs                 # 零依赖静态架构守卫
│   ├── check-budget.mjs              # 按入口（托盘 HUD / 主窗口）的前端产物体积预算
│   ├── cockpit-handoff.sh / .ps1     # macOS / Windows 本地 0600 原子配置交接脚本
│   └── mac-wifi-diag.sh              # macOS 严格串行 Wi-Fi 只读体检脚本
├── app/                              # Clearpath 原生桌面端（Tauri v2 + Rust + React 19）
│   ├── src/                          # views / components / lib (tauri.ts 唯一 IPC 门面) / types
│   └── src-tauri/src/                # platform / wifi / ip_care* / ssh / panel_tunnel / xui / mihomo/ / metrics / storage/ / tray/
└── .github/workflows/                # ci.yml（macOS + Windows 门禁）与 release-app.yml（双端自动发版）
```

---

## 开源定位与法律合规声明

1. **极客技术分享与研究定位**
   本项目（Clearpath）是以 **MIT License** 发布的个人极客开源项目，旨在分享 **Linux 内核网络调优、跨地域链路可观测性工程、本机 Wi-Fi 射频诊断、开发环境配置自动化以及 Tauri v2 + Rust 跨平台桌面开发实践**。仓库内所有代码、脚本与技术文档均仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管声明**
   本项目仅为纯本地运行的开源软件源码与技术笔记集合。作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点、订阅链接或商业部署服务；应用本身不包含任何内置远端节点、第三方商业导流或用户数据上报逻辑。
3. **合法合规使用边界与禁止用途**
   使用者在下载、编译、修改或运行本项目任何代码及配置参考时，**必须严格遵守所在国家或地区的全部适用法律法规**（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》等）以及相关云服务商与软件的服务条款（ToS）。
   **严禁**将本项目用于任何未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产活动或任何侵犯第三方合法权益的行为。因违反法律法规或不当使用本项目所产生的一切法律责任与后果，均由使用者自行承担，项目作者与贡献者不承担任何直接或间接责任。
4. **隐私与凭据安全提示**
   本应用所有节点配置、日志与凭据均保存在使用者本机受保护目录（`0600` 权限 / 当前用户 ACL）。**切勿**将个人服务器 IP、SSH 密钥、面板账密、第三方 API Key、签名私钥或任何敏感配置提交至任何公开仓库。
5. **免责与反馈机制**
   本软件按“原样（AS IS）”提供，不附带任何明示或暗示的担保（详见 [LICENSE](./LICENSE)）。若您认为本仓库中的任何文档或示例存在潜在合规争议或侵权问题，欢迎通过 GitHub Issue 友好告知，作者将在核实后第一时间配合修订或移除。
