# Changelog

All notable changes to **澄径 Clearpath** (formerly Native ISP VPS & Cockpit). The release workflow publishes the section
matching the pushed tag (`## vX.Y.Z`) as the GitHub Release body (`lint-arch` enforces parity).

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

## v0.5.4 — 2026-12-04

### ✨ 交互升级、IP 养护白话化与总览视觉精修
- **侧边栏 VPS 节点支持上下拖拽重排**（`NodeRailList.tsx` / `storage.rs` / `commands.rs`）：零依赖 Pointer Events 实现平滑拖拽排序，支持悬停拖拽把手、实时卡片让位动效、边缘自动滚动、`Esc` 取消及 `Alt + ↑/↓` 键盘微调；新增 `reorder_nodes` IPC 原子落盘 `nodes.json`（保留并发导入节点不丢数据）并实时同步托盘菜单，首位节点将作为下次启动默认节点。
- **「IP 养护雷达」25 端口白话改版与科普浮层**（`IpCareTab.tsx` / `ip_care_eval.rs`）：将易引起困惑的 `25 端口 开放 / 已封禁` 升级为直观的 `发信端口未关 / 发信端口已关`，悬停或点击即可弹出清晰解释（说明 SMTP 25 端口与反垃圾黑名单关系，并标注「不扣纯净分 · 预防性提示」），同步优化下方异常项建议文案。
- **「节点总览」三网回程质量与底部状态仪表条重构**（`OverviewTab.tsx` / `CarrierQualityCard.tsx` / `index.css`）：底部状态栏升级为单行分组仪表条（图标槽位 + 微标签/等宽数值层叠 + 发丝线分隔 + 右侧固定锚定可点击 IP 养护胶囊），根治默认窗宽下 `US IP · 100分` 孤立折行问题；三网回程质量新增统一列头、状态圆点、微胶囊采样条与柔化零丢包对比度，并校准浅色皮肤下 `text-lime-400` 可读性。

### 🚀 路线 B 纯落地机增强与 AI 运维文档体系
- **纯落地机整机月流量与物理网卡直测 SSH RTT 回退**（`xui.rs` / `local_probe.rs` / `quota.ts`）：当 3x-ui 入站用户流量为 0 时自动经 SSH 复用读取 `vnstat` 本月整机流量（或回退网卡累计流量）；关闭公网 HTTP/443 的落地机自动按需回退物理网卡直测 SSH 端口并缓存，杜绝绕代理假延迟。
- **统一 SSOT 实战避坑与调优手册**（`SKILL.md` / `references/server-routing-pitfalls.md` / `references/vps-guide.md`）：沉淀路线 B 服务端分流、Hysteria 2 Brutal / SS2022 跨 VPS 极速模板、1C1G 纯落地机极限调优与厂商 `999-sysctl.conf` 防覆写守卫。

## v0.5.3 — 2026-12-03

### ✨ 视觉审美精修与菜单栏交互修复
- **修复菜单栏微 HUD 点击收起后回弹复现**（`tray.rs`）：新增 `MouseButtonState::Down` 与 `Up` 联合防抖状态机（`should_suppress_on_down` + 单元测试），彻底解决在 macOS 上点击菜单栏图标展开浮窗后，再次点击因 `Focused(false)` 与松手间隔导致浮窗弹回的交互 Bug。
- **三家 AI 平台替换官方原版品牌 Logo 并极简展示**（`AiBrandIcon.tsx` / `IpCareTab.tsx`）：ChatGPT（OpenAI 官方黑白单色花瓣）、Claude（Anthropic 官方 12 瓣有机太阳星 `#D97757`）、Gemini（Google 官方四角星与蓝紫渐变）全部替换为原版矢量路径；AI 平台风控盾矩阵移除冗余 `US · HTTP 200` / `API 正常` 胶囊，仅保留简洁直观的 `纯净` / `出盾` / `受限` 状态标签（原始技术详情保留在悬停提示中）。
- **全面移除卡通机器人图标，升级极简 `AI` 字母徽章**（`AiBrandIcon.tsx` / `IpCareTab.tsx` / `WifiDoctorTab.tsx` / `WifiRouterGuideCard.tsx` / `AuditTab.tsx` / `AddNodeModal.tsx`）：将全站所有 `Bot` 机器人图标替换为克制精致的等宽 `AI` 字母微标（`AiMark`）。
- **重构 Wi-Fi 深度医生空态与头部排版**（`WifiDoctorTab.tsx`）：未体检时移除突兀的 `0` 分空心仪表环，改为轻盈的磨砂图标徽章与居中主操作区（直接提供「开始快速体检」「一键自动调优」「深度 RPM 测速」按钮），下方搭配三列能力卡与底部检测项横条，消除原先页面下半部分大块留白。

