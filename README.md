<div align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath</h1>
  <p><strong>把本机配置与订阅管理、全链路实时观测、Wi-Fi 射频诊断和 Linux 主机运维，装进一个轻如原生的桌面工具。</strong></p>
  <p>Tauri v2 + Rust · macOS · Apple Silicon · 零 Agent · 零遥测</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=34c759" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%20Apple%20Silicon-0a84ff?style=flat-square" alt="macOS Apple Silicon" />
    <img src="https://img.shields.io/badge/License-MIT-8e8e93?style=flat-square" alt="MIT" />
  </p>
</div>

> [!NOTE]
> 个人开源技术分享项目（MIT License），用于本机自定义网络客户端配置与自有订阅管理、局域网与网络栈诊断及自有 Linux 主机运维观测；所有配置与订阅源均由用户自行提供并在本机管理，不内置、不提供、不推荐任何远端节点、服务器或商业服务。使用前请阅读[合规声明](#开源定位与法律合规声明)。

<p align="center"><img src="./docs/images/parity/main-macos.png" width="80%" alt="连接概览（离线演示数据）" /></p>

默认进入**日常模式**：连接概览、我的订阅和系统设置。切换到**专业模式**可查看分流规则、按应用汇总的连接、内核日志、代理配置和诊断工具。

## 能力

| 能力域 | 做什么 |
| :--- | :--- |
| **订阅与线路** | 导入用户自有 Clash / Mihomo、Sing-box、V2Ray / Xray、Surge、静态 `IP:端口:账密` 与 `clash://` / `clearpath://` / `mihomo://` 链接；托管模式自动生成 `🤖 AI 服务` 独立策略组，合并模式自动对齐 AI 登录/验证域出口并修正探活防抖；GeoIP / GeoSite 每日更新；线路延迟取近期多次实测的中位数 |
| **流量校准与订阅分发** | 对照原始用量，预览单向、双向或自动学习的校准结果。专属链接不可用时，可检查入站启用状态、同名客户端的订阅 ID 和主机通用地址 |
| **规则、连接与日志** | 输入网址即由内核真实路由并实测出口 IP、地区与纯净度；切换策略组仅按组精准断连并保留 Fake-IP 映射；实时连接按应用汇总、搜索、逐条或确认后全部断开；内核日志按需拉取并脱敏 |
| **链式落地与无损自愈** | 跨订阅中转 + 静态 IP 落地，校验中转 UDP 并自动择优；配置幂等无损热重载、TUN 系统 DNS 巡检自愈；流量感知看门狗在活跃吞吐与本机断网时不误杀会话，恢复时不二次断流 |
| **出口与防泄露** | AI 服务出口 IP 与纯净度逐项回显；内置 DoH 引导 `hosts` 与本机 `/etc/hosts` 污染隔离；DNS / IPv6 防泄露开关与双探针实测；Fake-IP 白名单（域名写 `fake-ip-filter`，IP / 网段自动写 TUN 绕过） |
| **AI Agent 接入（MCP）** | 网络工具（换线、规则、白名单、防泄露、路由追踪、连接、Wi-Fi、主机体检），一键写入 Claude Code、Codex CLI、Cursor 等客户端，或复制通用 stdio 配置 |
| **本机 Wi-Fi 与网络栈** | 物理网卡直连 RTT 与抖动、串行射频体检、RPM 负载延迟、PMTU 黑洞检测，一键安全调优（不触碰 TUN / DNS） |
| **自有 Linux 主机** | 零 Agent SSH 内核 / 防火墙 / 路由体检、三网回程、DNSBL 与多源 GeoIP 巡检、休眠感知防误报 |
| **原生体验** | 非激活托盘浮窗、全局快捷键、WebDAV 加密备份、简洁白 / 曜石黑双主题、Ed25519 验签自动更新 |

线路列表、AI 实测、托盘与浮窗共用同一套延迟分档：

| ≤ 250 ms | 251–400 ms | 401–500 ms | > 500 ms / 超时 |
| :---: | :---: | :---: | :---: |
| 🟢 流畅 | 🔵 良好 | 🟡 偏慢 | 🔴 较差 |

## 架构

```mermaid
flowchart LR
  subgraph Desktop["桌面端 · Tauri v2 + Rust"]
    UI["React 视图<br/>统一时间序列曲线 · 模块级共享缓存"]
    Core["Rust 核心<br/>分层轮询 · 看门狗 · 0600 原子存储 · WebDAV"]
    UI <-- "类型化 IPC" --> Core
  end
  Core <-- "本机 IPC" --> Helper["特权服务 clearpath-helper<br/>Mihomo 内核 · TUN"]
  Core -- "物理网卡直连探测" --> Net["Wi-Fi / PMTU / 网络栈"]
  Core -- "SSH 只读 · -L 隧道" --> Host["自有 Linux 主机<br/>零 Agent"]
```

- **零 Agent**：远端主机不装守护进程，体检与遥测全走 SSH，面板只走 `-L` 加密隧道。
- **本机优先、零遥测**：敏感配置只存本机私有文件；仅在你主动备份时向指定 WebDAV 目录上传加密快照。
- **不撒谎**：未实测就写「未实测」，断流就留空，休眠用虚线标注。
- **质量检查**：提交前检查代码、测试和前端包体积。发布流水线另测安装包大小、首屏耗时、常驻内存和空闲 CPU。

细节见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

## 快速开始

### 安装

从 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载 `Clearpath_<版本号>_aarch64.dmg`，适用于运行 macOS 12 或更高版本的 Apple 芯片 Mac。

自 v9.0.5 起仅维护 Apple Silicon。Intel Mac 与 Windows 停在 [v9.0.4](https://github.com/luvio-arlan/clearpath/releases/tag/v9.0.4)，不再提供更新。

首次使用时，点击「导入订阅」，输入自有订阅链接、粘贴配置或选择本地文件。导入后可先查看线路，手动连接后才会接管流量。

### 源码构建

需要 Node（版本见 `.node-version`）、pnpm、Rust（`rust-toolchain.toml` 自动锁定）与 [Tauri v2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/luvio-arlan/clearpath.git && cd clearpath
pnpm --dir app install --frozen-lockfile
node scripts/prepare-engine.mjs --dev   # 拉取锁定版本 Mihomo 内核并校验 SHA-256
pnpm dev                                # 桌面端；pnpm dev:web 为浏览器预览
```

开发时用 `pnpm check:fast` 快检。Rust 网络测试需要在本机回环地址监听临时端口。性能基准见[开发入口](./AGENTS.md)。提交前运行：

```bash
pnpm check
```

### 调优自有 Linux 主机（幂等）

```bash
ssh <host> 'sudo sh -s' < scripts/vps-kernel-tune.sh       # 按内存分级调优 BBR / tcp_mem / conntrack 并自检覆写
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh        # fq 队列开机持久化
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh        # 仅保留可达 DNS，禁用 rotate
ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh   # 假死自愈 + 防循环冷却
```

完整运维、安全加固与入口/落地排障见 [references/linux-host-guide.md](./references/linux-host-guide.md)（1GB 静态基线配置见 [references/sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf)）。

## 文档

每个主题只有一份权威文档：

| 文档 | 内容 |
| :--- | :--- |
| [AGENTS.md](./AGENTS.md) | 开发入口命令与不可越过的边界（`CLAUDE.md` 为软链接） |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 模块图、依赖规则、内核无损连续性、平台支持范围、待办迁移与工程决定（ADR） |
| [docs/RELEASE.md](./docs/RELEASE.md) | 签名、发版流水线与回滚 |
| [docs/policy.md](./docs/policy.md) | 合规与凭据边界 |
| [docs/design/workspace.md](./docs/design/workspace.md) | 桌面端设计规范与图标母版说明 |
| [llms.txt](./llms.txt) | 按任务定位源码与测试 |
| [SKILL.md](./SKILL.md) | AI 运维手册：主机基线、内核调优、加固、看板接入、Wi-Fi、IP 信誉 |
| [references/](./references/) | [Linux 主机](./references/linux-host-guide.md)、[Wi-Fi 与路由器](./references/wifi-router-guide.md)调优笔记与 [BBR/FQ 基线配置](./references/sysctl-bbr-tuning.conf) |
| [CHANGELOG.md](./CHANGELOG.md) | 版本记录 |
| [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) | 随包 Mihomo（GPL-3.0）许可与源码声明 |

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
