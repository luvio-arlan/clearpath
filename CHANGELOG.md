# Changelog

All notable changes to **澄径 Clearpath** (formerly Native ISP VPS & Cockpit). The release workflow publishes the section
matching the pushed tag (`## vX.Y.Z`) as the GitHub Release body (`lint-arch` enforces parity).

## Unreleased

### 代理与订阅合并为一页
- 侧栏「代理」整合概览 / 订阅 / 规则 / 中转与直连 / 内核五个分区；旧「订阅配置」深链自动跳转到「订阅」。
- 概览左栏改为线路列表 + 实时流量，不再留白；未开启代理时也可切换「规则 / 全局 / 直连」模式。
- 出口检测新增「AI 真实出口」卡片：AI 服务走独立分流时单独展示其出口 IP、地区、ASN 与纯净度。

### Clash 级规则模式
- 新增「规则」分区：按类型 / 内容 / 走向添加自定义规则、常用规则一键添加、GEOIP 自动补 `no-resolve`；下方列出内核实际生效的规则（运行中读取 Mihomo `/rules`，未运行时按合成配置预览），支持搜索。
- 中转改为「本机 → 中转 → 落地 → 出口」可视化串联，并提示可一键串联的线路组合。

### 更易懂的内核设置
- 使用场景改名为「防泄露 / 流畅兼容 / 局域网共享」，逐条说明实际改动；切换场景只调整防泄露基线，不再覆盖自定义 DNS、TLS 指纹与 TUN 栈。
- 「合并 / 托管」改为「保留订阅分组 / 澄径精简分组」并附适用说明；专家选项改为分栏「高级设置」弹窗，输入类修改可撤销。

### AI 接管（MCP）
- 澄径可作为本地 MCP Server（`clearpath --mcp`，stdio）：开放查看状态、开关代理、切模式与线路、测速、订阅管理、内核偏好、规则增删与出口检测等工具。
- 设置页与代理页可一键写入本机 Claude Code、Claude Desktop、Codex CLI、Cursor、VS Code、Windsurf、Gemini CLI 的 MCP 配置（首次写入前备份原文件）；桥接仅监听 `127.0.0.1` 并使用随机令牌，关闭开关即失效。

### 修复
- 国内网站检测常显示「未测」：原国内 IP 接口被 WAF 拦截，改为多源并发查询并以国内站点往返测延迟。
- 「保留订阅分组」模式下「国内网站直连」开关此前不生效；精简分组模式下用户自定义 `MATCH` 之后追加的国内直连规则永远不会命中——两者均改为插入兜底规则之前。
- 弹窗改为挂载到页面根节点，较宽弹窗不再被侧栏遮挡。

## v1.11.0 — 2026-12-09

> 本版同时包含未能发布的 v1.10.0 全部改动（当时 macOS 构建机未分配，Release 未生成）。

### 界面全面去 emoji，统一设计原语
- **单色地区标记**（`components/ui/RegionMark.tsx` / `lib/display.ts`）：节点、出口 IP、AI 出口、托盘与侧栏不再渲染彩色国旗，改为两位地区代码的等宽标记；订阅里的「🚀 / ⚡ / ♻️」等分组前缀只在展示层剥离，后端名称与已保存的选择不受影响。
- **策略组图标**：按名称语义（手动选择、自动测速、故障转移、负载均衡、AI、流媒体、直连、拦截）映射为线性图标，选中态使用强调色。
- **设计原语**（`components/ui/Primitives.tsx`）：统一卡片标题、图标按钮、胶囊按钮、状态点与延迟显示（小圆点 + 中性等宽数字，取代整行彩色胶囊）。

### 线路页
- 多策略组改为下拉选择器，列出每组当前使用的线路；节点名与地区标题严格左对齐。
- AI 服务行重排：状态并入名称，出口 IP 在最小窗口下也完整显示。
- 「出口与 AI 检测」标题下显示检测时间与补全进度。

### 订阅页
- 订阅卡片新增「已用 / 剩余 / 有效期 / 更新」四项大号数值与用量条（超 75% / 90% 变色）。
- 线路列表改用圆形选择框、单色地区标记、规范协议名（VLESS / VMess / Hysteria2 等）与内缩分隔线。

### 其他
- 主窗口顶栏改为「页面标题 + 当前线路」；「接管全部流量 / 未接管」等表述统一为「开启代理 / 未开启」。
- 接入节点时地区改为填写两位代码（如 `US`），自动转换存储。
- 「接入节点」弹窗改为按需加载，主窗口首屏体积回落至 439KB。

## v1.10.0 — 2026-12-09

### 🤖 AI 出口逐个实测，秒级出结果
- **Gemini 不再「未测」**（`platform/http.rs`）：Gemini 首页响应头约 30KB，超出 hyper HTTP/2 默认 16KB 上限导致请求被重置；全部 HTTP 客户端改由统一构建器创建并放宽上限，新增 `NO_RAW_HTTP_CLIENT` 门禁防止回归。
- **每个 AI 服务的真实出口 IP**（`exit_profile/`）：ChatGPT / Claude 取服务端 Cloudflare 回显，Gemini 取 Google 公共 DNS 回显的出口 `/24` 网段并与已知出口匹配；Gemini 区域改用 Google 实际判定的国家。
- **延迟取复用连接往返**：首包含 TCP/TLS/代理握手，改为测第二次往返，数值即实际使用时的响应速度。
- **两段式推送**：连通性与 AI 判定约 1–2 秒先行显示，IP 信誉与 DNSBL 随后补全，并按 IP 缓存 15 分钟。

### 🛡 安全与稳定
- **不再误关其他客户端的系统代理**（`platform/sys_proxy.rs` / `engine/commands.rs`）：此前退出 App 时会无条件关闭指向 `127.0.0.1:7897` 的系统代理（与 Clash Verge 默认端口相同）；现在仅在本引擎运行时回收，且只关闭指向本引擎端口的代理。
- **AI 防直连护栏**（`subscription/compose/ai_guard.rs`）：订阅自带规则（含 `MATCH` 到仅直连分组）会让 ChatGPT / Claude / Gemini 等域名走直连时，自动插入代理规则并在配置预览中提示；用户自定义规则与订阅的 AI 专用分组保持不变。