## v0.5.2 — 2026-12-03

### 🎨 浅色皮肤焕新与 IP 养护界面细节打磨
- **浅色皮肤升级为 Apple 简洁白 + 高级磨砂玻璃质感**（`index.css` / `SettingsTab` / `TrayContextMenu`）：全面移除旧版钛合金水平金属拉丝纹与暖灰底色，重构为纯净苹果冷白画布（`#f8f9fb → #eef1f5`）搭配 `backdrop-filter: blur + saturate` 通透玻璃卡片、侧边栏与微 HUD 浮窗。
- **AI 平台风控盾矩阵接入三家原生品牌 Logo**（`AiBrandIcon.tsx` / `IpCareTab.tsx`）：将 ChatGPT（OpenAI）、Claude（Anthropic）、Gemini（Google）的通用图标替换为各自精致矢量 SVG Logo（零外链、双皮肤自适应）。
- **优化 Claude API 正常态展示**（`IpCareTab.tsx`）：当 `api.anthropic.com` 根路径正常返回 `404` 且地区合规时，状态胶囊由易引起误解的 `HTTP 404` 改为直观的 `API 正常`（悬停提示保留原始 `API HTTP 404 · trace=XX · warp=...` 详情；发生 `403/451` 等异常时仍精确展示原始状态码）。

## v0.5.1 — 2026-12-03

### 🩺 IP 养护雷达实机排查修复（消除误报与信息空白）
- **消除 Claude「出盾」误报**（`ip_care.rs` / `ip_care_eval.rs`）：不再用裸 `curl` 探测 `https://claude.ai/` 网页首页（Cloudflare 会因 OpenSSL TLS 指纹对所有裸 `curl` 返回 403 质询导致误扣 12 分），改用 `https://api.anthropic.com/` 返回码与 `https://claude.ai/cdn-cgi/trace` 地区信号联合判定，并为 ChatGPT / Claude 补齐受限地区（`CN/HK/MO/RU/BY/KP/IR/SY/CU`）精确拦截识别。
- **接入免 Key HTTPS `api.ipquery.io` 补齐属性与风控字段**：解决 `api.ipapi.is` 匿名免费层裁撤 `country_code / is_proxy / is_vpn / is_tor / is_datacenter / abuser_score` 导致的界面一片「未知」与多源 Geo 退化问题；现以 `ipquery.io` 为主力属性/风险源，联合 `ipwho.is` 与 `ipinfo.io` 完成三源 HTTPS Geo 交叉一致验真，非数据中心纯净 IP 准确标示「原生 ISP」。
- **DNSBL 升级为 5 个全通活跃黑名单**：移除永久停服的 `SORBS` 与公共 DoH 必撞策略码的 `Spamhaus`（保留官方网页直查按钮与 `127.255.255.*` 防误报守卫），换用实测 DoH 畅通且贴合 VPS 场景的 **Barracuda / SpamCop / UCEPROTECT L1 / DroneBL / Blocklist.de** 实现真 `5/5` 实时核验。
- **修复卡片排版截断与 Google 直达态展示**（`IpCareTab.tsx`）：将「物理属性」卡片中的归属地 `国家 · 城市` 独立成行，彻底消除 `US · Los...` 截断；美区等 Google `HTTP 200` 无跳转直达时 `Jump` 胶囊改显「直达」；「风险库」卡片展示归一化综合 `风险分`。

## v0.5.0 — 2026-12-03

