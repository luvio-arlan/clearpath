# 签名与发版

应用通过 `tauri-plugin-updater` 从 GitHub Releases 验签更新，由 [release-app.yml](../.github/workflows/release-app.yml) 全自动构建发布。版本号只有一个来源：`app/package.json`，其余文件由脚本同步（[ADR-0006](./DECISIONS.md#adr-0006--版本号以-apppackagejson-为唯一来源)）。

## 一次性配置

1. 生成 Ed25519 密钥（私钥**严禁**入库；文件名沿用旧名，已有密钥无需改名）：
   ```bash
   pnpm --dir app tauri signer generate -w ~/.tauri/native-isp-cockpit.key
   ```
2. 公钥填入 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 的 `plugins.updater.pubkey`。
3. 仓库 `Settings → Secrets and variables → Actions` 新增 `TAURI_SIGNING_PRIVATE_KEY`（私钥全文）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码留空）。
4. 可选：Apple 公证。配齐 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID` 后 macOS 包自动签名、公证并用 `spctl` 复核；缺任意一项则照常发布未公证包，Release 页面如实标注「未经 Apple 公证」（[ADR-0005](./DECISIONS.md#adr-0005--macos-签名与公证按凭据条件执行)）。Windows 目前不做代码签名，页面同样标注。

## 发版

在 `main` 上，工作区干净时一条命令完成：

```bash
pnpm release 7.0.0      # 或 patch / minor / major
```

脚本依次执行：
1. 校验工作区干净（`git status --porcelain` 为空），否则退出。
2. 同步 `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 和 `Cargo.lock` 里工作区成员的版本号。
3. `CHANGELOG.md` 已有 `## vX.Y.Z` 段就沿用；没有就按上个 tag 以来的 Conventional Commits 生成，分「新增 / 修复 / 性能 / 工程」四组。想写面向用户的说明，先手写该段再运行。
4. 跑完整门禁 `node scripts/check.mjs`（与 CI 相同）。赶时间可加 `--fast` 只跑快速门禁，流水线发布前仍会等 `main` 的完整 CI。
5. 提交 `chore(release): vX.Y.Z` 并推送 `main`，再 `gh workflow run release-app.yml --ref main` 触发发布。不在本地打 tag：tag 由流水线在转正时创建，失败的构建不会留下 tag（[ADR-0002](./DECISIONS.md#adr-0002--tag-由发布流水线在验证后创建)）。

其他参数：`--dry-run` 只改版本号与 CHANGELOG；`--no-publish` 只推送不触发；`--trailer "K: V"` 追加提交尾注。进度用 `gh run watch` 查看。

从 `main` 触发而不是推 tag，是因为 GitHub 的 Actions 缓存按 ref 隔离，tag 触发的构建读不到上次的 Rust 缓存；从 `main` 触发时第二次起复用依赖编译产物。推送 `vX.Y.Z` 标签仍可触发，只是每次从零编译。

## 流水线

| 阶段 | 作用 | 失败时 |
| --- | --- | --- |
| `preflight` | 核对版本号与 CHANGELOG 段，查询 `main` 上同一提交的 CI | 不发布 |
| `ci-wait` / `quality-gate` | 复用或等待 `main` 的 CI；没有则在 macOS + Windows 自跑 `node scripts/check.mjs` | 不发布 |
| `build-bundles` | Apple Silicon / Intel / Windows NSIS 各一台机器并行构建；可选公证；按 `app/budget.json` 的 `installers` 检查安装包体积 | 不发布 |
| `draft-release` | 验证三个更新包签名，生成 `latest.json` 与 `SHA256SUMS.txt`，上传到**草稿** Release | 草稿留在原处，用户不可见 |
| `smoke` | 三个平台各自下载安装包，先对照 `SHA256SUMS.txt` 校验，再安装并以 `--smoke` 启动，检查首屏时间、常驻内存与空闲 CPU（`budget.json` 的 `runtime`） | 草稿不转正 |
| `publish-release` | 草稿一次性转为 Latest（此刻创建 tag），在线复核 `latest.json` 与下载（CDN 刷新慢时退避重试约 5 分钟） | 见下文回滚 |

`draft-release` 与 `publish-release` 对 GitHub 的写操作都是幂等的，遇到临时拒绝（如 `HTTP 403: Resource not accessible by integration`）会退避重试约 3 分钟；仍失败就过几分钟 `gh run rerun <run-id> --failed`，草稿会被复用，不必重新构建。若转正已成功、只有在线复核失败（Release 已是 Latest），版本其实已经上线：本地 `verify-live` 通过后再 `gh run rerun <run-id> --failed` 让记录转绿。

手动运行可选 `dry_run`：构建、校验和冒烟全部执行，只是不上传、不转正。发布后可用 `node scripts/release-manifest.mjs verify-live --version X.Y.Z --repo luvio-arlan/clearpath` 重跑线上检查。

本地复现冒烟：

```bash
node scripts/smoke.mjs /Applications/Clearpath.app
```

## 回滚

客户端只升级到更高版本，不会自动降级。回滚的目标是**让还没升级的用户不再收到坏版本**，再用更高版本号修复已升级的用户。

1. **草稿或冒烟失败**：什么都不用做，用户看不到草稿。修复后重新运行流水线会复用并覆盖同一草稿；放弃该版本则 `gh release delete vX.Y.Z --yes`（草稿没有 tag）。
2. **已转正后发现问题**：
   ```bash
   gh release edit vX.Y.Z --prerelease          # 坏版本退出 Latest；更新检查跳过 prerelease
   gh release edit vPREV --latest               # 上一个好版本重新成为 Latest，CDN 的 latest.json 随之指回它
   node scripts/release-manifest.mjs verify-live --version PREV --repo luvio-arlan/clearpath
   ```
   不删除、不移动已发布的 tag。
3. **修复已升级用户**：在 `main` 上 `git revert` 问题提交，用下一个补丁号重新发版（例如 X.Y.Z+1）。不复用坏版本号。
4. **用户手动降级**：在 Releases 页面下载上一版安装包覆盖安装即可。配置与数据存放在 `~/.config/clearpath/`（Windows 为用户目录下同名位置），卸载或覆盖安装都不会删除；存储格式带 `SCHEMA_VERSION`，旧版本读到更高版本写的数据时进入只读模式、不改写任何文件，详见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 依赖升级

在 Apple Silicon 上运行 `bash scripts/check-advisories.sh`。CI 与发布备用门禁都会执行，前端公告和 RustSec 警告均阻断发布。第一次构建需要获取两个固定提交。更新时检查 [Cargo.toml](../app/src-tauri/Cargo.toml) 和锁文件。

- 四个 Tauri 插件来自 [同一提交](https://github.com/tauri-apps/plugins-workspace/commit/307b83c0147bae367573c32554fb964c500e008d)，使用 zbus 6。仅验证受支持的 macOS、Windows。上游正式版切换后一起恢复到 crates.io，避免单实例与深链插件来源不一致。
- age 的构建依赖 [i18n-config](https://github.com/kellpossible/cargo-i18n/commit/2ce7b1dfe9a8cc224288bf50cbc2a67a6de863c4) 已改用 toml。正式版包含此改动后移除补丁。
- tauri-utils 只用到 `skip_serializing_none`。[本地适配](../app/serde-with-macros/lib.rs) 直接转发上游宏，避免 [Cargo 的可选依赖解析问题](https://github.com/rust-lang/cargo/issues/10801) 引入 chrono。若上游改用宏包或 Cargo 修复，删除适配包及对应工作区、补丁声明后重跑门禁。

## 兼容性

- 更新检查优先走 GitHub Releases API，限流时回退 CDN `latest.json`，跳过 draft / prerelease，并校验本平台签名包已就绪；安装前落盘历史并关闭隧道子进程。
- 仓库由 `native-isp-vps` 更名为 `clearpath`，GitHub 301 重定向保证老客户端平滑升级；`identifier` 保持 `dev.luvio.native-isp-cockpit`，Windows 安装器复用旧目录，首次启动复制旧配置（保留原件）。