### ✨ 线路页重设计
- **连接主卡**：「已安全连接 / 代理未开启」大标题 + 一句话说明当前模式实际效果，模式改为「智能 / 全局 / 直连」。
- **出口与 AI 检测**：出口 IP、纯净度、风险标签一屏可读；AI 服务按行列出状态、实测出口 IP（可复制）与延迟；Google / GitHub / 国内网站三格并列。
- **线路与订阅合一**：订阅用量并入线路列表底部；窗口足够高时显示实时流量曲线。
- 移除顶栏重复的「接入节点」按钮（侧栏 `+` 保留）；订阅页线路列表的黑色分隔线修复，并新增 `NO_UNDEFINED_CSS_VAR` 门禁。

## v1.9.1 — 2026-12-09

### 🛡 macOS 开启 TUN 自动接管系统 DNS（防泄露、退出自动还原）
- **自动接管**（`helper/src/netrestore/macos.rs` / `helper/src/kernel.rs`）：内核以 TUN 模式就绪后，把所有网络服务的系统 DNS 指向 TUN 内地址 `198.18.0.2`，由 `dns-hijack` 统一交给内核解析。此前系统 DNS 仍是路由器下发的局域网地址（如 `192.168.1.1`），局域网路由比 TUN 的 `0/1`、`128.0/1` 更精确，查询会绕过 TUN 直达运营商，造成 DNS 泄露。
- **自动还原**：停止内核、关闭 TUN、内核崩溃、网络服务重启或开机自恢复时，按启动前快照还原每个网络服务的原 DNS（原为 DHCP 的还原为自动获取）；快照中残留的 `198.18.0.2` 一律视为 DHCP，避免把接管地址误存为原值。
- **开机自启修复**：开机自恢复时从已应用的配置读取 TUN 状态，接管与状态显示不再缺失。

## v1.9.0 — 2026-12-09

### 🔄 订阅自动更新（超越 Clash 的零心智体验）
- **按服务商周期后台自动更新**（`subscription/mod.rs` / `poller.rs`）：远程订阅遵循 `profile-update-interval` 响应头（缺省每 24 小时）静默更新，失败保留旧内容并记录原因；更新的是使用中的订阅时自动校验并热重载内核，无需手动点击。
- **订阅卡片**（`SubscriptionListPanel.tsx`）：悬停显示更新时间与自动更新周期；协议筛选统一为分段控件。

### 🧭 出口画像与配置预设
- **出口画像**（`exit_profile.rs` / `ExitProfilePanel.tsx`）：一键核验当前出口 IP 类型（原生 ISP / 机房）、纯净度、AI 服务可用性与 IPv6 泄露。
- **内核偏好预设**（`lib/configPresets.ts` / `CustomConfigEditor.tsx`）：「极净防泄露 / 极速兼容 / 局域网共享」三档一键套用。
- **精简连接面板**：移除低频的活跃连接排查面板，「代理线路」聚焦线路切换与出口状态。

### 🛠 修复
- **合并模式链式中转落位**（`compose/merge.rs`）：链式中转节点改为插入主策略组（与 GLOBAL 指向一致），不再误入首个 `select` 分组（如「流媒体」）。

### 🧹 代码库
- 全量移除源码注释，约束沉淀为测试与 `lint-arch` 门禁。

## v1.8.1 — 2026-12-09

### ⚡ 网络服务自动顺带更新
- **开机/开启或切订阅自动同步升级特权服务**（`lib/engine.ts` / `hooks/useEngine.ts` / `EngineToggleRow.tsx`）：App 升级后若检测到 `clearpath-helper` 版本落后，开启「接管全部流量」或点击「启用」切换订阅时会自动连贯执行一次授权升级并启动内核；若升级期间内核已在运行，状态栏浮窗与「代理线路」顶栏直接显示「同步更新」一键入口，无需再进入「系统设置」手动查找。
- **macOS 服务升级平滑交接**（`helper/src/service/macos.rs`）：卸载旧 `LaunchDaemon` 后等待旧套接字与内核优雅释放端口与虚拟网卡，再拉起新版服务，避免升级后立即启动触发端口瞬时冲突。

## v1.8.0 — 2026-12-09

### 🔧 独立代理引擎稳定性与直连模式彻底修复
- **切换「直连」立即生效**（`mihomo/mod.rs` / `engine/commands.rs` / `compose/dns.rs` / `helper/src/kernel.rs`）：切换出站模式时自动断开全部活跃长连接（`DELETE /connections`）、清空 Fake-IP 与 DNS 缓存（`/cache/fakeip/flush`、`/cache/dns/flush`），并在进出 `direct` 模式时热切换国内直连 DNS 与刷新系统解析缓存；直连状态下浮窗、托盘悬停卡、右键菜单、驾驶舱顶栏与防泄露盾统一显示琥珀色「直连中 · 不经代理」警示。
- **端口 / 外部代理冲突防护与受管内核强隔离**（`platform/tun_guard.rs` / `platform/sys_proxy.rs` / `mihomo/ipc.rs`）：启动内核前同时检测外部 `utun` 网卡、混合端口占用（如 `:7897` 被其他客户端占用）与外部系统代理配置并给出可读冲突提示；受管内核运行期间严格锁定本地受管控制器，不再静默回退连接其他客户端 IPC；切换控制器自动重连 `/traffic` 实时流量流。
- **配置保存与订阅刷新自动热重载**（`subscription/mod.rs` / `engine/commands.rs`）：修改自定义配置、直连名单、中转链或刷新当前使用中的订阅后，自动通过特权网络服务执行 `mihomo -t` 校验并原子热重载内核；导出并应用配置在受管模式下统一走安全热重载通道。
- **DNS、TUN 与崩溃恢复增强**（`compose/{dns,tun}.rs` / `helper/src/netrestore/` / `scripts/prepare-engine.mjs`）：修正 `direct-nameserver-follow-policy: true` 使内网自定义 DNS 生效，DNS 监听迁移至 `127.0.0.1:1053` 并补齐 `tcp://any:53` 劫持；随安装包离线打包并校验 `geoip.metadb` 与 `geosite.dat`，首次启动无网亦可在百毫秒内完成规则加载；macOS 崩溃恢复自动清理残留 TUN 路由（`0/1`、`128.0/1`、`198.18/15`），开机自启先检测避免与其他 TUN 客户端冲突。

