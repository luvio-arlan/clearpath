<div align="center">
  <img src="./docs/images/app-icon.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath</h1>
  <p><strong>一眼看清卡在哪一段：本机 Wi-Fi、本机网络栈，还是远端 Linux 主机。</strong></p>
  <p>零 Agent 的跨平台网络可观测桌面工具（macOS &amp; Windows）+ 一份可直接执行的 Linux 网络调优手册</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=6366f1" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-0ea5e9?style=flat-square" alt="macOS | Windows" />
    <img src="https://img.shields.io/badge/Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React%2019-f59e0b?style=flat-square" alt="Tauri v2 · Rust · React 19" />
    <img src="https://img.shields.io/badge/License-MIT-71717a?style=flat-square" alt="MIT" />
  </p>
</div>

<p align="center">
  <img src="./docs/images/cockpit-titanium-overview.webp" width="100%" alt="Clearpath 总览" />
</p>

> [!NOTE]
> 个人开源技术分享项目，仅做本机诊断与自有主机运维观测；不提供任何网络接入、服务器或商业服务。使用前请阅读[合规声明](#开源定位与法律合规声明)。

## 它解决什么

网络一卡，问题可能出在三段里的任意一段，排查却要来回换好几种工具：

| 链路分段 | 常见元凶 | Clearpath 怎么看 |
| :--- | :--- | :--- |
| **本机 Wi-Fi** | 掉回 2.4 GHz、同频拥堵、Bufferbloat | 严格串行 4 阶段射频体检，RPM / 负载延迟测速，一键安全调优（不碰出口与 TUN） |
| **本机网络栈** | 虚拟网卡劫持测速、DNS / IPv6 不一致 | 绑定物理网卡（`IP_BOUND_IF` / `IP_UNICAST_IF`）测真实 RTT，出口与 IPv6 一致性核验 |
| **远端 Linux 主机** | `fq` 重启回退、高序号 sysctl 覆盖、DNS `rotate` 随机超时、IP 进黑名单 | SSH 只读 11 项内核体检，多线路回程探测，DNSBL + 多源 GeoIP 信誉雷达 |

发现异常后，一键复制**脱敏诊断包**，直接交给 AI 或自己复盘。

## 设计原则

- **零 Agent**：远端不装任何进程、不开新端口；按需复用 SSH `ControlMaster`，面板 API 只走 SSH `-L` 隧道，隧道断开即暂停，**绝不降级明文**。
- **测得准**：失败先复测再计丢包；测量方式切换、睡眠唤醒时重新分段，不把切换误报为抖动。
- **够轻**：后台 2 s / 收起 15 s 分层轮询，事件只推给可见窗口；托盘浮窗与主窗口分包加载，构建后按入口卡体积预算。
- **数据只在本机**：配置与凭据存于 `~/.config/clearpath/`（`0600` / 当前用户 ACL 原子写入），日志写入前隐去 IP；无遥测上报。

## 截图

| 简洁白 | 曜石黑 |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.webp" alt="简洁白总览" /> | <img src="./docs/images/cockpit-obsidian-overview.webp" alt="曜石黑总览" /> |
| <img src="./docs/images/cockpit-audit.webp" alt="Linux 内核只读体检" /> | <img src="./docs/images/cockpit-shield.webp" alt="出口与 IPv6 一致性" /> |

<p align="center"><img src="./docs/images/cockpit-network-ai.webp" width="96%" alt="链路延迟与端点连通矩阵" /></p>
<p align="center"><img src="./docs/images/cockpit-hud-duo.webp" width="80%" alt="状态栏 HUD" /></p>

## 快速开始

**安装**：从 [Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载 macOS `.dmg` 或 Windows `.exe`（当前用户安装，支持应用内验签更新）。没有配置主机时会先展示内置演示数据，Wi-Fi 体检可直接使用。

**源码构建**（Node 22+、pnpm、Rust 1.90+、[Tauri v2 依赖](https://v2.tauri.app/start/prerequisites/)）：

```bash
git clone https://github.com/luvio-arlan/clearpath.git && cd clearpath
pnpm --dir app install && pnpm --dir app tauri dev
```

**调优自己的 Linux 主机**（幂等，可重复执行）：

```bash
ssh <host> 'sudo tee /etc/sysctl.d/99-vps-tuning.conf >/dev/null && sudo sysctl --system' < references/sysctl-bbr-tuning.conf
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh        # fq 队列开机持久化
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh        # 只保留 3/3 可达 DNS，禁用 rotate
ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh   # 假死自愈 + 6h 防循环冷却
```

## 给 AI 编程助手

仓库按 **AI-Native Garden** 门禁设计：规则直接写成可执行阻断门禁，违规提示自带 `Why` / `Fix`。

- **改代码**：[AGENTS.md](./AGENTS.md)（`CLAUDE.md` 为指向它的软链接）给出模块地图、可执行门禁与常见改动入口；`bash scripts/check.sh --fast` 秒级自检，`bash scripts/check.sh`（或 `node scripts/check.mjs`）是唯一提交门禁。
- **做运维**：把仓库放进 `~/.claude/skills/clearpath/`（或 Cursor / Gemini 的 skills 目录），[SKILL.md](./SKILL.md) 按意图路由到 Stage 0–5，例如：
  > 「用 clearpath 帮我排查本机 5 GHz 抖动，再检查这台 Linux 主机的 BBR / fq 是否持久化。」
- **速览**：[llms.txt](./llms.txt) 是面向模型的一页索引。

## 文档

| 文档 | 内容 |
| :--- | :--- |
| [SKILL.md](./SKILL.md) | 运维手册：基线验收 → 内核调优 → 加固 → 看板接入 → Wi-Fi → IP 信誉 |
| [references/server-routing-pitfalls.md](./references/server-routing-pitfalls.md) | 1C1G 轻量主机调优与排障踩坑 |
| [references/wifi-doctor-commands.md](./references/wifi-doctor-commands.md) · [router-tuning-guide.md](./references/router-tuning-guide.md) | Wi-Fi 串行诊断命令 · 5 GHz 信道 / 频宽 / DFS 决策 |
| [references/vps-guide.md](./references/vps-guide.md) | 主机网络基线评估 |
| [AGENTS.md](./AGENTS.md) · [CHANGELOG.md](./CHANGELOG.md) · [docs/release.md](./docs/release.md) | 工程规范 · 版本记录 · 签名与发版 |

<details>
<summary>从 native-isp-vps 迁移</summary>

首次启动会把 `~/.config/native-isp-vps/` 无损复制到 `~/.config/clearpath/` 并保留旧目录；新旧收件箱目录同时监听；应用 `identifier` 不变，可直接覆盖升级。

</details>

## 开源定位与法律合规声明

1. **技术分享定位**：本项目以 MIT License 发布，内容为 Linux 内核网络调优、链路可观测性、本机 Wi-Fi 诊断、开发环境配置自动化与 Tauri v2 + Rust 桌面开发实践，仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管**：作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点或订阅；应用不内置任何远端节点、商业导流或用户数据上报。
3. **合法使用边界与禁止用途**：使用者须遵守所在国家或地区的全部适用法律法规（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》）及相关服务条款。**严禁**将本项目用于未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产或任何侵害第三方合法权益的行为，由此产生的一切责任由使用者自行承担。
4. **隐私与凭据**：所有配置与凭据仅保存在本机受保护目录。**切勿**将服务器 IP、SSH 密钥、面板账密、API Key 或签名私钥提交到任何公开仓库。
5. **免责与下架**：本软件按“原样（AS IS）”提供，不附带任何担保（见 [LICENSE](./LICENSE)）。如认为仓库内容存在合规或侵权问题，请通过 GitHub Issue 告知，核实后将第一时间修订或移除。
