# 签名与发版

应用通过 `tauri-plugin-updater` 从 GitHub Releases 验签更新，由 [release-app.yml](../.github/workflows/release-app.yml) 全自动构建发布。版本号只有一个来源：`app/package.json`，其余文件由脚本同步（[ADR-0006](./ARCHITECTURE.md#adr-0006)）。

## 长期维护

[v12.3.0](https://github.com/luvio-arlan/clearpath/releases/tag/v12.3.0) 是 Apple 芯片 Mac 的长期维护基线。12.3.x 优先修复安全、兼容性、连接连续性和资源回退问题。补丁使用新版本号，保留已发布的标签、安装包与校验文件。维护范围不代表固定支持年限。

更新时分别核对关窗后的常驻服务、前台全部进程和高负载峰值。记录测试时长与配置。分进程后，前台多一个宿主，解析时临时分配变小仍可能伴随总内存上升。持续运行、睡眠唤醒和真实网络切换需要各自的验证记录。

## 一次性配置

1. 生成 Ed25519 密钥（私钥**严禁**入库；文件名沿用旧名，已有密钥无需改名）：
   ```bash
   pnpm --dir app tauri signer generate -w ~/.tauri/native-isp-cockpit.key
   ```
2. 公钥填入 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 的 `plugins.updater.pubkey`。
3. 仓库 `Settings → Secrets and variables → Actions` 新增 `TAURI_SIGNING_PRIVATE_KEY`（私钥全文）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码留空）。
4. 可选：Apple 公证。配齐 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID` 后 macOS 包自动签名、公证并用 `spctl` 复核；缺任意一项则照常发布未公证包，Release 页面如实标注「未经 Apple 公证」（[ADR-0005](./ARCHITECTURE.md#adr-0005)）。

## 发版

在 `main` 上，工作区干净时一条命令完成：

```bash
pnpm release patch      # 也可指定 minor、major 或明确的新版本号
```

脚本依次执行：
1. 校验工作区干净（`git status --porcelain` 为空），否则退出。
2. 同步 `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 和 `Cargo.lock` 里工作区成员的版本号。
3. `CHANGELOG.md` 已有 `## vX.Y.Z` 段就沿用；没有就按上个 tag 以来的 Conventional Commits 生成，分「新增 / 修复 / 性能 / 工程」四组。如需自定义说明，先写好对应新版本段并提交，再运行发版命令。
4. 跑完整门禁 `node scripts/check.mjs`（与 CI 相同）。`--fast` 只执行本地快检，发布仍需完整 CI 通过。
5. 提交 `chore(release): vX.Y.Z` 并推送 `main`，再 `gh workflow run release-app.yml --ref main` 触发发布。不在本地打 tag：tag 由流水线在转正时创建，失败的构建不会留下 tag（[ADR-0002](./ARCHITECTURE.md#adr-0002)）。

其他参数：`--dry-run` 会写入本地版本号与 CHANGELOG，不提交、不推送；`--no-publish` 只推送不触发；`--trailer "K: V"` 追加提交尾注。进度用 `gh run watch` 查看。

从 `main` 触发而不是推 tag，是因为 GitHub 的 Actions 缓存按 ref 隔离，tag 触发的构建读不到上次的 Rust 缓存；从 `main` 触发时第二次起复用依赖编译产物。推送 `vX.Y.Z` 标签仍可触发，只是每次从零编译。

## 流水线

| 阶段 | 作用 | 失败时 |
| --- | --- | --- |
| `preflight` | 核对版本号与 CHANGELOG 段，查询 `main` 上同一提交的 CI | 不发布 |
| `ci-wait` / `quality-gate` | 复用或等待 `main` 的 CI；没有则在 Apple Silicon Mac 自跑 `node scripts/check.mjs` | 不发布 |
| `build-bundles` | 构建 `aarch64-apple-darwin`，按凭据决定是否公证。记录 DMG 大小和 SHA-256，在构建机只读挂载、验签并启动三次 | 不创建新草稿，不发布 |
| `draft-release` | 验证唯一更新包签名（`darwin-aarch64` 与 `darwin-aarch64-app` 指向同一文件），生成 `latest.json` 与 `SHA256SUMS.txt`，核对下载到的 DMG 摘要与冒烟通过的文件一致后上传到**草稿** Release | 草稿留在原处，用户不可见 |
| `publish-release` | 草稿一次性转为 Latest（此刻创建 tag），在线复核 `latest.json` 与下载（CDN 刷新慢时退避重试约 5 分钟） | 见下文回滚 |

`draft-release` 与 `publish-release` 对 GitHub 的写操作都是幂等的，遇到临时拒绝（如 `HTTP 403: Resource not accessible by integration`）会退避重试约 3 分钟；仍失败就过几分钟 `gh run rerun <run-id> --failed`，草稿会被复用，不必重新构建。若转正已成功、只有在线复核失败（Release 已是 Latest），版本其实已经上线：本地 `verify-live` 通过后再 `gh run rerun <run-id> --failed` 让记录转绿。

GitHub 的 Mac 机器紧张时，任务排队约 15 分钟会被直接判失败。[retry-runner.yml](../.github/workflows/retry-runner.yml) 对未分配机器或任务超时的运行做有限重试，间隔 2 到 15 分钟，含首次运行最多 8 次；代码、测试、签名失败和手动取消都不会重试。`ci-wait` 会一直等到 CI 重跑出结果。判定规则见 [ci-retry.mjs](../scripts/ci-retry.mjs)。用完次数仍未成功时，先 `gh run rerun <CI run-id> --failed`，通过后再重跑发布。

手动运行可选 `dry_run`：构建、校验和冒烟全部执行，只是不上传、不转正。发布后可用 `node scripts/release-manifest.mjs verify-live --version X.Y.Z --repo luvio-arlan/clearpath` 重跑线上检查。

### 如何判断性能回退

- [桌面构建检查](../scripts/check-startup.mjs)验证两个窗口的启动依赖。体积变化保留在 CI 日志中，评审时区分首屏依赖、延迟加载的功能、随包内核和地理数据。若首屏体积突增，先查构建清单新增的静态导入。
- [安装包测试](../scripts/smoke.mjs)记录首轮耗时，并对同版本的三次有效读数分别取中位数。主窗口首帧不超过 5 秒，应用两个宿主合计的常驻内存不超过 200,000,000 字节，空闲 CPU 不超过 3%。[原生采样](../app/src-tauri/src/smoke.rs)在首帧后静置 5 秒，再间隔 10 秒采样两次。用两次累计 CPU 时间的差值计算平均占用，常驻内存取第二次读数。该口径不含独立 WebView 和代理内核进程。
- 缺少读数、进程异常退出、版本混用或指标超限都会使整轮失败。流水线允许重新测完整一轮。每次启动单独写入结果，避免旧文件干扰。还需核对实际下载的 DMG、更新签名和摘要。
- 修改配置合成或内核时，用脱敏样本检查系统代理和 TUN、两种 DNS 模式、IPv6 开关及合成模式。使用锁定的内核在隔离目录执行配置校验。连接测试只用本地测试服务，验证重载期间已有请求能完成、无效配置被拒绝、空闲后首个请求成功。真实的 DNS 接管、网络切换和回滚需在独立测试机复核。
- 连续高压测试同时保留两条长流，交替执行两款内核的短请求和大响应，记录各跳新建连接数、超时与校验结果。按两跳全短连、仅入口复用和两跳复用分开统计。遇到建连停滞时用独立回环直连对照，不能用放宽时限、重试或休息后的通过覆盖失败。
- 若直连也卡在握手，同时探测 IPv4、IPv6 回环和 Unix 套接字，记录已建长流是否仍能传输。在有权限的测试机上用 `pfctl -s memory` 读取 PF 状态容量，用 `pfctl -s info` 对齐故障前后状态数及 `memory` 丢包计数的增量，用 `pfctl -s timeouts` 核对自适应回收阈值。状态表接近上限时停止加压，单独报告受限轮次。常规对照保持防火墙配置与已有连接不变。
- 评估前台重载时，固定窗口、可见性、采样频率、并发、传输量及内核，交替测量新旧版。覆盖服务、界面、WebKit 子进程与内核，分别记录累计 CPU 时间、物理内存占用和进程能量差。单列内核与其余进程，进程能耗估计不能代替整机功耗。

对指定的应用副本复现启动测试，可将下方路径替换成待测 DMG。

```bash
node scripts/smoke.mjs --runs 3 ./Clearpath.app
```

### 窗口与常驻服务回归

直接启动待测应用时使用 `--smoke --smoke-out <新文件>`，再按需添加以下参数。每次使用独立输出路径。

| 参数 | 验证内容 |
| --- | --- |
| `--smoke-tray` | 浮窗首帧、悬停卡、主面板与快捷菜单的尺寸、内容和按钮命中。测试期间点击其他窗口会收起交互面板 |
| `--smoke-cycle` | 连续两次关闭主窗、等待回收并检查重开首帧。与 `--smoke-tray` 同用可测浮窗重建 |
| `--smoke-split` | 单独运行。界面进程退出后原服务重新拉起界面，先打开浮窗再恢复主窗口。耗时包含等待回收的时间，不用于首帧门禁 |
| `--smoke-idle-secs N` | 将空闲采样延长至 10–90000 秒，常规安装包的超时与阈值保持不变 |

跨架构对比需计入渲染、网络、GPU 和守护进程。区分全部进程的物理内存占用与安装包测试中的宿主常驻内存。

## 回滚

客户端只升级到更高版本，不会自动降级。回滚的目标是**让还没升级的用户不再收到坏版本**，再用更高版本号修复已升级的用户。

1. **冒烟或草稿失败**：冒烟失败时不会创建新草稿，已有草稿对用户不可见。修复后重新运行流水线会复用并覆盖同一草稿；放弃该版本则 `gh release delete vX.Y.Z --yes`（草稿没有 tag）。
2. **已转正后发现问题**：
   ```bash
   gh release edit vX.Y.Z --prerelease          # 坏版本退出 Latest；更新检查跳过 prerelease
   gh release edit vPREV --latest               # 上一个好版本重新成为 Latest，CDN 的 latest.json 随之指回它
   node scripts/release-manifest.mjs verify-live --version PREV --repo luvio-arlan/clearpath
   ```
   不删除、不移动已发布的 tag。
3. **修复已升级用户**：在 `main` 上 `git revert` 问题提交，用下一个补丁号重新发版（例如 X.Y.Z+1）。不复用坏版本号。
4. **用户手动降级**：在 Releases 页面下载上一版安装包覆盖安装即可。配置与数据存放在 `~/.config/clearpath/`，卸载或覆盖安装都不会删除；存储格式带 `SCHEMA_VERSION`，旧版本读到更高版本写的数据时进入只读模式、不改写任何文件，详见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 依赖升级

在 Apple Silicon 上运行 `bash scripts/check-advisories.sh`。CI 与发布备用门禁都会执行，前端公告和 RustSec 警告均阻断发布。第一次构建需要获取两个固定提交。更新时检查 [Cargo.toml](../app/src-tauri/Cargo.toml) 和锁文件。

- 四个 Tauri 插件来自 [同一提交](https://github.com/tauri-apps/plugins-workspace/commit/307b83c0147bae367573c32554fb964c500e008d)，使用 zbus 6。仅验证 Apple Silicon Mac。上游正式版切换后一起恢复到 crates.io，避免单实例与深链插件来源不一致。
- age 的构建依赖 [i18n-config](https://github.com/kellpossible/cargo-i18n/commit/2ce7b1dfe9a8cc224288bf50cbc2a67a6de863c4) 已改用 toml。正式版包含此改动后移除补丁。
- tauri-utils 只用到 `skip_serializing_none`。[本地适配](../app/serde-with-macros/lib.rs) 直接转发上游宏，避免 [Cargo 的可选依赖解析问题](https://github.com/rust-lang/cargo/issues/10801) 引入 chrono。若上游改用宏包或 Cargo 修复，删除适配包及对应工作区、补丁声明后重跑门禁。

## 兼容性

- 优先查询 GitHub Releases API，跳过草稿和预发布。查询失败时回退到 CDN 的 `latest.json`。只向用户提示更高的正式版本。
- Apple Silicon 更新包、同名 `.sig` 和 `latest.json` 都应已上传且非空。清单回退路径要求目标平台有 HTTPS 下载地址和非空签名。文件不齐时显示发布页入口，安装时仍由更新插件验签。
- 安装前保存历史并关闭隧道子进程。检查版本、安装应用和同步网络服务是分开的操作。
- 仓库由 `native-isp-vps` 更名为 `clearpath`，GitHub 301 重定向保证老客户端平滑升级；`identifier` 保持 `dev.luvio.native-isp-cockpit`。

## macOS 应用签名与更新签名

未公证构建先通过 Tauri 生成 app，再由 `scripts/seal-macos.mjs` 只签应用外层。不要递归重签内核或 helper，这会改变内核锁定的文件摘要。由同一份 app 制作 DMG 和更新归档，最后让 Tauri 为归档签名并绑定版本号。Apple 公证仍需 Developer ID 凭据。

仅可执行文件带临时签名时，应用可能可以启动，整包资源验签仍会失败。发布会对构建目录、解压后的更新包和只读挂载的 DMG 分别执行 `codesign --verify --deep --strict`。同次构建的 helper 还要逐字节比对。不同构建机产生的 helper 可能字节不同，跨机构建核对版本、源代码指纹与内核摘要，下载包另验发布摘要和更新签名。