### 🚀 独立 Clash / Mihomo 客户端体验全面升级
- **双模式配置合成（合并模式 / 托管模式）**（`subscription/compose/merge.rs` / `CustomConfigEditor.tsx`）：原生 Clash YAML 订阅默认启用「合并模式」，完整保留原订阅策略组、`proxy-providers`、`rule-providers` 与规则集，仅安全覆写 Clearpath 的 TUN、DNS、直连名单、链式中转、自定义规则与深度合并 `extra_yaml`；亦支持一键切换精简「托管模式」与进程识别（`find-process-mode`）。
- **TUN 虚拟网卡 + 操作系统代理双独立控制**（`platform/sys_proxy.rs` / `LineOverviewTab.tsx`）：支持 macOS（`networksetup` / `scutil`）与 Windows（注册表 + `WinInet` 实时生效）系统代理独立开关，停止或退出内核时自动清理系统代理；内置一键复制终端代理命令（`export https_proxy=...` / PowerShell `$env:HTTPS_PROXY`）。
- **常驻「代理线路」中心、多策略组切换与实时连接排查**（`CockpitApp.tsx` / `LinePicker.tsx` / `mihomo/connections.rs` / `ConnectionsPanel.tsx` / `SubscriptionListPanel.tsx`）：已接入自建主机节点时同样常驻「代理线路」导航页与浮窗「切换线路」入口；支持全部可手动切换策略组的分组切换、`DIRECT` 选项与长超时批量测速；订阅卡片新增一键「启用 / 使用中」标记；新增「活跃连接」实时排查面板，支持按域名、进程、命中规则与出站链路过滤并单条或一键断开全部连接。
- **更完善的协议与订阅解析**（`subscription/{uri,formats}.rs`）：补齐 `alpn`、`skip-cert-verify`、`httpupgrade`、Hysteria2 端口跳跃（`mport`）与证书指纹（`pinsha256`）、Shadowsocks `plugin`、YAML anchors、纯 `proxy-providers` 订阅与 `profile-update-interval` 响应头解析；`client-fingerprint` 仅作用于启用 TLS 的节点。

### 🪟 状态栏浮窗定位修复
- **修复状态栏左键 / 右键点击浮窗向右侧漂移**（`platform/window.rs` / `tray/{mod,layout}.rs`）：macOS 状态栏浮窗改用 AppKit 逻辑坐标一次性原子 `setFrame_display`，固定 `NSStatusWindowLevel` 并在激活后二次锁帧，避免 `setContentSize` 与陈旧缩放系数引起的横向漂移；收紧状态栏矩形容差至 `24pt`（超偏直接回退实时点击坐标），并修复右键抬起后状态栏图标高亮残留。

## v1.7.0 — 2026-12-09

### 🧭 澄径引擎：内置 Mihomo 内核 + TUN 一键接管
- **接管全部流量**（`HudPanel.tsx` / `EngineToggleRow.tsx` / `engine/`）：状态栏浮窗新增一键开关，首次开启时一次系统授权安装本机网络服务，之后开关 TUN 无需再输密码；支持规则 / 全局 / 直连三档出站模式，状态实时推送（启动、运行时长、自动恢复、失败原因与直达修复入口）。
- **特权网络服务 `clearpath-helper`**（`app/helper/`）：只接受启动 / 停止 / 状态 / 恢复 / 版本 / 卸载六条固定指令；本地套接字 `0600` + 对端 uid 校验（Windows 命名管道 + SDDL）；内核二进制 SHA-256 锁定、配置净化（剥离外部控制器 / 面板、拒绝越界路径与特权端口）并经 `mihomo -t` 预检；启动前快照路由与 DNS，内核异常退出时**先恢复系统网络**再按 1s/2s/4s… 退避重启，开机自动恢复。
- **退出行为**：默认退出澄径后 TUN 保持运行；可在「系统设置 → 澄径引擎」改为退出时关闭，并可一键更新或卸载网络服务。
- **直连名单与链式中转**（`subscription/bypass.rs` / `RoutingEditor.tsx`）：一条输入同时落到分流规则、Fake-IP 过滤、DNS 策略与 TUN 路由排除；内置局域网与认证页预设；支持「线路机 → 落地机」链式中转。
- **TUN 参数**：新增 MTU 与 strict-route；合成配置拆分为 `compose/{tun,dns,rules}.rs`。
- **接管冲突保护**（`platform/tun_guard.rs`）：若检测到其他客户端的 TUN 已接管公网路由，开启接管前直接提示先关闭对方 TUN，避免双 TUN 争抢导致 AI 助手、IDE 等长连接异常中断；接管生效后自动刷新系统 DNS 缓存，旧连接与旧解析立即改走新内核。
- **引擎事件日志**：启动、停止、自动恢复与失败原因写入应用日志（脱敏），便于对照排查。
- 内核随包分发：锁定 Mihomo v1.19.33（GPL-3.0，独立进程、未修改），构建时校验 SHA-256，许可证与源码地址见 `THIRD_PARTY_NOTICES.md`。

### 🌐 订阅模式：没有自建主机也能完整使用
- **真实数据替代演示数据**（`subscription/live.rs`）：只导入自有订阅、未接入主机时，浮窗与驾驶舱显示经当前线路实测的延迟 / 抖动 / 丢包、本机实时流量、连接分布、防泄露状态，以及订阅提供的已用流量、剩余流量与到期时间。
- **线路选择器**（`LinePicker.tsx` / `mihomo/proxies.rs`）：按地区分组、搜索、按延迟排序、一键测速与实时切换（切换后自动断开旧连接，立即生效）；支持自动选择与故障转移；浮窗头部点按即可打开。
- **线路总览**：驾驶舱在订阅模式下以「线路总览」替代主机面板，并隐藏仅适用于自建主机的页面；首次使用提供「导入订阅 / 接入主机」两条入口。
- **订阅信息条目自动过滤**：订阅中「剩余流量 / 到期时间 / 官网」等说明性伪节点不再出现在线路与测速中。
- 全局模式固定经由「节点选择」组，切换线路在规则与全局模式下一致生效。

### 🛡️ 质量门禁
- 新增 `HELPER_COMMAND_ALLOWLIST` / `NO_CORE_SPAWN_OUTSIDE_HELPER` 架构守卫（含负样本单测）；`scripts/prepare-engine.mjs` 拉取并校验内核、构建网络服务组件；浮窗体积预算 380 KB → 392 KB（订阅模式与线路选择器，选择器按需懒加载）。

## v1.6.3 — 2026-12-08

