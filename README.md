<div align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath 4.1</h1>
  <p><strong>把本机配置与订阅管理、全链路实时观测、Wi-Fi 射频诊断和 Linux 主机运维，装进一个轻如原生的桌面工具。</strong></p>
  <p>Tauri v2 + Rust 原生跨平台桌面端（macOS &amp; Windows）· 零 Agent · 零遥测 · 一眼看清流量走哪条路、卡在哪一段</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=34c759" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-0a84ff?style=flat-square" alt="macOS | Windows" />
    <img src="https://img.shields.io/badge/Tauri%20v2%20%2B%20Rust-f97316?style=flat-square" alt="Tauri v2 + Rust" />
    <img src="https://img.shields.io/badge/License-MIT-8e8e93?style=flat-square" alt="MIT" />
  </p>
</div>

默认进入**日常模式**，保留连接概览、我的订阅和系统设置。切换到**专业模式**可查看分流规则、按应用汇总的连接、内核日志、代理配置和诊断工具。

> [!NOTE]
> 个人开源技术分享项目（MIT License），用于本机自定义网络客户端配置与自有订阅管理、局域网与网络栈诊断及自有 Linux 主机运维观测；所有配置与订阅源均由用户自行提供并在本机管理，不内置、不提供、不推荐任何远端节点、服务器或商业服务。使用前请阅读[合规声明](#开源定位与法律合规声明)。

## 为什么做 Clearpath 4.1

传统客户端往往只管“导入订阅 + 开关代理”：导入完显示裸 IP、延迟停在几小时前的旧缓存、规则到底走哪个出口全靠猜、断流卡住要等两分钟、网络变慢时分不清是家里 Wi-Fi、本机 DNS 还是远端主机的问题。

**Clearpath 4.1 把「订阅与内核管理」升级成完整的「全链路桌面工作台 + AI 网络专家工具」**：

- **订阅开箱即准确**：支持用户自有 Clash / Mihomo、Sing-box、V2Ray / Xray、Surge、静态 `IP:端口:账密` 及 `clash://` / `clearpath://` / `mihomo://` 协议一键导入；自动识别 `Profile-Title` 与 `Content-Disposition` 命名，自动解析流量配额与到期时间，GeoIP / GeoSite 每日自动更新。
- **线路延迟按需更新**。连接概览在前台时每分钟检查是否需要复测当前策略组。也可手动测速。未测与超时分别显示。
- **规则与出口完全透明**：输入任意网址，直接由内核真实路由并实测目标域名出口 IP、地区与纯净度；实时连接流支持搜索、筛选与按条/批量断开，内核日志按需拉取并自动脱敏。
- **跨订阅链式与自动择优**：支持任意订阅作中转 + 独立静态 IP 作落地串联；自动校验中转 UDP 转发能力并支持中转故障自动择优，落地出口 IP 稳定不变。
- **AI 与防泄露实测护栏**：ChatGPT / Claude / Gemini 逐项回显服务端出口 IP、纯净度与复用延迟；静态规则护栏防 AI 误直连；内置 DNS / IPv6 防泄露实测开关与 Fake-IP 白名单（公司域名写 `fake-ip-filter`，公司 IP/网段自动写 TUN 绕过）。
- **任意 AI Agent 接入（标准 MCP）**：内置 30 项网络专家 MCP 工具，支持 Antigravity、OpenCode、Claude Code、Codex、Cursor 等 10 款客户端一键接入及通用 stdio 配置复制，用自然语言完成换线、查泄露、加白名单、Wi-Fi 与主机体检。
- **全链路归因闭环**：从本机 Wi-Fi 射频与 PMTU 黑洞体检、物理网卡直连 RTT，到远端 Linux 主机零 Agent SSH 15 项内核体检、三网回程观测、IP 信誉巡检与节点拖拽排序/内联重命名，一套界面直达根因。

## 4.1 核心能力全景

| 能力域 | 常见痛点 | Clearpath 4.1 怎么做 |
| :--- | :--- | :--- |
| **订阅与线路管理** | 格式不统一、导入显示裸 IP、延迟缓存过期、多客户端 TUN 抢代理 | 多格式统一导入 + 自动解析 `Profile-Title` / `Content-Disposition` 与流量配额；前台每分钟检查测速间隔，切换线路与唤醒时按需更新；只回收自己设置的系统代理 |
| **规则、连接与日志** | 规则命中靠猜、中转落地分流难验真、连接卡死无从下手 | 专业模式支持检测网址命中的规则与目标出口 IP、按应用汇总和搜索实时连接、逐条断开或确认后全部断开、按需查看脱敏日志 |
| **链式落地与断流自愈** | 跨订阅串联繁琐、单中转故障全断、Wi-Fi 闪断后卡顿近 2 分钟 | 支持跨订阅链式落地与自动择优中转；内置线路看门狗连续失败秒级清死连（保留 Fake-IP 映射）；唤醒与重载自动热生效 |
| **出口与防泄露验真** | AI 域名误走直连、双栈超时、系统 DNS 泄露难察觉 | 强制 IPv4 出口实测与异常自动重测；DNS / IPv6 防泄露直接开关与递归解析器/EDNS 泄露实测；支持 Fake-IP 白名单与公司 IP/网段 TUN 绕过 |
| **AI Agent 接入** | 网络排障与配置覆写门槛高、客户端生态割裂 | 暴露 30 项标准 MCP 网络专家工具（线路、规则、Fake-IP 白名单、防泄露、路由追踪、实时连接、Wi-Fi、VPS 审计），支持 10 款主流 Agent 一键写入及任意 MCP 客户端通用接入 |
| **本机 Wi-Fi 与网络栈** | 掉回 2.4 GHz、同频拥堵、热点 PMTU 黑洞、虚拟网卡干扰测速 | 物理网卡直连错峰 RTT + 截尾均值抖动；串行射频体检 + RPM 负载延迟 + PMTU 黑洞检测 + 一键安全调优（不触碰 TUN/DNS） |
| **远端 Linux 主机运维** | 内核 `fq`/sysctl 被镜像覆盖、休眠误报断线、IP 进黑名单 | 零 Agent SSH 15 项内核/防火墙/路由陷阱体检、三网回程、5 源 DoH DNSBL + 多源 GeoIP；原生休眠感知防误报；节点拖拽排序与内联重命名 |
| **跨设备与原生体验** | 换机重配麻烦、界面卡顿掉帧、托盘弹窗抢焦点挤图标 | WebDAV 本机加密备份与快照恢复、全局快捷键、合成层滚动的时间序列曲线、非激活托盘浮窗、简洁白 / 曜石黑双主题 |

### 统一延迟分档标准

线路列表、AI 实测、托盘角标与浮窗全站共用同一套标准——小圆点表达质量、数字保持中性等宽：

| ≤ 250 ms | 251–400 ms | 401–500 ms | > 500 ms / 超时 |
| :---: | :---: | :---: | :---: |
| 🟢 流畅 | 🔵 良好 | 🟡 偏慢 | 🔴 较差 |

## 架构

```mermaid
flowchart LR
  subgraph Desktop["桌面端 · Tauri v2 + Rust"]
    UI["React 19 视图<br/>统一时间序列曲线 · 模块级共享缓存"]
    Core["Rust 核心<br/>分层轮询 · 1Hz 环形缓冲 · 看门狗<br/>0600 原子存储 · WebDAV 同步"]
    UI <-- "类型化 IPC + 可见窗口定向推送" --> Core
  end
  Core <-- "本机 IPC" --> Mihomo["Mihomo 内核<br/>（独立特权服务，TUN 接管）"]
  Core -- "物理网卡直连探测" --> Net["Wi-Fi 射频 / PMTU / 网络栈"]
  Core -- "SSH 只读 · -L 加密隧道" --> Host["自有 Linux 主机<br/>零 Agent"]
```

## 工程原则与质量门禁

| 原则 | 落到实处 |
| :--- | :--- |
| **零 Agent** | 远端主机不装任何守护进程：体检、回程探测、面板遥测全走 SSH，面板仅走 `-L` 加密隧道，断开即暂停、绝不降级明文 |
| **本机优先、零遥测** | 敏感配置使用本机私有文件保存，不上报遥测。仅在你主动备份时，应用才会向指定的 WebDAV 目录上传加密快照 |
| **不添乱、不撒谎** | 与其他客户端和平共存；托盘浮窗采用非激活面板不抢焦点不挤菜单栏；未实测就写「未实测」，断流就断线，休眠用虚线标注 |
| **全站统一引擎** | 流量、延迟、稳定性、纯净度趋势共用一套时间轴单调三次曲线引擎，切页复用缓存，窗口隐藏自动停止推送与渲染帧循环 |
| **规矩写成阻断门禁** | 33+ 条静态架构守卫 + `cargo clippy --all-targets -- -D warnings` + 350+ 项前后端单测与集成测 + 产物分包体积预算，macOS &amp; Windows 双端 CI 同一条 `scripts/check.sh` |

## 界面预览

4.0 的双模式导航、配色与状态栏布局见[设计规范](./docs/design/workspace.md)。

<details>
<summary>查看 3.0 历史截图</summary>


| 钛银白 · 代理概览 | 曜石黑 · 代理概览 |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.webp" alt="钛银白代理概览" /> | <img src="./docs/images/cockpit-obsidian-overview.webp" alt="曜石黑代理概览" /> |
| <img src="./docs/images/cockpit-network.webp" alt="链路稳定性" /> | <img src="./docs/images/cockpit-wifi.webp" alt="Wi-Fi 诊断" /> |

<p align="center"><img src="./docs/images/cockpit-hud-duo.webp" width="80%" alt="状态栏浮窗" /></p>

</details>

## 快速开始

### 1. 直接安装
从 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载对应安装包（内置 Ed25519 验签自动更新）：
- **macOS**：Apple Silicon (`aarch64.dmg`) / Intel (`x64.dmg`)
- **Windows**：64 位安装器 (`x64-setup.exe`)

首次打开未配置主机时会自动展示演示快照，零门槛体验全部面板。

### 2. 源码构建
前置环境：Node 22+、`pnpm`、Rust 1.92+ 及 [Tauri v2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/luvio-arlan/clearpath.git && cd clearpath
pnpm --dir app install
node scripts/prepare-engine.mjs --dev   # 拉取锁定版本 Mihomo 内核并校验 SHA-256
pnpm --dir app tauri dev
```

提交前跑通唯一全量质量门禁：

```bash
bash scripts/check.sh
```

### 3. 一键调优自有 Linux 主机（幂等）

```bash
ssh <host> 'sudo tee /etc/sysctl.d/99-vps-tuning.conf >/dev/null && sudo sysctl --system' < references/sysctl-bbr-tuning.conf
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh        # fq 队列开机持久化
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh        # 仅保留 3/3 可达 DNS，禁用 rotate
ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh   # 假死自愈 + 6h 防循环冷却
```

## 文档索引

| 文档 | 内容 |
| :--- | :--- |
| [CHANGELOG.md](./CHANGELOG.md) | 完整版本演进记录 |
| [SKILL.md](./SKILL.md) | AI 运维实战手册（Stage 0–5：基线 → 内核调优 → 加固 → 订阅与看板接入 → Wi-Fi → IP 信誉） |
| [llms.txt](./llms.txt) | 按任务定位源码、调用链和对应测试 |
| [AGENTS.md](./AGENTS.md) | 工程架构地图、开发纪律与机械化质量门禁 |
| [桌面端设计规范](./docs/design/workspace.md) | 双模式导航、排版与颜色、状态栏、交互和回归检查 |
| [references/](./references/) | [Linux 主机基线与调优排障](./references/linux-host-guide.md)、[Wi-Fi 诊断与路由器调优](./references/wifi-router-guide.md)、Mihomo 覆写 / DNS / 规则参考模板 |
| [docs/release.md](./docs/release.md) | Ed25519 签名、双端并行构建与自动发布流程 |
| [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) | 随包独立开源组件（Mihomo，GPL-3.0）许可证与源码声明 |

## WebDAV 备份与迁移

在专业模式的「系统设置 → 备份与同步」中填写可信的 WebDAV 目录。建议使用 HTTPS。修改目录或账号后需要重新输入 WebDAV 密码。

- 备份包含订阅链接、原始配置、自定义配置和节点清单，可能含有连接凭据。独立保存的 SSH 私钥、面板密码、情报密钥和 WebDAV 登录密码不会打包。
- 从 4.2 起，应用使用 age 在本机加密后上传，并回读核验。另设备份口令，至少 12 个字符，不能与 WebDAV 密码相同。**请自行妥善保存口令。应用不保存口令，遗失后无法找回。**
- 可选择最新或上一份加密快照恢复。恢复会覆盖同 ID 订阅与自定义配置，已有节点保留。旧快照文件不会自动删除，清理前请保留 `snapshots.json` 及其引用的两份文件。
- **旧版明文备份不会自动加密或删除。** 仅从可信目录手动选择「旧版明文备份」迁移。确认加密备份可用后，请自行清理旧文件及服务端历史版本。

## 开源定位与法律合规声明

1. **技术分享定位**：本项目以 MIT License 发布，内容为 Linux 内核网络调优、链路可观测性、本机 Wi-Fi 诊断、客户端自定义配置与主流订阅本地导入管理、开发环境配置自动化与 Tauri v2 + Rust 桌面开发实践，仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管**：作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点或订阅；应用不内置任何远端节点、商业导流或用户数据上报，所有自定义配置与 Clash（Mihomo）等主流格式订阅均由用户自行提供并在本机管理。
3. **合法使用边界与禁止用途**：使用者须遵守所在国家或地区的全部适用法律法规（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》）及相关服务条款。**严禁**将本项目用于未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产或任何侵害第三方合法权益的行为，由此产生的一切责任由使用者自行承担。
4. **隐私与凭据**：所有配置与凭据仅保存在本机受保护目录。**切勿**将服务器 IP、SSH 密钥、面板账密、API Key 或签名私钥提交到任何公开仓库。
5. **第三方组件**：发行版以独立可执行文件形式附带未经修改的开源内核 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0），由本机网络服务以独立进程启动，不与本项目代码链接；许可证全文与对应源码地址随安装包提供，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。该内核仅加载用户本机自行提供并经校验的配置。
6. **免责与下架**：本软件按“原样（AS IS）”提供，不附带任何担保（见 [LICENSE](./LICENSE)）。如认为仓库内容存在合规或侵权问题，请通过 GitHub Issue 告知，核实后将第一时间修订或移除。