### ✨ 品牌升维 · 澄径 Clearpath 与无损迁移
- **全新「澄径 Clearpath」品牌与钛银翡翠图标套组**：推出矢量主图标（`docs/brand/clearpath-icon.svg`）及全套 macOS（`.icns` + 自适应菜单栏图标）/ Windows（`.ico` + 托盘图标）资产；GitHub 仓库升级至 `luvio-arlan/clearpath`。
- **本地目录升维与零丢失无损迁移**：本地数据目录升级至 `~/.config/clearpath` 与 `~/.local/share/clearpath/inbox`；首次启动自动将旧 `~/.config/native-isp-vps` 全部配置、历史、体检记录与 `0600` 凭据库无损复制迁移至新目录并保留旧目录备份；收件箱同时监听新旧双目录保持向后兼容，应用 `identifier`（`dev.luvio.native-isp-cockpit`）保持不变以防止 Windows 覆盖升级时产生双份安装。

### 🛡️ 独享 IP 科学养护雷达（零 Agent · 零刷量反噬）
- **「IP 养护」独立主视图与总览紧凑徽章**（`IpCareTab` / `ip_care.rs` / `ip_care_eval.rs`）：新增左侧「IP 养护」专属页面与节点总览状态徽章；原生实现 `ipapi.is` 双 ISP 验真、多源 Geo 交叉检查与 DoH DNSBL 查询。五个名单分别显示结果，SORBS 停服及 Spamhaus `127.255.255.*` 公共解析器策略限制均标为未核验。
- **防“送中”三核与 AI 风控盾探测**：通过 SSH `ControlMaster` 主力 / 本机代理兜底，只读探测 Google 防“送中”三核（Google 重定向 / YouTube Premium / YouTube Music 区域）、Claude / ChatGPT / Gemini 风控盾与出站 TCP 25 端口状态。
- **每日静默巡检、趋势告警与官方合规纠偏**：支持每日后台低频静默巡检、30 次纯净度历史趋势曲线、归属漂移与送中系统通知；系统设置新增可选 AbuseIPDB / IPQS Key（以受限文件权限原子写入 `~/.config/clearpath/intel_keys.json`）；内置官方纠偏/除名直达入口与一键复制申诉摘要，异常项自动注入脱敏 AI 诊断修复包。

### 🔧 源头防污染加固与旗舰文档体系
- **内核合规体检第 11 项**：`ssh_audit.rs` 新增 `Xray 路由防 BT 污染`（`bittorrent -> blocked`）自动核验，从源头阻断 P2P 流量连累独享 IP。
- **Agent Skill 升维与文档重构**：`SKILL.md` 升级为 `clearpath` 并新增 **Stage 7 独享 IP 科学养护、防“送中”与官方合规纠偏 SOP**；全面重写旗舰级 `README.md` 并同步更新 `AGENTS.md`、`app/RELEASE.md` 与 `references/vps-guide.md`。

## v0.4.2 — 2026-12-02

### 📡 三网回程探测粒度优化
- **平滑单包抖动误报**（`carrier_probe.rs`）：三网回程单次采样由 `ping -c 3 -i 0.35`（单包丢包即跳变 `33.3%`）升级为 `ping -c 5 -i 0.2`（总耗时保持 ~1s，单包分辨率细化至 `20%`，兼容非 root 最小发包间隔），有效降低偶发单包丢包带来的折线尖峰与红柱误报。

## v0.4.1 — 2026-12-02

### 🎨 托盘右键菜单紧致重构（苹果控制中心比例）
- **告别狭长与留白割裂**（`TrayContextMenu` / `PopoverHud` / `tray.rs`）：弹窗尺寸由 `276 × 488` 重构为 `360 × 416` 紧致黄金比例，外框改为 `h-fit` 紧贴内容并在 macOS（顶部）与 Windows（底部任务栏）自动贴边对齐，彻底消除不同节点数或隐藏选项导致的空洞留白。
- **三段式一体化视觉层级**：顶部节点状态卡完整展示 `城市 · ISP` 与 `IP:端口` + 实时延迟/速率不再截断；中部升级为 4 列微透图标徽章快捷 Dock（`驾驶舱` / `Wi-Fi` / `防泄露` / `节点审计`）；下部合并 2×2 凹槽触感快捷操作与 `状态栏 / 主题` 偏好切换为统一控制面板，并补齐钛空银皮肤下 `text-amber-400` 图标对比度覆写。