### 🐛 订阅导入修复
- **分享链接密码不再被篡改**（`subscription/uri.rs`）：Trojan / SS / Hysteria2 / TUIC / SOCKS 链接中用户信息里的 `+` 此前被当作空格解码，含 `+` 的密码导入后无法连接；现仅做百分号解码。
- **SIP002 明文 SS 凭据**：`method:password` 形式的用户信息若恰好能被 Base64 解码，此前会解成乱码并丢弃节点；现仅在解码结果含 `:` 时采用。
- **Base64 包裹的 Sing-box JSON** 现可识别。
- **同批导入同主机节点**（`storage/nodes.rs`）：同一服务器的多个协议条目此前在一次批量导入中互相覆盖并被计为「更新」；现保留首条，其余计为跳过。
- 删除订阅时统一使用校验后的 ID。

### 📚 文档整理
- 合并 `references/`：`vps-guide.md` + `server-routing-pitfalls.md` → [`linux-host-guide.md`](./references/linux-host-guide.md)；`wifi-doctor-commands.md` + `router-tuning-guide.md` → [`wifi-router-guide.md`](./references/wifi-router-guide.md)，同步更新 `SKILL.md` / `README.md` / `llms.txt` 与应用内提示路径。

## v1.6.2 — 2026-12-08

### 📐 侧栏与排版规范
- **侧栏底部不再重叠**（`CockpitApp.tsx` / `liquid-glass.css`）：默认窗口下导航列表溢出时，底部渐隐与独立悬挂的「收起至状态栏」按钮叠在「系统设置」上；现将「收起至状态栏」并入「系统」分组作为普通行，并新增 `max-height: 680px` 紧凑档，默认 1140×780 与最小 940×640 下侧栏均完整显示、无需滚动。
- **悬停卡片等距排列**（`TrayHoverCard.tsx`）：改为固定间距，不再按窗口高度撑开。
- **排版与对齐写入工程规范**（`AGENTS.md` / `scripts/lint-arch.mjs`）：新增「间距只用 gap、同行卡片等高等宽平行对齐、可滚动区下方不悬挂独立按钮、零重复入口、固定尺寸窗口与内容同步」规则，并以 `NO_STRETCHED_STACK` 门禁阻断满高 `flex-col` 容器使用 `justify-between` 撑开布局。

## v1.6.1 — 2026-12-08

### 🪟 状态栏浮窗排版重构
- **浮窗紧凑排版**（`HudPanel.tsx` / `TrayContextMenu.tsx`）：左键 HUD 与右键菜单此前将内容两端撑开，卡片之间出现大片空白；现改为统一间距的紧凑布局，HUD 吞吐曲线填满剩余高度，指标卡与操作按钮等宽对齐，移除与「完整看板」重复的展开按钮。
- **窗口尺寸贴合内容**（`tray/layout.rs` / `tauri.conf.json`）：右键菜单高度按实际内容与节点数量计算（节点芯片最多两行，超出可滚动），HUD 高度 488 → 468pt。
- **统一控件**：流量来源、状态栏显示与主题切换统一使用滑块式 `SegmentedControl`，副文本统一不小于 11px。

### 🧹 代码库精简
- 抽出 `hooks/usePopoverMotion.ts` 收口浮窗显隐动画与模式路由；移除 48 处装饰性 JSX 分节注释；更新 `AGENTS.md` 模块地图（`stability/`、`storage/` 子模块与样式文件）。

## v1.6.0 — 2026-12-08

### 🧩 自定义配置与主流订阅自由导入
- **多格式订阅自由导入与管理**（`subscription/{mod,parser,formats,uri}.rs` / `ProfilesTab.tsx` / `ImportSubscriptionModal.tsx`）：新增「订阅配置」独立工作区，支持用户自由导入并管理自有 **Clash / Mihomo YAML**（块式与流式 `proxies:`）、**Sing-box JSON**、**Surge `.conf`** 及 **V2Ray / URI**（明文与 Base64，覆盖 `vless` / `vmess` / `trojan` / `ss` / `hysteria2` / `tuic` / `socks5` / `http`）配置；支持订阅链接拉取（自动解析 `Subscription-Userinfo` 流量与到期时间）、文本粘贴及本地文件导入，并可按协议筛选节点一键批量接入 Clearpath 观测列表。
- **可视化自定义覆写与 Clash YAML 一键合成**（`subscription/compose.rs` / `CustomConfigEditor.tsx` / `ComposePreviewPanel.tsx`）：提供运行模式、混合端口、TUN 协议栈、Fake-IP DoH、禁用 IPv6、TCP 并发、域名嗅探、QUIC UDP/443 拦截、自定义分流规则与附加 YAML 编辑；实时校验 Fake-IP 下缺少 `,no-resolve` 的 `GEOIP` 规则并支持一键补全，合成标准 Mihomo v1.19+ 配置，支持一键复制、保存本地及通过本地控制器（`PUT /configs?force=true`）热加载至正在运行的 Mihomo。
- **本地私有存储与安全边界**（`storage/subscriptions.rs` / `mihomo/ipc.rs`）：所有订阅清单、原始配置、自定义覆写与导出文件均以 `0600` 权限原子写入 `~/.config/clearpath/`，严格校验配置 ID 防路径穿越，UI 自动脱敏订阅 URL，不内置任何远端节点或订阅源。

## v1.5.1 — 2026-12-08

### 📐 窗口缩放自适应
- **吞吐曲线随窗口双向伸缩**（`OverviewTab.tsx`）：曲线高度此前测量自身容器、只增不减，放大后再缩小会被撑住并出现滚动；改为绝对定位图层后高度仅由布局决定，940×640 最小窗口下总览完整显示且无需滚动。
- **侧栏与窄窗口排版**（`CockpitApp.tsx` / `NodeRailList.tsx` / `liquid-glass.css`）：窗口较矮时侧栏行高与分组间距自动收紧，较窄时侧栏收窄至 220pt，「系统设置」不再被裁切；溢出时隐藏滚动条并柔和渐隐。指标卡与服务器负载在窄卡片下自动缩小字号、精简次要文字，不再折行或截断。
- **曲线不再下冲**（`lib/chartPath.ts`）：平滑曲线的控制点限制在相邻数据之间，尖峰旁不再画出低于零的虚假波谷（新增单测）。

