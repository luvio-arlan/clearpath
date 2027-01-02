<div align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath</h1>
  <p>在 Mac 上看清每条连接的去向，管理自己的线路，定位 Wi-Fi 和远端主机问题。</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=17213a" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%2012%2B-Apple%20Silicon-17213a?style=flat-square" alt="macOS 12+ Apple Silicon" />
    <img src="https://img.shields.io/badge/License-MIT-8e8e93?style=flat-square" alt="MIT" />
  </p>
  <p><a href="https://github.com/luvio-arlan/clearpath/releases/latest"><strong>下载 Apple Silicon 版</strong></a> · <a href="#开始使用">开始使用</a> · <a href="./CHANGELOG.md">更新记录</a> · <a href="#文档">文档</a></p>
</div>

<p align="center"><img src="./docs/images/parity/main-macos.png" width="86%" alt="连接概览（离线演示数据）" /></p>

## 开始使用

适用于 **Apple 芯片 Mac，macOS 12 或更高版本**。[v12.3.0](https://github.com/luvio-arlan/clearpath/releases/tag/v12.3.0) 是本系列的[长期维护基线](./docs/RELEASE.md#长期维护)。项目不提供节点、订阅或托管服务，请仅使用自己有权管理的配置和设备。详见[合规声明](#开源定位与法律合规声明)。

1. 从[正式发布页](https://github.com/luvio-arlan/clearpath/releases/latest)下载 `Clearpath_<版本号>_aarch64.dmg`。查看该版 Apple 公证状态，核对 SHA-256 后将应用拖入「应用程序」。
2. 打开「我的订阅」，导入自有链接、配置文本或本地文件。也可以先在「本机诊断」检查 Wi-Fi。
3. 在「连接概览」选好线路，点击「开启代理」。首次启用网络服务时按系统提示授权。

**已经装过？** 在应用的「系统设置」检查更新，安装前保存编辑内容。应用会校验更新包签名。若更新包暂不可用，可从正式发布页手动下载。网络服务升级需单独授权，客户端不会自动降级。

## 从菜单栏到主窗口

<p align="center"><img src="./docs/images/parity/popover-macos.png" width="320" alt="菜单栏浮窗（离线演示数据）" /></p>

点击菜单栏图标即可切换线路、查看延迟或开关代理。主窗口中按 `⌘K` 搜索页面和命令，按 `?` 查看快捷键。

**关闭窗口后代理继续工作。** 关闭空闲的连接概览或 VPS 概览后，应用等待 12 秒再检查能否释放页面。隐藏的浮窗等待 5 秒。所有页面释放后，界面进程退出，后台保留菜单栏、网络状态和诊断历史。再次打开时恢复页面和窗口位置。想保留当前编辑现场，请最小化窗口。

| 想了解什么 | 从这里开始 |
| --- | --- |
| 流量经过哪条线路 | 「连接概览」查看出口、实时速率和 AI 服务延迟。「分流规则」输入网址，核对命中的规则、线路与出口 |
| 哪个应用在用网 | 「连接与日志」按 `⌘F`，输入 `Safari TCP` 等组合条件。速率随筛选变化，样本不足显示「—」 |
| 为什么访问变慢 | 「本机诊断」检查 Wi-Fi 信号、网关抖动、负载延迟、DNS 与 IPv6 泄露 |
| 如何管理配置 | 「我的订阅」导入、合并和导出。「代理配置」调整 DNS、Fake-IP、规则和跨订阅链路 |
| 远端主机是否正常 | VPS 工作区通过 SSH 查看自有 Linux 主机负载、回程、流量、IP 信誉和内核参数，无需安装远端守护进程 |

<details>
<summary><strong>请求调试与 HAR 导入</strong></summary>

采集默认关闭。在「连接与日志 → 请求」输入获授权的测试地址，确认后发起一次 GET 或 WebSocket 握手。可查看状态、响应头耗时、首个 SSE 事件、WebSocket 消息时间线和关闭码。

- HTTPS 和 WSS 校验证书。HTTP 和 WS 仅限本机回环。地址不能含账号、查询参数或片段，请勿在路径中放入密钥。
- 单次测试最多 12 秒或 1 MiB，不携带 Cookie，不跟随重定向，不安装根证书。独立客户端跳过系统 HTTP 代理，仍可能受系统路由和 TUN 影响。结果仅代表本次测试。
- 已授权的 HAR 仅在本机读取，不重放。上限为 4 MiB、200 条请求。页面只保留摘要和前 40 条时间线记录，离开即清除。原文件仍在磁盘上。

</details>

<details>
<summary><strong>让 AI 协助诊断</strong></summary>

在「系统设置」选择 MCP 客户端，接入后默认只读。可以问助手「运行 `diagnose_network`，说明哪里异常、证据是什么、还缺哪些样本」。本机先汇总证据，再由助手解释。调试记录不会自动交给助手。

主动探测、VPS 体检与写入需在主窗口临时授权。授权由已接入的本机客户端共享，10 分钟后失效。可随时恢复只读，已开始的操作可能继续完成。

「撤销上次 AI 配置」仅恢复本次启动以来最近一次由助手保存的自定义配置，其他编辑会使撤销点失效。断开连接、切换线路、订阅操作和系统修改不在撤销范围内。

</details>

<details>
<summary><strong>订阅、连接与 DNS 恢复</strong></summary>

- 支持 Clash / Mihomo、Sing-box、V2Ray / Xray、Surge 和静态代理。每份订阅最多 4 MiB、5,000 条节点记录，流量提示也计入条数。刷新失败时保留原内容。
- 订阅全选和「断开匹配项」都覆盖筛选结果的所有分页。断开前需确认，应用会跳过确认框打开后新建或无法核实的连接。
- 「指定 DNS」按回车保存，按 Esc 取消。每条直连规则最多指定 4 个解析器。附加 YAML 最多 32 KiB。
- 若提示「DNS 接管待确认」，服务会自动复查。断开后仍提示「DNS 恢复待确认」时，请核对 macOS「系统设置 → 网络 → 当前网络 → 详细信息 → DNS」。恢复时保留另行设置的解析器。

</details>

<details>
<summary><strong>加密备份与迁移</strong></summary>

在「系统设置」填写可信的 HTTPS WebDAV 目录。订阅链接、配置和节点清单经本机 age 加密后上传并回读核验。SSH 私钥、面板密码、情报密钥和 WebDAV 密码不打包。

- 口令至少 12 个字符，且不能与 WebDAV 密码相同。**应用不保存口令，遗失后无法找回。**
- 恢复会覆盖同 ID 的订阅和自定义配置，已有节点保留。清理旧快照时保留 `snapshots.json` 和它引用的两份文件。
- 从 4.2 以前的明文备份迁移时，先验证新备份，再自行清理明文副本及服务端历史版本。

</details>

## 从源码构建

准备好 [Node](./.node-version)、pnpm、[Rust](./rust-toolchain.toml) 和 [Tauri v2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/luvio-arlan/clearpath.git
cd clearpath
pnpm --dir app install --frozen-lockfile
node scripts/prepare-engine.mjs --dev
pnpm dev
```

`pnpm dev:web` 使用离线样本预览界面。开发时运行 `pnpm check:fast`，提交前运行 `pnpm check`。

## 文档

- **使用**　[Wi-Fi 与路由器](./references/wifi-router-guide.md) · [Linux 主机](./references/linux-host-guide.md) · [AI 运维](./SKILL.md)
- **开发**　[架构](./docs/ARCHITECTURE.md) · [设计规范](./docs/design/workspace.md) · [协作规则](./AGENTS.md) · [源码地图](./llms.txt)
- **维护**　[发布与回滚](./docs/RELEASE.md) · [合规与凭据](./docs/policy.md) · [第三方许可](./THIRD_PARTY_NOTICES.md)

## 开源定位与法律合规声明

1. **技术分享定位**：本项目以 MIT License 发布，内容为 Linux 内核网络调优、链路可观测性、本机 Wi-Fi 诊断、客户端自定义配置与主流订阅本地导入管理、开发环境配置自动化与 Tauri v2 + Rust 桌面开发实践，仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管**：作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点或订阅；应用不内置任何远端节点、商业导流或用户数据上报，所有自定义配置与 Clash（Mihomo）等主流格式订阅均由用户自行提供并在本机管理。
3. **合法使用边界与禁止用途**：使用者须遵守所在国家或地区的全部适用法律法规（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》）及相关服务条款。**严禁**将本项目用于未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产或任何侵害第三方合法权益的行为，由此产生的一切责任由使用者自行承担。
4. **隐私与凭据**：所有配置与凭据仅保存在本机受保护目录。**切勿**将服务器 IP、SSH 密钥、面板账密、API Key 或签名私钥提交到任何公开仓库。
5. **第三方组件**：发行版以独立可执行文件形式附带未经修改的开源内核 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0），由本机网络服务以独立进程启动，不与本项目代码链接；许可证全文与对应源码地址随安装包提供，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。该内核仅加载用户本机自行提供并经校验的配置。
6. **免责与下架**：本软件按“原样（AS IS）”提供，不附带任何担保（见 [LICENSE](./LICENSE)）。如认为仓库内容存在合规或侵权问题，请通过 GitHub Issue 告知，核实后将第一时间修订或移除。