## v0.4.0 — 2026-12-01

### 🪟 Windows 全特性对齐与 Win32 原生引擎
- **无边框旗舰窗体与自下而上托盘动效**（`WindowControls` / `PopoverHud` / `TrayContextMenu`）：Windows 端启用无边框拖动标题栏 + 曜石黑 / 钛合金双皮肤精雕最小化/最大化/托盘收起控件，消除顶部空白红绿灯留白；托盘 HUD 与右键菜单贴合任务栏自下而上阻尼弹射展开，自动隐藏 macOS 专属状态栏文字选项，杜绝死控件。
- **Win32 原生遥测与 Wi-Fi 深度医生对齐**（`platform/` & `wifi/` 模块化拆分）：补齐 Windows `IP_UNICAST_IF` 绕过 TUN 直测物理网卡 TCP RTT、Clash Verge Rev Named Pipe 透视、`CREATE_NO_WINDOW` 零闪黑框子进程封装、原生 WLAN 射频/5GHz 拥堵/网关探测与一键自动调优。
- **开机自启、单实例与 PowerShell 零接触交接**：新增跨平台「开机自启」开关（`launchAtLogin` + `autostart` 插件）、单实例防重复拉起，以及 `scripts/cockpit-handoff.ps1`（当前用户 ACL + 原子重命名投递收件箱）；NSIS 安装包配置中英语言、`currentUser` 免提权安装与 WebView2 引导。

### 🛡️ AI-Native Garden v3.0 工程门禁与跨平台 CI
- **统一跨平台质量门禁**（`scripts/check.mjs` + `scripts/check.sh`）：接入前端自动化单测（`node --test`，覆盖 `quota` / `format` / `platform` / `diagnostic`）、独立 `tsc --noEmit` 门禁与可选本地 `cargo-xwin` Windows 交叉检查。
- **静态护栏扩容与双平台 CI 矩阵**（`scripts/lint-arch.mjs` / `ci.yml` / `release-app.yml`）：新增 `[NO_RAW_COMMAND_NEW]`、`[NO_HARDCODED_OS_PATH]`、`[WINDOWS_CI_PARITY]` 与前端产物 `[BUDGET_CHECK]`；CI 与发版门禁全面在 `macos-latest` + `windows-latest` 双平台并行验证。

## v0.3.4 — 2026-12-01

### ✨ 液态玻璃右键菜单与快捷控制台
- **零额外 WebView 内存开销的自定义右键菜单**（`TrayContextMenu` + `tray.rs` 双模复用 `popover`）：移除简陋的原生白底 `NSMenu`，右键状态栏图标即弹出与主 HUD 同源的液态玻璃吸附弹窗，完整适配曜石黑 / 原色钛合金双皮肤。
- **高频实用功能一键直达**：内置实时节点状态头（健康分 / RTT / 下行速）、多节点一键快切、4 格核心页直达（`驾驶舱` / `Wi-Fi` / `防泄露` / `节点审计`，新增 `open_main_tab` IPC）、立即刷新遥测、一键复制订阅链接与节点地址、收缩到状态栏、状态栏显示模式（`网速+延迟` / `仅延迟` / `极简`）与双皮肤实时切换，以及安全退出（`quit_app`，完整触发退出落盘与隧道回收）。