### 🎯 窗口红绿灯精确对齐
- **红绿灯按钮收进悬浮侧栏**（`tauri.conf.json`）：macOS 默认位置恰好落在侧栏圆角起点，关闭按钮压在圆角弧线上、显得被裁切；现通过 `trafficLightPosition` 将按钮置于侧栏内，距侧栏顶边与左边均为 13pt，与圆角同心并与工具栏标题行对齐。

## v1.5.0 — 2026-12-08

### ✨ Apple 级材质系统与界面全面重构
- **原生玻璃固定为 Regular 磨砂材质**（`platform/window.rs` / `commands.rs` / `lib.rs`）：主窗口与状态栏浮窗不再在高透明度下切换为几乎不模糊的 Clear 材质，修复窗口背后的文字透出、内容难以辨认的问题；透明度滑块仅调节着色层厚度，背景始终保持模糊。
- **统一系统色板与语义材质**（`styles/palette.css` / `styles/liquid-glass.css`）：以 Apple 系统色与标签灰阶重建曜石黑 / 简洁白双皮肤，替换约 330 处零散的透明度填充与描边；玻璃仅用于导航层（悬浮侧栏、工具栏胶囊、弹窗与提示框），内容区改为安静的实体卡片，不再玻璃叠玻璃；数字改用 SF 等宽数字字形。
- **原生风格控件与设置页重排**（`components/ui/Controls.tsx` / `SettingsTab.tsx` / `GlassTransparencyControl.tsx`）：新增弹簧开关、滑块式分段控件与分组列表，系统设置改为「系统设置」式分组布局与彩色图标，玻璃透明度控制精简为细滑块加三档预设。
- **总览自适应铺满窗口**（`OverviewTab.tsx` / `hooks/useElementHeight.ts`）：顶部四项核心指标（健康 / 延迟 / IP 纯净度 / 本月流量），吞吐曲线自适应填满剩余高度，底部为紧凑服务器负载条与订阅操作，消除下方大片留白。
- **侧栏更舒展、界面去冗余**（`CockpitApp.tsx` / `NodeRailList.tsx`）：侧栏改为内嵌悬浮圆角面板并放宽行高与分组间距；移除总览底部静态信息条（仅在面板通道不安全时显示警示）与工具栏重复的主题切换按钮。
- **对比度门禁**（`lib/palette.test.ts`）：新增单测解析色板并强制双主题正文对比度不低于 4.5:1。

## v1.4.0 — 2026-12-08

### ✨ Apple 级液态玻璃整体视觉升级
- **原生系统级液态玻璃折射材质**（`platform/window.rs` / `tauri.conf.json` / `styles/liquid-glass.css`）：为桌面主窗口与状态栏浮窗全面引入原生玻璃背景材质——macOS 26+ 原生启用 `NSGlassEffectView`（支持 Regular / Clear 自适应折射与交互响应），macOS 12–15 自动回退至 `NSVisualEffectView`，Windows 11/10 自动启用 `Acrylic` 圆角透明边框；同步重构曜石黑与简洁白双皮肤的多层高光棱线、双环对比描边、弹窗、导航胶囊、状态徽章与全屏更新视图，兼顾通透层次与高可读性。
- **可自定义液态玻璃透明度**（`models.rs` / `commands.rs` / `GlassTransparencyControl.tsx` / `SettingsTab.tsx`）：在「系统设置 → 外观与状态栏」新增「液态玻璃透明度」控制条（`0%–85%`，默认 `52%`）与三档快捷预设（实体 / 均衡 / 通透），拖动时 60fps 实时联动主窗口、状态栏面板与悬浮提示框的透光与折射强度，并持久化同步至所有窗口。

### 💬 状态栏悬浮预览卡与全站液态玻璃悬浮提示
- **状态栏鼠标悬浮液态玻璃预览卡**（`tray/mod.rs` / `tray/layout.rs` / `TrayHoverCard.tsx`）：替换原生系统纯文本悬浮提示，鼠标悬停菜单栏/托盘图标后以非抢焦、鼠标穿透方式浮现紧凑液态玻璃预览卡，实时展示当前观测目标健康分、延迟与抖动、实时上下行速率与防护状态，点击即可平滑过渡至完整面板或快捷菜单。
- **应用内全站液态玻璃悬浮提示框**（`LiquidTooltipLayer.tsx` / `tooltipPosition.ts` / `SparklineChart.tsx` / `StabilityChart.tsx`）：统一接管应用内 60+ 处原生提示与曲线悬浮读数浮标，提供带弹簧动效、边缘自动上下翻转与高光描边的液态玻璃提示框。

## v1.3.4 — 2026-12-07

### 📈 全周期稳定性曲线全面优化（24h / 7天 / 30天 / 全部历史）
- **修复曲线左右留白与非线性时间轴**（`StabilityChart.tsx`）：修复首次无数据时 `ResizeObserver` 未挂载导致图表被锁死在 620px 居中留白的问题，现按真实容器宽度 100% 铺满；X 轴改为按真实时间戳线性排布，中间时间刻度与悬停定位精准对齐真实时刻。
- **统一未观测间隙的视觉表达**（`stability.ts` / `StabilityChart.tsx` / `stability/report.rs`）：24h / 7天 / 30天 / 全部历史在休眠或未观测间隙处统一使用柔和虚线桥接（无填充面积），不再呈现吓人的零散断截与孤立蓝点；真实离线断线仍严格断开并标红。
- **状态分段条整点对齐与旧单样本去噪**（`stability/report.rs`）：状态分段条边界对齐至整点步长，避免刷新时跨格抖动拆分；旧历史单次冷切换采样不再误判为整格降级黄条。

## v1.3.3 — 2026-12-07

### 📈 稳定性多周期曲线修复与视觉收敛
- **修复 7 天 / 全部历史曲线碎断与瞬时降级误涂黄**（`stability/report.rs` / `StabilityChart.tsx`）：将 7 天曲线聚合步长对齐至 3 小时并按合理多日阈值（7 天 18h / 30 天 24h）判定断点，避免笔记本夜间合盖休眠把 7 天趋势切碎成多段孤岛；聚合状态过滤不足 30 秒且占比低于 10% 的极短瞬时降级毛刺；为延迟曲线补齐上下界钳位并收敛稀疏区间的状态色带宽度，消除 P95 曲线下探穿底与巨幅色块遮挡。

