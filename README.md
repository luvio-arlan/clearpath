<div align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath</h1>
  <p><strong>网络状态，一眼看清。</strong></p>
  <p>管理自己的订阅，看清流量从哪里出去，顺手照看自己的 Linux 主机。</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=17213a" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%2012%2B-Apple%20Silicon-17213a?style=flat-square" alt="macOS 12+ Apple Silicon" />
    <img src="https://img.shields.io/badge/License-MIT-8e8e93?style=flat-square" alt="MIT" />
  </p>
  <p><a href="https://github.com/luvio-arlan/clearpath/releases/latest"><strong>下载</strong></a> · <a href="#开始使用">开始使用</a> · <a href="#文档">文档</a> · <a href="./CHANGELOG.md">更新记录</a></p>
</div>

<p align="center"><img src="./docs/images/parity/main-macos.png" width="86%" alt="连接概览（离线演示数据）" /></p>

> [!NOTE]
> 个人开源技术分享项目。不内置、不提供、不推荐任何远端节点、服务器或商业服务，所有配置与订阅均由用户自行提供并在本机管理。使用前请阅读[合规声明](#开源定位与法律合规声明)。

## 特点

- **一眼看清**：出口 IP、纯净度、AI 服务延迟和实时流量都在首页。正常时只有读数，需要处理时才出现文字。
- **本机优先**：配置与凭据只存在这台 Mac 上，没有遥测。只有你主动备份时，才会上传加密快照。
- **如实显示**：没测就写未测，断流就留空，不把未完成的检测写成安全。
- **零 Agent**：查看自有主机只走 SSH，远端不安装任何守护进程。

## 功能

### 订阅管理

| 页面 | 可以做什么 |
| :--- | :--- |
| **连接概览** | 开关代理、切换线路、测速，查看出口、AI 服务延迟与实时流量 |
| **我的订阅** | 导入自有的 Clash / Mihomo、Sing-box、V2Ray / Xray、Surge 订阅或静态代理，校准用量，导出合并后的配置 |
| **分流规则** | 输入网址，查看实际命中的规则、线路与出口 |
| **连接与日志** | 按应用汇总连接，组合搜索并按范围断开，查阅脱敏日志或调试单次请求 |
| **代理配置** | 调整 DNS 与 IPv6 防泄露、Fake-IP 白名单、自定义规则和跨订阅链式落地 |
| **本机诊断** | 检测 DNS 与 IPv6 泄露，检查 Wi-Fi 信号、网关抖动和大包响应，按需测试负载延迟。样本不足时提示复测 |

### VPS 管理

| 页面 | 可以做什么 |
| :--- | :--- |
| **节点总览** | 查看自有主机的负载、流量与连通状态 |
| **订阅分发** | 为自己的客户端复制链接或显示二维码 |
| **链路测速** | 查看三网回程与稳定性历史 |
| **IP 养护** | 只读巡检 IP 归属、DNSBL 与地区一致性 |
| **内核体检** | 通过 SSH 检查内核参数、防火墙与路由 |

主窗口按 `⌘K` 打开命令面板，按 `?` 查看快捷键。菜单栏浮窗可以直接开关代理、切换线路。

### 请求调试

在「连接与日志 → 请求」中输入你有权测试的地址，确认后发起一次 GET 或 WebSocket 握手。可查看响应状态、响应头耗时、首个 SSE 事件、WebSocket 消息时间线和关闭码。HTTPS 和 WSS 使用证书校验，HTTP 和 WS 限本机回环地址。地址不能携带账号、查询参数或片段，请勿在路径中放入密钥。

采集默认关闭。单次测试最多 12 秒或 1 MiB，不带 Cookie，不跟随跳转，不安装根证书。请求使用独立客户端，跳过系统 HTTP 代理，仍可能受系统路由和 TUN 影响。测试结果不能代替另一个应用的实际连接记录。

需要排查浏览器请求时，可以导入已授权的 HAR（最多 4 MiB、200 条）。只在本机读取，不重放。事件或消息明细取决于归档内容。页面只保留摘要和前 40 条时间线记录，离开即清除。原始 HAR 仍在你的磁盘上，请妥善保管。

### AI Agent 接入

在「系统设置」选择要接入的 MCP 客户端。开启后默认只读。试着问助手「运行 `diagnose_network`，根据已采集的数据说明哪里异常、还缺哪些样本」。本机规则先汇总证据，接入的助手负责解释。不会自动把调试记录交给助手。

主动探测、VPS 体检与写入需在主窗口授权。授权对本机已接入的客户端共同生效，10 分钟后失效，可以随时恢复只读。授权结束会阻止新操作，已发起的操作可能继续完成。「撤销上次 AI 配置」只恢复本次启动以来最近一次由助手保存的自定义配置。其他编辑会使撤销点失效。断开连接、切换线路、订阅操作或系统修改无法通过此按钮撤销。

<p align="center"><img src="./docs/images/parity/popover-macos.png" width="320" alt="菜单栏浮窗（离线演示数据）" /></p>

## 开始使用

1. 从 [Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载 `Clearpath_<版本号>_aarch64.dmg`，拖入「应用程序」。
2. 点击「导入订阅」，填入自有订阅链接、粘贴配置或选择本地文件。
3. 确认线路后点击「开启代理」。在此之前不会接管任何流量。

需要 macOS 12 或更高版本的 Apple 芯片 Mac。发布页会注明该版本是否经过 Apple 公证。Intel Mac 与 Windows 停留在 [v9.0.4](https://github.com/luvio-arlan/clearpath/releases/tag/v9.0.4)，不再更新。

线路、AI 服务与浮窗使用同一套延迟颜色：

| ≤ 250 ms | 251–400 ms | 401–500 ms | > 500 ms 或超时 |
| :---: | :---: | :---: | :---: |
| 🟢 流畅 | 🔵 良好 | 🟡 偏慢 | 🔴 较差 |

### 常用操作与故障恢复

- 关闭空闲的连接概览或 VPS 概览后，澄径在菜单栏继续运行。20 秒内重新打开可直接返回，之后按需重建窗口。要保留完整页面现场，可以最小化窗口。
- 按 `⌘K` 搜索页面和命令。试试输入「DNS IPv6」或「更新 软件」。`⌘1…9` 对应当前侧栏顺序，`⌘\` 切换工作区，`?` 查看快捷键。
- 在「连接与日志」按 `⌘F`，用空格组合应用、域名、端口、规则或线路，例如 `Safari TCP`。按 `Esc` 清空搜索。速率只统计当前匹配的连接，「—」表示样本不足，零流量显示数值。
- 筛选后，「断开匹配项」会处理弹窗打开时所有分页中的匹配连接，跳过之后新建或无法核实的连接。清除筛选后才会显示「全部断开」。两种操作都需要确认。
- 每份订阅最多 4 MiB、5,000 条节点记录，流量提示也计入条数。超过限制请拆分后导入。刷新失败保留原内容。导入监控时若提示订阅已变化，请重新核对线路。
- 「我的订阅」按页显示线路，全选覆盖当前筛选的所有页。长菜单可以输入多个关键词查找线路。输入网址测试分流时，列表会跳到命中规则。
- 选择「指定 DNS」后，输入地址再按回车保存，按 Esc 取消。每条直连规则最多指定 4 个解析器。高级设置的附加 YAML 上限为 32 KiB，超限时可继续编辑或撤销。
- 如果显示「DNS 接管待确认」，网络服务会在巡检时复查。如果断开后仍显示「DNS 恢复待确认」，请核对「系统设置 → 网络 → 当前网络 → 详细信息 → DNS」。恢复会保留用户另行设置的解析器。
- 在应用的「系统设置」检查更新。自动更新包还没就绪时，可以打开发布页手动下载。升级网络服务需要单独的系统授权，安装前请先保存修改。

### 备份与迁移

在「系统设置」中填写可信的 WebDAV 目录，建议使用 HTTPS。

- 备份包含订阅链接、配置和节点清单，在本机用 age 加密后上传并回读核验。SSH 私钥、面板密码、情报密钥和 WebDAV 密码不会打包。
- 备份口令至少 12 个字符，且不能与 WebDAV 密码相同。**应用不保存口令，遗失后无法找回。**
- 恢复会覆盖同 ID 的订阅与自定义配置，已有节点保留。清理旧快照前，请保留 `snapshots.json` 及其引用的两份文件。
- 4.2 之前的明文备份不会自动加密或删除。迁移并确认新备份可用后，请自行清理旧文件及服务端历史版本。

## 从源码构建

需要 Node（版本见 `.node-version`）、pnpm、Rust 与 [Tauri v2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/luvio-arlan/clearpath.git && cd clearpath
pnpm --dir app install --frozen-lockfile
node scripts/prepare-engine.mjs --dev   # 下载锁定版本的 Mihomo 内核并校验
pnpm dev                                # 桌面端；pnpm dev:web 为浏览器预览
```

改代码时用 `pnpm check:fast`，提交前运行 `pnpm check`。

```mermaid
flowchart LR
  UI["React 界面"] <-- "类型化 IPC" --> Core["Rust 核心"]
  Core <-- "本机套接字" --> Helper["特权服务<br/>Mihomo 内核 · TUN"]
  Core -- "物理网卡探测" --> Net["本机网络"]
  Core -- "SSH" --> Host["自有 Linux 主机"]
```

## 文档

| 想做什么 | 看哪里 |
| :--- | :--- |
| 了解模块、依赖规则与工程决定 | [ARCHITECTURE.md](./docs/ARCHITECTURE.md) |
| 修改界面 | [设计规范](./docs/design/workspace.md) |
| 签名、发版与回滚 | [RELEASE.md](./docs/RELEASE.md) |
| 确认合规与凭据边界 | [policy.md](./docs/policy.md) |
| 调优自有 Linux 主机 | [主机指南](./references/linux-host-guide.md) |
| 排查 Wi-Fi 与路由器 | [Wi-Fi 指南](./references/wifi-router-guide.md) |
| 让 AI 参与开发 | [AGENTS.md](./AGENTS.md) 与源码地图 [llms.txt](./llms.txt) |
| 让 AI 协助运维 | [SKILL.md](./SKILL.md) |
| 查看第三方许可 | [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) |

## 开源定位与法律合规声明

1. **技术分享定位**：本项目以 MIT License 发布，内容为 Linux 内核网络调优、链路可观测性、本机 Wi-Fi 诊断、客户端自定义配置与主流订阅本地导入管理、开发环境配置自动化与 Tauri v2 + Rust 桌面开发实践，仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管**：作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点或订阅；应用不内置任何远端节点、商业导流或用户数据上报，所有自定义配置与 Clash（Mihomo）等主流格式订阅均由用户自行提供并在本机管理。
3. **合法使用边界与禁止用途**：使用者须遵守所在国家或地区的全部适用法律法规（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》）及相关服务条款。**严禁**将本项目用于未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产或任何侵害第三方合法权益的行为，由此产生的一切责任由使用者自行承担。
4. **隐私与凭据**：所有配置与凭据仅保存在本机受保护目录。**切勿**将服务器 IP、SSH 密钥、面板账密、API Key 或签名私钥提交到任何公开仓库。
5. **第三方组件**：发行版以独立可执行文件形式附带未经修改的开源内核 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0），由本机网络服务以独立进程启动，不与本项目代码链接；许可证全文与对应源码地址随安装包提供，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。该内核仅加载用户本机自行提供并经校验的配置。
6. **免责与下架**：本软件按“原样（AS IS）”提供，不附带任何担保（见 [LICENSE](./LICENSE)）。如认为仓库内容存在合规或侵权问题，请通过 GitHub Issue 告知，核实后将第一时间修订或移除。
