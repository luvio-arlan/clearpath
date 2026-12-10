<div align="center">
  <img src="./docs/images/app-icon.png" width="96" height="96" alt="澄径 Clearpath" />
  <h1>澄径 Clearpath</h1>
  <p><strong>一眼看清卡在哪一段：本机 Wi-Fi、本机网络栈，还是远端 Linux 主机。</strong></p>
  <p>零 Agent 的跨平台网络可观测桌面工具（macOS &amp; Windows）+ 一份可直接执行的 Linux 网络调优手册</p>
  <p>
    <a href="https://github.com/luvio-arlan/clearpath/releases/latest"><img src="https://img.shields.io/github/v/release/luvio-arlan/clearpath?style=flat-square&color=34c759" alt="Release" /></a>
    <a href="https://github.com/luvio-arlan/clearpath/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/luvio-arlan/clearpath/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-0a84ff?style=flat-square" alt="macOS | Windows" />
    <img src="https://img.shields.io/badge/License-MIT-8e8e93?style=flat-square" alt="MIT" />
  </p>
</div>

<p align="center"><img src="./docs/images/cockpit-titanium-overview.webp" width="100%" alt="Clearpath 代理概览" /></p>

> [!NOTE]
> 个人开源技术分享项目，用于本机诊断、自定义客户端配置管理与自有主机运维观测；支持用户自由导入并管理自有配置，不提供任何网络接入、服务器或商业服务。使用前请阅读[合规声明](#开源定位与法律合规声明)。

## 2.2 新变化

- **实时流量，原生般丝滑**：本机速率直接取自 Mihomo 每秒推送，按真实时间铺开；曲线画在 GPU 合成层上，每帧只平移不重绘，60 fps 连续滚动。悬停即冻结读数，刻度带滞回与缓动，尖峰进出不再一缩一放；刚开启时曲线从左缘铺开，攒满一分钟后转为平移。
- **曲线不再打圈**：改用单调三次插值，1 秒实时流与轮询历史混在一起、间隔再不均匀，也不会回卷或越过数据点。
- **状态栏图标放哪就在哪**：浮窗改为非激活面板，右键不再激活整个应用；刘海屏上拖好的图标不会再被应用菜单挤回「≫」。

## 2.x 一览

- **规则看得见出口**：每条规则最终从哪个 IP 出去、地区与纯净度一目了然；输入网址即可定位命中的规则与出口，未实测的线路如实标注。
- **代理一页看全**：顶栏只留「概览 · 订阅 · 规则 · 配置」四个分区；中转链、直连名单与内核参数合并进「配置」，改动即热重载。
- **延迟一套标准**：线路、AI 服务、托盘与浮窗统一分档，小圆点表达质量、数字保持中性。

  | ≤ 250 ms | 251–400 ms | 401–500 ms | > 500 ms / 超时 |
  | :---: | :---: | :---: | :---: |
  | 🟢 流畅 | 🔵 良好 | 🟡 偏慢 | 🔴 较差 |

- **出口与 AI 实测**：ChatGPT / Claude / Gemini 逐个回显服务端看到的出口 IP、纯净度与复用连接延迟；订阅规则会让 AI 走直连时自动改走代理。

## 它解决什么

| 链路分段 | 常见元凶 | Clearpath 怎么看 |
| :--- | :--- | :--- |
| **本机客户端配置** | 订阅格式各异、分流与 DNS 难调、多客户端 TUN 冲突 | 内置 Mihomo 内核一键 TUN 接管；导入自有 Clash / Sing-box / V2Ray / Surge 订阅，按地区测速切换线路，直连名单一处配置四处生效 |
| **AI 服务出口** | AI 域名被规则误判直连、出口被识别为机房、Gemini 区域漂移 | 实测服务端回显的出口 IP 与延迟，静态求值首条命中规则并插入代理护栏 |
| **本机 Wi-Fi** | 掉回 2.4 GHz、同频拥堵、Bufferbloat | 串行射频体检 + RPM 负载延迟，一键安全调优 |
| **本机网络栈** | 虚拟网卡干扰测速、DNS / IPv6 不一致 | 绑定物理网卡测真实 RTT，出口与 IPv6 一致性核验 |
| **远端 Linux 主机** | `fq` 回退、sysctl 被覆盖、DNS `rotate` 超时、IP 进黑名单 | SSH 只读内核体检、回程探测、DNSBL + 多源 GeoIP |

## 设计原则

| 原则 | 落到实处 |
| :--- | :--- |
| **零 Agent** | 远端主机不装任何东西：体检、回程探测、面板遥测全走 SSH，面板只走 `-L` 加密隧道，断开即暂停、绝不降级明文 |
| **本机优先、零遥测** | 配置与历史只存本机 `0600` 文件；无上报、无内置节点或订阅；异常时一键复制**脱敏诊断包** |
| **不添乱** | 与 Clash Verge 等客户端共存：只回收自己设置的系统代理，未运行时绝不触碰本机网络；托盘浮窗不抢焦点、不挤占菜单栏 |
| **原生且轻** | Tauri v2 + Rust，窗口隐藏即停止推送与动画；前端分包按体积预算卡关 |
| **规矩写成门禁** | 32 条可执行架构守卫 + `clippy -D warnings` + 280 余项单测与集成测，macOS 与 Windows 双端 CI 同一条 `scripts/check.sh` |

## 截图

| 钛银白 · 代理概览 | 曜石黑 · 代理概览 |
| :---: | :---: |
| <img src="./docs/images/cockpit-titanium-overview.webp" alt="钛银白代理概览" /> | <img src="./docs/images/cockpit-obsidian-overview.webp" alt="曜石黑代理概览" /> |
| <img src="./docs/images/cockpit-network.webp" alt="链路稳定性" /> | <img src="./docs/images/cockpit-wifi.webp" alt="Wi-Fi 诊断" /> |

<p align="center"><img src="./docs/images/cockpit-hud-duo.webp" width="80%" alt="状态栏浮窗" /></p>

## 快速开始

**安装**：从 [Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 下载 macOS `.dmg` 或 Windows `.exe`，应用内验签更新；未配置主机时先展示演示数据。

**源码构建**（Node 22+、pnpm、Rust 1.90+、[Tauri v2 依赖](https://v2.tauri.app/start/prerequisites/)）：

```bash
git clone https://github.com/luvio-arlan/clearpath.git && cd clearpath
pnpm --dir app install && pnpm --dir app tauri dev
```

调试 TUN 引擎前先运行 `node scripts/prepare-engine.mjs --dev`：下载锁定版本的 Mihomo 内核并校验 SHA-256，再构建本地网络服务组件。

**调优自己的 Linux 主机**（幂等）：

```bash
ssh <host> 'sudo tee /etc/sysctl.d/99-vps-tuning.conf >/dev/null && sudo sysctl --system' < references/sysctl-bbr-tuning.conf
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh        # fq 开机持久化
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh        # 仅保留可达 DNS，禁用 rotate
ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh   # 假死自愈 + 6h 防循环冷却
```

## 文档

| 文档 | 内容 |
| :--- | :--- |
| [SKILL.md](./SKILL.md) | AI 运维手册：基线 → 内核调优 → 加固 → 看板接入 → Wi-Fi → IP 信誉 |
| [AGENTS.md](./AGENTS.md) | 工程规范、模块地图与门禁（`bash scripts/check.sh` 为唯一提交门禁） |
| [references/](./references/) | [Linux 主机基线与调优排障](./references/linux-host-guide.md)、[Wi-Fi 诊断与路由器调优](./references/wifi-router-guide.md)、Mihomo 覆写与规则模板 |
| [CHANGELOG.md](./CHANGELOG.md) · [docs/release.md](./docs/release.md) | 版本记录 · 签名与发版 |
| [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) | 随包第三方组件（Mihomo，GPL-3.0）的许可证与源码地址 |

## 开源定位与法律合规声明

1. **技术分享定位**：本项目以 MIT License 发布，内容为 Linux 内核网络调优、链路可观测性、本机 Wi-Fi 诊断、客户端自定义配置与主流订阅本地导入管理、开发环境配置自动化与 Tauri v2 + Rust 桌面开发实践，仅用于技术交流、学习研究与合法合规的个人开发环境维护。
2. **非服务与零托管**：作者与贡献者**不提供、不推荐、不代购、不托管**任何服务器、网络接入服务、节点或订阅；应用不内置任何远端节点、商业导流或用户数据上报，所有自定义配置与 Clash（Mihomo）等主流格式订阅均由用户自行提供并在本机管理。
3. **合法使用边界与禁止用途**：使用者须遵守所在国家或地区的全部适用法律法规（包括但不限于《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国计算机信息网络国际联网管理暂行规定》）及相关服务条款。**严禁**将本项目用于未经授权的网络侵入、绕过法定网络监管、非法经营、商业转售、灰黑产或任何侵害第三方合法权益的行为，由此产生的一切责任由使用者自行承担。
4. **隐私与凭据**：所有配置与凭据仅保存在本机受保护目录。**切勿**将服务器 IP、SSH 密钥、面板账密、API Key 或签名私钥提交到任何公开仓库。
5. **第三方组件**：发行版以独立可执行文件形式附带未经修改的开源内核 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0），由本机网络服务以独立进程启动，不与本项目代码链接；许可证全文与对应源码地址随安装包提供，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。该内核仅加载用户本机自行提供并经校验的配置。
6. **免责与下架**：本软件按“原样（AS IS）”提供，不附带任何担保（见 [LICENSE](./LICENSE)）。如认为仓库内容存在合规或侵权问题，请通过 GitHub Issue 告知，核实后将第一时间修订或移除。