### 🛡️ 稳定性、数据安全与 Bug 根治
- **存储防丢数据与并发写加固**（`storage.rs` / `models.rs`）：为 `NodeConfig` 与 `AppSettings` 补全 `#[serde(default)]`；引入单文件互斥锁 + 唯一临时文件（`.{stem}.{pid}.{counter}.tmp`）与 `NODES_LOCK` 跨读写保护；`nodes.json` / `secrets.json` 损坏时自动备份为 `*.corrupt-<ts>.json` 并拒绝覆写，杜绝静默清空节点与凭据；凭据写入在释放内存锁后落盘。
- **补丁化设置同步（防连续点击互相覆盖）**：`update_settings` 升级为 `AppSettingsPatch` 原子合并，解决右键菜单或设置页连续切换状态栏/主题时的竞态回滚；并在「系统设置」补齐「启动时自动检查更新」开关。
- **节点切换、三网回程与 3x-ui 一致性**：统一 `activate_node_state` 入口，切节点 / 增删 / 交接导入自动同步三网回程与审计缓存并清除过期数据；三网探测结束后校验活动节点防串节点；`inbounds/list` 单次抖动保留最近已知客户端配额而非清零；交接更新凭据同步淘汰旧 3x-ui 会话与隧道；窗口重新显示时补推最新三网数据；`AddNodeModal` 提交或关闭自动清空敏感凭据表单。
- **SSH 隧道与子进程防泄漏**：`panel_tunnel` 改为单节点细粒度锁，不再持全局锁跨越 12s SSH 启动；切节点自动释放旧节点 `ssh -L`（保留 fail-closed 记忆）；`local_wifi` / `wifi_tune` / `/sbin/route` 全面补齐超时与 `.kill_on_drop(true)` 杜绝超时孤儿进程；`mihomo` 移除阻塞式 `id` 子进程改用 `libc::getuid()`；收件箱仅在建目录成功后置就绪标志并隔离不可读/异常文件。

### ⚡ 性能与代码清理
- **降低启动与后台开销**：`trigger_refresh` 合并 1.5s 内重复请求、前端启动不再双窗口并发触发多余全量慢轮询；切/增/删节点 IPC 即刻返回、后台异步拉新；`history.json` 刷盘间隔调至 5 分钟减少 SSD 写入；隐藏窗口时跳过 Mihomo `/connections` 大包拉取；流量断线重连改用 2s→30s 指数退避；1Hz 托盘循环消除每秒全量配置克隆；`PopoverHud` 启用轻量订阅模式并按需懒加载浏览器预览夹具（`lib/preview.ts` 独立拆包）；`NetworkTab` 提升 `formatMs` 恢复图表 `React.memo`。
- **代码与脚本清理**：移除未使用的 `chrono/serde` 特性、动态注入 `CARGO_PKG_VERSION` User-Agent、统一 `DEMO_NODE_ID` 与 `DEFAULT_CARRIERS` 单一数据源、收紧内部导出符号、修复 `scripts/mac-wifi-diag.sh` 默认网关与 Wi-Fi 服务名动态探测、加固 `scripts/lint-arch.mjs` 嵌套泛型事件正则；Rust 单测增至 34 项全绿。

## v0.3.3 — 2026-11-29

### ⚡ 检查更新即时同步
- **消除「已出版本号却很久才显示已是最新」延后问题**：`useUpdater` 在 GitHub Releases API 确认已是最新版本时与版本号同帧更新为 `up-to-date`，跳过多余的 `latest.json` 302 跳转往返；有新版本时立即呈现并后台异步拉取带 6s 超时的签名更新句柄；API 异常/限流时回退 `latest.json`，不再将网络失败误判为「已是最新」；静默启动检查缩短至 1.5s 并加请求序号防竞态。
- **请求防缓存**：`updater.rs` 补充 `Accept: application/vnd.github+json`、`Cache-Control: no-cache` 与 4s 连接超时。

### 🛡️ 内核合规体检：自动首检、持久化记录时间与再次检测
- **按节点持久化体检记录**：新增 `~/.config/native-isp-vps/audit_reports.json`（`0600` 原子落盘），重启 App 或切换节点秒级回显上次体检分数、明细与检测时间；删除节点同步清理。
- **未记录节点自动首检一次**：启动、切节点或自动纳管新节点后，若该节点尚无已保存的成功记录，后台复用 SSH ControlMaster 自动跑一次并推送 `cockpit://audit-status` 实时进度（每会话每节点最多自动尝试一次，共享互斥锁防并发 SSH）。
- **时间展示与「再次检测」交互**：头部展示本地相对检测时间（如 `上次检测 今天 21:05 · 刚刚`，悬停显示精确到秒时间）与通过数徽章，已有记录后主按钮自动切换为「再次检测」。