### ✨ Wi-Fi 诊断界面精简与去冗
- **极简空态与仅保留可落地调优项**（`WifiDoctorTab.tsx` / `WifiEmptyState.tsx`，移除 `WifiRouterGuideCard.tsx`）：移除空态顶栏重复按钮、三列宣传卡与底部检测项横条，收敛为居中极简操作卡；移除本机无法直接修改的路由器后台卡片及「去调优」按钮；仅在确实检测到 2.4GHz 回落或网卡优先级非首位时才展示对应一键本机调优按钮，界面更干净克制。

## v1.3.2 — 2026-12-07

### ⚡ 非活跃节点后台轻量稳定性探活
- **全节点连续稳定性监测**（`stability/standby.rs` / `metrics.rs` / `poller.rs`）：新增独立于主轮询器的后台轻量探活任务，每 60 秒对未选中的备用/落地节点按 150ms 节流逐个执行单次非阻塞 TCP 握手探测（不拉取 3x-ui 面板、不建 SSH 隧道、不争抢主轮询锁 `poll_lock`、零额外高频落盘），同步写入 24h 分钟桶与全历史稳定性统计，消除切走节点后的大段「未观测」空白；本机断网时整轮共享一次物理网卡校验并自动跳过，休眠唤醒与切换/删除节点时自动防重入。

## v1.3.1 — 2026-12-07

### 🐛 客户端配额与稳定性观测修复
- **多入站共用客户端去重**（`xui.rs`）：当同一云主机配置多个入站（如主入站与直出备用入站）并复用相同 `email` 时，3x-ui 接口会在多个入站的 `clientStats` 中重复返回同一条流量记录；现按非空 `email` 去重合并（流量取 `max` 不重复累加，保留在线态与订阅元信息），消除重复卡片、单用户误显「用户订阅」页签与总览流量翻倍统计问题。
- **彻底隔离本机断网对历史与稳定性统计的污染**（`poller.rs` / `metrics.rs` / `platform/uplink.rs`）：探测失败时改为先经物理网卡校验本机网络可达性，确认本机断网或无默认路由（如 Wi-Fi 关闭）时同时跳过 `StabilityStore` 与 24h `history.json` 写入，避免本机离线被误记为云主机断线并引发红块与 0 次断线的口径矛盾。
- **消除单次抖动误标红与报表指标自洽**（`stability/mod.rs` / `stability/report.rs` / `StabilityMonitorCard.tsx`）：未达连续失败确认阈值（`ENTRY_STREAK`）的单次探测超时不再计入 `offline_secs` 或向历史桶写入离线态；历史局部丢包（仍有有效 RTT）不再误判为断线红块，连续离线区间按单次断线聚合，事件日志为空但含历史聚合断线时展示准确提示文案。

## v1.3.0 — 2026-12-07

### 📈 节点稳定性监控（全历史曲线 + 断线记录 + 事件日志）
- **全历史可用率看板与多周期曲线**（`StabilityMonitorCard.tsx` / `StabilityChart.tsx` / `NetworkTab.tsx` / `stability/`）：在「链路测速」顶部新增节点稳定性监控卡片，支持 **24 小时 / 7 天 / 30 天 / 全部历史** 切换；提供可用率（Uptime %）、累计断线次数、累计离线时长与最长连续在线时长 4 项核心指标，搭配绿/黄/红/灰状态页分段条、断线标红且真实断点的历史延迟曲线，以及可折叠的断线事件时间线与二级脱敏日志展开，全面适配暗色（曜石黑）与浅色（简洁白）双皮肤。
- **防误报状态机、休眠排除与有界持久化**（`stability/` / `storage/stability.rs` / `storage/schema.rs` / `poller.rs`）：采用连续失败确认与 90 秒闪断合并防抖，确认断线前按需经物理网卡校验本机网络连通性，隔离本机断网误报；系统合盖休眠与退出重启时段自动冻结并从宕机时长中扣除，避免把休眠/关机误计为云主机宕机；数据采用 `0600` 原子写入 + `SaveGate` 落盘至 `stability.json`（保留 90 天小时桶 + 5 年日归档桶 + 上限 500 条事件），并将本地存储 Schema 升级至 `v2`，自动从既有 24h 历史桶无损回填初始数据。
- **脱敏诊断包联动**（`diagnostic.ts` / `AuditTab.tsx`）：「复制诊断包」自动附带近 7 天节点稳定性摘要、最近断线事件与脱敏关键日志，并过滤真实 IP、URL 与凭据。

### 🐛 断线观测准确性修复
- **彻底拦截断线时本地虚拟网卡假握手**（`local_probe.rs` / `platform/uplink.rs`）：物理网卡直连全端口探测失败后严禁回退信任裸 TCP 握手，仅接受面板 HTTP HEAD 或严格校验 `SSH-` 协议头前缀的 SSH Banner，杜绝主机失联时误报极低假延迟与 0% 丢包。
- **细化 SSH 断联错误归因**（`ssh.rs` / `carrier_probe.rs`）：精准区分连接超时、握手失败、主机指纹校验失败、DNS/网络离线、目标不可达/中断（含空 `stderr` + 退出码 `255`）与真实免密认证失败。
- **区分节点离线态与真实 0 流量闲置**（`xui.rs` / `metrics.rs` / `OverviewTab.tsx` / `PopoverHud.tsx`）：采样点与历史桶引入三态节点状态（在线 / 降级 / 离线），无面板节点不再误标为面板断开，面板失联时 VPS 吞吐区明确显示离线态而非 `0.0 KB/s`。

## v1.2.0 — 2026-12-07

### 🪟 Windows 全方位对标与自动更新加固
- **系统代理适配与双源更新检测**（`Cargo.toml` / `updater/mod.rs`）：为 `reqwest` 启用 `system-proxy`，每次检查更新动态读取当前 Windows / macOS 系统代理设置，解决开机自启或使用系统代理模式时无法检测新版本的问题；优先查询 GitHub Releases API，在网络受限或触发匿名限流时自动回退至 Releases CDN `latest.json`，并按当前系统与架构精确校验对应签名更新包是否就绪；后台静默巡检启动约 45 秒后即执行首检，并实时同步托盘右键菜单更新提示。
- **Windows NSIS 平滑热更新与退出前清理**（`tauri.conf.json` / `commands.rs` / `useUpdater.ts` / `AppUpdateView.tsx`）：显式配置 `windows.installMode: "passive"` 自动覆盖安装与重启，将安装包下载超时放宽至 180 秒；安装前调用 `prepare_for_update` 刷新 24 小时历史桶并回收 SSH 隧道子进程，全屏更新视图同步支持 Windows 无边框窗口拖拽。
- **Windows Wi-Fi 频宽识别与多屏体验对标**（`wifi/windows*.rs` / `tray/mod.rs` / `SettingsTab.tsx`）：原生解析 `WLAN_BSS_ENTRY` 802.11 信息元素（HT / VHT / HE 6GHz / EHT，覆盖 20–320 MHz），补齐 Windows 信道频宽展示与 `WIDTH_80_CAP` 诊断项，并对齐 macOS 实时阶段进度、6 项网卡顺位及 5GHz 重连反馈；多屏混合 DPI 下先定位目标显示器再调整托盘浮窗尺寸，系统设置页显示 Windows 本地配置路径。

