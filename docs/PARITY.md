# macOS / Windows 功能对等

两端共用同一套 React 界面、设计令牌（`app/src/styles/palette.css`）与组件（`components/ui/`），平台差异只出现在 Rust 的 `platform/` 适配层与少数被棘轮冻结的模块里（`scripts/platform-cfg-ratchet.json`，只降不升）。前端只通过 `get_platform_info` 读取能力位（`framelessWindow`、`supportsTrayTitle`），不按操作系统分叉业务逻辑。

## 功能矩阵

| 能力 | macOS | Windows | 说明 |
| --- | --- | --- | --- |
| 主窗口 | 系统标题栏 + 液态玻璃（NSVisualEffect） | 无边框 + 自绘窗口按钮，DWM 圆角 + Acrylic 背景 | 同一组件，`framelessWindow` 决定是否渲染自绘按钮 |
| 托盘浮窗 | 菜单栏下方弹出，非激活 `NSPanel`，不抢焦点 | 任务栏上方弹出，普通无边框窗口 | `usePopoverMotion` 按平台选择展开方向 |
| 托盘读数 | 菜单栏文字显示本机延迟 | 托盘图标换色表示健康度（Windows 托盘不支持文字） | `supportsTrayTitle` |
| 系统代理 | `networksetup` 逐个网络服务设置并回读校验 | 注册表 + WinINet 通知，回读校验 | `platform/sys_proxy.rs` |
| TUN 与特权服务 | launchd 守护进程，AppleScript 管理员授权 | Windows 服务，UAC 授权 | 更新只比对 helper 指纹，不比版本号 |
| 本机控制通道 | Unix 域套接字 | 命名管道（忙时退避重试） | `platform/local_ipc.rs` |
| Wi-Fi 诊断 | 系统 Wi-Fi 命令输出解析 | WLAN API + `netsh` | 报告结构一致 |
| Wi-Fi 安全修复 | 刷新 DNS 缓存等可回退操作 | 同左 | `wifi/tune.rs` |
| 界面音效 | 原生播放内置 WAV | WebView 内 Web Audio 播放 | 同一组音效与静音规则 |
| 睡眠与唤醒感知 | 监听系统睡眠 / 唤醒，睡眠期间暂停轮询 | 未接入 | 已知差距，见下文 |
| 开机自启、全局快捷键、深链 | 支持 | 支持（深链写入当前用户注册表） | Tauri 插件 |
| 自动更新 | 签名清单 + 校验和 | 同左 | `scripts/release-manifest.mjs` |
| 冒烟模式 `--smoke` | 支持 | 支持 | 发布前在两端安装包上运行，见 `docs/RELEASE.md` |
| 代码签名 | ad-hoc 签名；配置 Apple 证书后签名并公证（[ADR-0005](./DECISIONS.md#adr-0005--macos-签名与公证按凭据条件执行)） | 未签名，首次运行有 SmartScreen 提示 | 发布说明如实标注 |

## 已知差距

| 差距 | 影响 | 处理 |
| --- | --- | --- |
| Windows 未接入睡眠 / 唤醒通知 | 合盖唤醒后首轮探测可能记一次超时 | 接入 `RegisterSuspendResumeNotification` 需要真机回归，列在 [ARCHITECTURE.md](./ARCHITECTURE.md#待办迁移) |
| Windows 安装包未签名 | SmartScreen 提示「未知发布者」 | 需要代码签名证书，属于发布凭据，仓库内无法解决 |
| macOS 未公证 | 首次打开需右键「打开」 | 同上，CI 已预留条件步骤 |

## 截图对比

下列截图由浏览器预览（`pnpm dev:web`，离线样本）在无头 Chrome 中渲染，通过 `?platform=macos|windows` 切换能力位，**不是真机截图**：它们验证的是同一界面在两种能力位下的布局差异（窗口按钮、浮窗方向），不覆盖原生材质与字体渲染。

| | macOS 能力位 | Windows 能力位 |
| --- | --- | --- |
| 主窗口 1140×780 | ![macOS 主窗口](./images/parity/main-macos.png) | ![Windows 主窗口](./images/parity/main-windows.png) |
| 托盘浮窗 | ![macOS 浮窗](./images/parity/popover-macos.png) | ![Windows 浮窗](./images/parity/popover-windows.png) |

真机核对清单（每次发版在两端各走一遍）：启动 → 导入订阅 → 开启代理 → 切换线路 → 托盘浮窗展开与收起 → 切换主题 → 退出后系统代理已还原。