### 🧭 左侧导航信息架构重排与名称精炼
- **按「监控与订阅 → 诊断与防护（本机到云端）→ 系统」逻辑分组**：精炼为 `节点总览`、`链路测速`、`用户订阅`、`Wi-Fi 诊断`、`防泄露盾`、`内核体检`（侧边栏直显合规分徽章）、`系统设置`（有新版本时亮绿点提示）；同步精简 `VPS 节点` 与 `收起至状态栏` 文案。

## v0.3.2 — 2026-11-29

### 🎨 UI 极简美化与双皮肤修复
- **修复浅色钛合金皮肤下 Bufferbloat 卡片发灰块**：为 `app/src/index.css` 补齐 `[data-theme="titanium"] .bg-black/20` 覆写，并将 `TITANIUM_SURFACE_PARITY` 写入 `scripts/lint-arch.mjs` 永久静态拦截未覆写的深色透明度背景。
- **Wi-Fi 深度医生极简对称重排**：采用 4 格 KPI + 两组等高对称 6:6 网格；精简卡片文案、剔除冗余小字段落；缩短 5GHz 频段标签（`36–48 低频` / `52–64 DFS` / `149–161 高频`）并对所有徽章与数值强制 `shrink-0 whitespace-nowrap` 彻底杜绝竖向折行；路由器调优卡收口为 3 枚目标参数 Chip + 精简路径 + 双按钮。
- **固化代码库 UI 规范**：将「拒绝小字堆砌、徽章禁折行、布局对称克制、双皮肤表面 Token 一致性」写入 `AGENTS.md`。

### 🌐 Wi-Fi 探测准确性修复
- **macOS 本地网络权限与网关/海外 TCP 回退**：新增 `app/src-tauri/Info.plist`（`NSLocalNetworkUsageDescription`），网关 Ping 被拦截时自动回退 TCP `:80/:443/:53` 握手测速；外网正常但局域网受限时提示系统「本地网络」权限而非误报 P0 网关丢包 100%；在纯 TCP VLESS+Reality TUN 模式下，海外基准 `1.1.1.1` 自动改用 TCP/443 握手测速，不再因 TUN 丢 ICMP 显示 `--`。

## v0.3.1 — 2026-11-29

### ✨ Wi-Fi 深度医生：实时进度条、自动调优与旗舰布局升级
- **真实分阶段流式进度条**（`cockpit://wifi-diag-progress`）：严格串行体检与自动调优期间实时推送每一步百分比、步骤节点状态与中间实测发现（射频/信道 → 网关/品牌/TUN → 网关 Ping → 国内外基准 → 吞吐 RPM），彻底告别盲等。
- **真正可用的「一键自动调优本机」（AI 风控零改动）**（`wifi_tune.rs`）：单次点击即可串行执行 ① Wi-Fi 服务优先级置顶（支持 macOS 原生触控 ID / 管理员授权自动落地）、② 2.4GHz 误连 / DFS 回落自动拉回 5GHz、③ 刷新过期本机 DNS 缓存（零改动系统 DNS 与 Fake-IP）、④ 代理 TUN 隧道完整性验真，并自动静默复测生成 **调优前后实时对比报告**。
- **路由器品牌自动识别与调优助手**（`WifiRouterGuideCard`）：只读局域网探针自动识别腾达 / 小米 / TP-Link / 华硕梅林 / OpenWrt / 华为等常见路由器，展示针对当前射频量身计算的精确 5GHz 信道/频宽/OFDMA 路径，支持一键在浏览器打开路由器管理后台或复制精确参数交由 AI 安全代调。
- **旗舰级双皮肤布局美化**：顶部 4 格核心 KPI 速览条（频段信道 / SNR / 协商速率 / 网关延迟）、全链路延迟比例阶梯对照条（本机→网关→国内→海外→VPS）、P0/P1/P2 元凶卡内嵌直达一键修复按钮。

## v0.3.0 — 2026-11-29