### 🚀 三阶段原子化验签发版流水线
- **无竞态发布与离线密码学验签**（`.github/workflows/release-app.yml` / `scripts/release-manifest.mjs` / `lint-arch.mjs`）：将发布流水线重构为「macOS + Windows 质量门禁 → 三端并行构建 → 单一原子发布」三阶段；发布前集中收齐 Apple Silicon、Intel 与 Windows NSIS 全部 8 项平台产物，使用仓库 Ed25519 公钥离线校验全部 `.sig` 签名与版本绑定，生成确定性 6 平台键 `latest.json` 与 `SHA256SUMS.txt`，经草稿上传齐全后一次转正，并自动执行线上 `latest.json` 与安装包 HEAD 可达性验收。

### 🧱 工程稳定性与可维护性加固
- **模块化治理与并发持久化保护**（`ip_care/` / `storage/` / `styles/` / `tests/invariants.rs` / `app/budget.json`）：完成 `ip_care` 与前端样式表拆分，引入 `SaveGate` 世代防乱序写盘与有界 SSH/HTTP 输出上限，完善 24 小时历史分桶与多网卡 Wi-Fi 路由匹配，新增后端不变量集成测试、前端体积预算与跨平台静态架构门禁。

## v1.1.0 — 2026-12-06

### ⚡ 零门槛接入与轻量化观测
- **一键自动识别接入**（`exit_detect.rs` / `mihomo/` / `AddNodeModal.tsx`）：打开「接入观测节点」默认自动探测当前本机公网出口 IP、地区、ASN/运营商及本机活跃代理名称，无需配置 3x-ui 面板或 SSH 密钥即可一键接入，开启延迟测速、防泄露与 IP 纯净度监测。
- **轻量化观测模式**：未绑定面板的节点不再误扣健康分或弹出缺失面板告警，总览页同步显示「轻量化观测 / 本机直测」；手动与 JSON 接入也放宽为仅需公网 IP 或域名。

### 🎨 托盘菜单精简与定位加固
- **托盘右键菜单精简与显示优化**（`TrayContextMenu.tsx` / `PopoverHud.tsx` / `format.ts` / `index.css`）：精简高频入口（顶部节点卡内点击地址即可复制并内置刷新按钮，下方保留「驾驶舱 / Wi-Fi / 防泄露」三宫格与状态栏/主题切换），收窄菜单内容并扩充透明窗体外边距与阴影范围，彻底消除浅色模式下外阴影被窗体边缘裁切或底部圆角截断的问题；多节点标签支持同名城市自动消歧与自动换行，隐藏多余滚动条。
- **右键弹窗定位防飘移加固**（`tray/layout.rs` / `tray/mod.rs`）：基于物理点击坐标锁定目标显示器，过滤 macOS/Windows 偶发的脏 `rect` 坐标并在异常时回退至点击坐标；切换 HUD 与菜单高度时先调整尺寸再定位并在 `show()` 后复核坐标，macOS 启用 `set_visible_on_all_workspaces(true)` 避免跨桌面空间飘移。
- **文案清理**：移除接入向导与 AI 诊断提示词中的历史旧项目名称引用。

## v1.0.2 — 2026-12-06

### 🎨 图表与截图
- **折线图按真实宽度绘制**（`SparklineChart.tsx`）：此前固定 620 宽的 `viewBox` 在宽卡片（链路延迟）里两侧留白居中、在窄卡片（总览吞吐、IP 趋势）里整体缩小导致刻度文字只有 7–8px；现用 `ResizeObserver` 按容器实际宽度 1:1 绘制，悬停定位同步变准。总览吞吐图加高以填满一屏。
- README 截图按 v1.0.1 界面重拍（总览、曜石黑、链路、体检、防泄露盾、状态栏 HUD），演示 IP 为文档地址。

## v1.0.1 — 2026-12-06

### ✂️ 产品减法：每个入口都要有用
- **总览一屏看完**：移除总览页与「链路测速」完全重复的三网回程卡片（三网质量只在「链路测速」展示），1140×780 窗口下总览不再需要滚动。
- **「用户订阅」按需出现**：面板只有一个客户端时，该页与总览配额卡内容完全相同，现自动隐藏；有多个客户端时才显示，按客户端拆分配额。侧边栏分组「监控与订阅」改为「监控」。
- **设置页去掉刷新频率**：2 s 活跃 / 15 s 后台的分层轮询是调好的默认值，手动调整只会多耗电或变迟钝；已保存的自定义值仍然生效。外观主题与状态栏显示统一为同一行式分段控件。
- **AI 诊断包修复**：复制给 AI 的提示词此前引用了 SKILL 中不存在的 Stage 5.5 / 6 / 7，现已对齐到实际的 Stage 0–5；「让 AI 部署」提示改为主机基线验收、内核调优与加固。
- **用语中性化**：「送中 / 防送中 / 风控盾 / 零风控」等俚语统一改为「地区判定 / 地区一致性 / AI 服务可用性 / 不改出口」。
- **演示数据不再使用真实公网 IP**，统一改为 RFC 5737 文档地址 `203.0.113.88`。

### 🌐 网络调优脚本化（修复）
- **`fq` 持久化修复**：新增幂等 `scripts/vps-fq-persist.sh`，取代文档里内联的 `ExecStart=/bin/sh -c '...awk "{print \$5}"...'`——该写法要让 `$` 穿过 systemd 与 `sh` 两层转义，容易静默失效，且在 `default dev wg0` 这类无 `via` 的默认路由上会取错网卡；现改为独立 helper 并按 `dev` 关键字解析。单元名仍为 `vps-fq-qdisc.service`，体检项兼容。
- **DNS 加固脚本化**：新增 `scripts/vps-dns-harden.sh`，3/3 探测通过才保留（最多 3 个）、原子替换并首次备份、全部失败不改动；修复 pitfalls 文档版本因前导空格只保留 2 个上游的问题。
- **sysctl 基线**：`nf_conntrack_max` 改为 `-` 前缀，conntrack 未加载时 `sysctl --system` 不再报错。