### 📡 本机 Wi-Fi 深度医生（AI 风控零改动）
- **原生「Wi-Fi 深度医生」驾驶舱视图**（`WifiDoctorTab` · 双皮肤适配原色钛合金 / 曜石黑）：补齐「分不清卡顿是本机 Wi-Fi 还是跨洋 VPS」的最后一公里归因能力。
- **严格串行 4 阶段体检引擎**（`local_wifi.rs` + `wifi_parse.rs`）：互斥锁防并发互扰，依次采集 ① Wi-Fi 射频参数（PHY / 频段 / 信道 / 频宽 / DFS / RSSI / Noise / SNR / 协商速率 / MCS）与周边 5GHz 三频段块（`36–48` / `52–64 DFS` / `149–161`）拥堵及贴脸强干扰源；② 默认网关、网络服务优先级顺序与代理 TUN 在线校验；③ 路由器网关 + `223.5.5.5` + `1.1.1.1` 串行延迟阶梯（与当前 VPS 跨洋物理网卡直测 RTT 同框对照）；④ 按需追加 Apple 原生 `networkQuality -c`（吞吐、空载/满载延迟与 Bufferbloat RPM，Windows 同步支持 `netsh wlan` + `ping` + `curl.exe`）。
- **P0 / P1 / P2 降速元凶与全链路归因**：自动识别 2.4GHz 误连 / DFS 回落、低 SNR、网关高抖动、5GHz 同频拥堵、近距离 80MHz 限频、Wi-Fi 网卡优先级未置顶与 Bufferbloat，给出 5GHz 信道/频宽推荐（`52 DFS · 160MHz` vs `80MHz`）并区分「本机 Wi-Fi 瓶颈」与「跨洋 VPS 波动」。
- **AI 风控零改动一键修复**：白名单内置「安全重连 5GHz（解决 DFS 60–90s 雷达检测掉回 2.4GHz）」与「置顶 Wi-Fi 网络服务优先级」，全程不关代理 TUN、不改规则/节点、不改系统 DNS，执行后自动校验 `utun*` 隧道保持在线。

### 🤖 Agent Skill Stage 6 与全链路 AI 诊断包
- **SKILL.md 升级新增 Stage 6（本机 Wi-Fi 与路由器深度调优）**：支持建完 VPS 后顺手优化，也支持独立直达本机 Wi-Fi 调优；新增 [references/wifi-doctor-commands.md](./references/wifi-doctor-commands.md)、[references/router-tuning-guide.md](./references/router-tuning-guide.md) 与 [scripts/mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh)，覆盖主流品牌路由器调优路径与 4 条后台安全红线。
- **全链路脱敏 AI 调优/修复诊断包**：看板「Wi-Fi 深度医生」支持一键复制带 AI 风控红线的 Stage 6 调优诊断包；「内核深度体检」的 AI 修复诊断包也自动整合本机 Wi-Fi 与第一跳摘要。
- **工程护栏**：`local_wifi.rs` 纳入 `lint-arch` 异步热路径零阻塞 `std::fs` 守卫；新增 5 组 Wi-Fi 解析与归因单元测试（Rust 单测 20 → 25）。

## v0.2.0 — 2026-11-28

### 🌐 网络（根因级修复）
- **修复 REALITY 新连接间歇 +2s 握手卡顿**：实测部分机房屏蔽 `1.0.0.1`，而旧版 Stage 1 写入的 `resolv.conf`（`1.1.1.1 / 8.8.8.8 / 1.0.0.1` + `rotate` + `timeout:2`）会让约 1/3 的解析先撞上死节点白等 2 秒；Xray REALITY 对**每条新连接**都会解析一次伪装目标，于是 1/3 的代理握手凭空慢 2 秒。SKILL.md 改为「先逐个探测上游、只写入可达者、去掉 rotate、`timeout:1 attempts:2`」，Xray 内置 DNS 同步只用已验证上游。
- **内核深度体检新增「DNS 上游可达性」**：逐个探测 VPS `resolv.conf` 上游（python3 / dig，零常驻进程），不可达即判为严重项并进入「AI 修复诊断包」，自愈闭环可自动发现此类问题。
- **真实 RTT 测量（macOS）**：探测 socket 通过 `IP_BOUND_IF` 绑定物理网卡，绕过 Clash/Mihomo TUN 的本地 SYN-ACK 应答，优先握手面板/订阅 HTTP 端口；不再每 2 秒向面板发 `HEAD`，也不再触碰 Reality 端口（每次 accept 都会让 Xray 回源伪装站）。