### 🤖 AI 友好度
- 新增 `CLAUDE.md`（导入 `AGENTS.md`）、`.github/copilot-instructions.md` 与 `llms.txt`；`AGENTS.md` 增加「AI 快速上手」与改动入口表，模块地图补齐 `models.rs` / `inbox.rs` / `demo/` / `platform/window.rs` / `wifi/speedtest.rs`。
- 质量门禁新增 `--fast`（lint + tsc + 单测，秒级）与 `--no-xwin`，每步打印耗时并在失败时标明失败步骤；`NO_RESOLV_ROTATE` 覆盖 `scripts/*.sh`。
- README 重写：以「三段链路归因」为主线，篇幅减半，补充主机调优一行命令与 AI 协作入口。

## v1.0.0 — 2026-12-04

### 🧭 1.0 正式版：更准的检测、更快的界面、可演进的数据
- **延迟与丢包更诚实**（`local_probe.rs` / `metrics.rs` / `poller.rs`）：单次探测失败会先复测确认，确认失败才计入丢包；测量方式切换（物理网卡 TCP / HTTP / SSH 估算）时重新分段计算抖动，不再把方式切换误报为网络抖动；电脑睡眠唤醒后自动重置网卡与端口缓存并重新分段。链路页标题显示实际测量方式，悬停可看到说明。
- **自动识别更多 Mihomo 客户端**（`mihomo/`）：除 Clash Verge Rev 外，自动发现 Clash Party（原 Mihomo Party）与 Sparkle 的 Unix Socket / Named Pipe，以及 TCP 控制器（9097 / 9090），并记住上次可用的端点；分流占比统计排除 REJECT 规则命中的连接。
- **Windows 体验补齐**（`wifi/windows*.rs` / `tray/`）：Wi-Fi 体检改为主动扫描并等待系统扫描完成通知（最长 4s），不再固定等待 6s；托盘图标角标随链路健康显示绿 / 黄 / 红；「Wi-Fi 优先」修复以路由表实际结果为准，取消管理员授权会明确提示。
- **启动与切页更快**（`main.tsx` / `CockpitApp.tsx`）：托盘浮窗与主窗口分别按需加载各自代码，次级页面与二维码组件懒加载并在空闲时预取；三网探测在窗口显示时立即唤醒刷新。
- **界面整理**：「出口与防泄露」移入防泄露盾页面；AI 端点返回 401 / 404 时显示「可达」；内核体检未通过项排在最前，已通过项折叠为标签；延迟图新增纵轴刻度；侧边栏支持键盘焦点高亮与无障碍当前页标记；提示消息移至底部，不再遮挡卡片；皮肤名称统一为「简洁白 / 曜石黑」。
- **应用内更新**：沉浸式下载与安装流程；后台每 6 小时检查一次新版本（按实际时间计算，睡眠期间也会计入），同一版本只提醒一次，并跳过草稿与预发布版本。

### 🛡️ 数据安全与可诊断性
- **数据格式版本与防降级覆盖**（`storage/schema.rs`）：配置目录新增 `schema.json` 记录数据格式版本；若检测到由更新版本写入的数据，本版本自动转为只读，避免降级后覆盖新数据。数据文件格式不变，旧版本仍可读取。
- **本地脱敏日志**（`storage/log.rs`）：新增滚动日志（`~/.config/clearpath/logs/`，最多 2 × 512 KB），写入前隐去 IP 地址，并记录程序崩溃信息。以往被静默忽略的后台保存失败，以及体检 / IP 养护 / 三网探测的失败原因，现在都会写入日志；「复制 AI 诊断包」会附带最近的异常记录。

### 🧹 工程治理（AI-Native Garden）
- 质量门禁加固：单测改为自动发现全部 `*.test.ts`；前端体积预算改为构建后按托盘浮窗 / 主窗口分别核算；除 `storage/` 外，任何 Rust 文件默认禁止阻塞式 `std::fs` 读写；单文件行数上限从 800 降至 680 并只降不升；10–10.5px 小字号的使用总数只降不升（`SMALL_TEXT_RATCHET`）。每条新规则都先用故意违规的样例验证能拦截，再恢复。
- 模块拆分：`storage/`、`jobs.rs`、`tray/`、`mihomo/`、`ip_care_exit.rs`、`ip_care_intel.rs`。
- 移除已停止维护的 `serde_yaml`（连带移除 `unsafe-libyaml`）。
- 修复 Windows 非英文系统下 ping 结果无法解析的问题（法语 / 日语 / 俄语）。
- README 截图全部按当前界面重拍并改用 WebP（3.9 MB → 0.6 MB）；发版说明移至 `docs/release.md`；`AGENTS.md` 模块地图已与代码同步。

## v0.1.3 – v0.5.4 — 2026-11-27 至 2026-12-04

早期版本摘要（逐条细节见 Git 历史）：

- **v0.5.x**：品牌更名为「澄径 Clearpath」并无损迁移本地目录；新增「IP 养护」主视图（多源 GeoIP、DoH DNSBL、每日低频只读巡检与趋势告警）；侧边栏节点拖拽排序；浅色皮肤焕新。
- **v0.4.x**：Windows 全特性对齐（无边框窗体、Win32 原生物理网卡 RTT、开机自启、单实例、PowerShell 交接脚本）；跨平台 `check.mjs` 门禁与 macOS + Windows CI 矩阵；三网回程采样细化。
- **v0.3.x**：本机「Wi-Fi 诊断」（串行射频体检、P0/P1/P2 归因、安全重连 5GHz 与服务优先级置顶、路由器品牌识别与调优指引）；内核体检持久化与自动首检；托盘液态玻璃菜单；存储并发写与 SSH 子进程防泄漏加固。
- **v0.2.0**：面板 API 全程走 SSH `-L` 加密隧道；修复 SSH 参数注入并收口统一构建器；全字段输入校验与严格 CSP；内核体检新增 DNS 上游可达性；物理网卡绑定的真实 RTT；24h 趋势按真实时间窗下采样。
- **v0.1.3**：共享配额默认值调整，AI-Native 门禁与版本一致性检查。