### 🔒 安全
- **面板 API 全程 SSH 加密**：旧版每 2 秒把 3x-ui 管理员 Bearer Token（以及登录兜底时的密码）经 `http://` 明文发过公网。现在只要节点配置了 SSH 体检私钥，看板自动建立专用 `ssh -L` 隧道访问 `127.0.0.1` 面板；隧道曾经可用而临时中断时**宁可暂停也绝不降级明文**（fail-closed），总览页实时显示「面板 API：SSH 加密隧道 / HTTPS / 明文 ⚠」。隧道子进程以 stdin 管道绑定 App 生命周期，崩溃也不会遗留孤儿 ssh。
- **修复 SSH 参数注入**：交接 JSON 中的 `sshUser` 若为 `-oProxyCommand=...` 可被 ssh 解析为选项。新增统一 `ssh.rs` 构建器（`--` 终止选项解析 + 主机/用户名二次校验），`lint-arch` 禁止在别处直接 `Command::new("ssh")`。
- **全字段输入校验**（`validate.rs`）：host / SSH 用户名 / URL 仅允许 `http(s)://` / 标签去控制字符并限长。
- **启用严格 CSP**（`script-src 'self'`）并按最小权限裁剪 WebView capability（移除未使用的窗口 show/hide/close/focus/minimize、通知、退出、文件定位权限）；移除未使用的前端通知插件依赖。
- **收件箱加固**：交接文件 64KB 上限；格式错误/校验失败的文件隔离为 `*.json.invalid` 并系统通知，不再每秒重复解析、也不再让含密钥的坏文件无人知晓；`cockpit-handoff.sh` 改为校验 JSON 后原子 `mv` 落盘。
- 依赖审计：npm 0 漏洞；Rust 在 macOS / Windows 发布目标上 0 个适用漏洞（剩余公告均为 Tauri 的 Linux GTK/D-Bus 传递依赖「停止维护」提示）。
- CI / Release 工作流最小权限（默认 `contents: read`，仅发布任务可写）、发布构建使用 `--frozen-lockfile`。

### ✨ 交互与稳定性
- 24h 趋势按**真实时间窗**截取（旧版按条数截取，应用停机后会显示 35h+ 数据），并下采样为 5 分钟粒度（1440 → 288 点，IPC 负载降 80%，悬停更稳）。
- RTT 图表不再把超时画成 0ms（旧版看起来像「延迟极佳」），丢包率按样本加权。
- 总览 / 状态栏 HUD / 用户页配额口径统一（`lib/quota.ts`）；重置日 29–31 号按真实月份长度计算周期与月耗预测（旧版一律压成 28 号并按固定 30 天推算）。
- 切换节点时丢弃上一个节点的迟到快照，不再在新节点标题下闪现旧数据；面板短暂失联时保留最近已知配额而非闪成 0 B。
- 重复执行 AI 交接只更新凭据，不再冲掉手动设置的配额 / 重置日 / 私钥路径，`createdAt` 保留。
- 主题在首帧前应用（消除启动时暗色 → 浅色闪烁）；剪贴板失败有明确提示；图标按钮补齐无障碍标签、节点列表支持键盘操作。
- 退出时可靠落盘（含未满一分钟的数据）并回收 SSH 隧道。

### 🤖 AI-Native 工程
- `lint-arch` 新增 `SSH_BUILDER_ONLY`、`IPC_DEAD_COMMAND`（双向 IPC 契约）、`EVENT_CONTRACT_PARITY`、`CSP_REQUIRED`、`NO_RESOLV_ROTATE`、`CHANGELOG_PARITY` 门禁；Rust 单测 7 → 20。
- AGENTS.md 补充模块地图与「新增 IPC 命令 / 发版」检查清单。

## v0.1.3 — 2026-11-27
- 共享配额默认值调整，AI-Native 门禁与版本一致性检查。
