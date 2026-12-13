# 签名与发版

应用通过 `tauri-plugin-updater` 从 GitHub Releases 验签更新，由 [release-app.yml](../.github/workflows/release-app.yml) 全自动构建发布。推荐用 `scripts/release.mjs` 从 `main` 触发；推送 `vX.Y.Z` 标签仍然可用，但每次都要从零编译。

流水线：`preflight` 核对版本并查询 `main` 上同一提交的 CI——已通过直接复用，进行中则 `ci-wait` 等它，没有才由 `quality-gate` 在 macOS + Windows 自跑；Apple Silicon、Intel、Windows 三个包各占一台机器与门禁并行构建；三个包全部就绪且门禁通过后才发布，标签由发布步骤创建。

提速要点：GitHub 的 Actions 缓存按 ref 隔离，tag 触发的构建读不到上一次 tag 的 Rust 缓存。从 `main` 触发时缓存写入默认分支作用域，第二次起复用依赖编译产物。

## 一次性配置

1. 生成 Ed25519 密钥（私钥**严禁**入库；文件名沿用旧名，已有密钥无需改名）：
   ```bash
   pnpm --dir app tauri signer generate -w ~/.tauri/native-isp-cockpit.key
   ```
2. 公钥填入 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 的 `plugins.updater.pubkey`。
3. 仓库 `Settings → Secrets and variables → Actions` 新增 `TAURI_SIGNING_PRIVATE_KEY`（私钥全文）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码留空）。

## 发版

一条命令完成：

```bash
node scripts/release.mjs patch      # 或 minor / major / 4.3.0
```

脚本依次执行：
1. 同步 `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 和 `Cargo.lock` 里工作区成员的版本号。
2. `CHANGELOG.md` 已有 `## vX.Y.Z` 段就沿用，没有就按上个 tag 以来的提交生成骨架。想写正式说明，先手写该段再运行。
3. 跑 `check.mjs --fast`（几十秒）。完整门禁由 `main` 上的 CI 执行，发布流水线等它变绿才发布，失败则不发布。需要本地完整门禁时加 `--full`。
4. 提交 `chore(release): vX.Y.Z` 并推送 `main`，再 `gh workflow run release-app.yml --ref main` 触发发布。

其他参数：`--dry-run` 只改版本号与 CHANGELOG；`--no-publish` 只推送不触发；`--trailer "K: V"` 追加提交尾注。进度用 `gh run watch` 查看。

流水线：**质量门禁**（复用或等待 `main` 的 CI，没有则 macOS + Windows 自跑 `node scripts/check.mjs`）→ **并行构建**（Apple Silicon / Intel / Windows NSIS 各一台机器）→ **验签与原子发布**（验证三个更新包签名，生成 `latest.json` 与 `SHA256SUMS.txt`，草稿一次性转为 Latest 并在线复核下载）。手动运行可选 `dry_run`；发布后可用 `node scripts/release-manifest.mjs verify-live --version X.Y.Z --repo luvio-arlan/clearpath` 重跑线上检查。

## 依赖升级

在 Apple Silicon 上运行 `bash scripts/check-advisories.sh`。CI 与发布备用门禁都会执行，前端公告和 RustSec 警告均阻断发布。第一次构建需要获取两个固定提交。更新时检查 [Cargo.toml](../app/src-tauri/Cargo.toml) 和锁文件。

- 四个 Tauri 插件来自 [同一提交](https://github.com/tauri-apps/plugins-workspace/commit/307b83c0147bae367573c32554fb964c500e008d)，使用 zbus 6。仅验证受支持的 macOS、Windows。上游正式版切换后一起恢复到 crates.io，避免单实例与深链插件来源不一致。
- age 的构建依赖 [i18n-config](https://github.com/kellpossible/cargo-i18n/commit/2ce7b1dfe9a8cc224288bf50cbc2a67a6de863c4) 已改用 toml。正式版包含此改动后移除补丁。
- tauri-utils 只用到 `skip_serializing_none`。[本地适配](../app/serde-with-macros/lib.rs) 直接转发上游宏，避免 [Cargo 的可选依赖解析问题](https://github.com/rust-lang/cargo/issues/10801) 引入 chrono。若上游改用宏包或 Cargo 修复，删除适配包及对应工作区、补丁声明后重跑门禁。

## 兼容性

- 更新检查优先走 GitHub Releases API，限流时回退 CDN `latest.json`，跳过 draft / prerelease，并校验本平台签名包已就绪；安装前落盘历史并关闭隧道子进程。
- 仓库由 `native-isp-vps` 更名为 `clearpath`，GitHub 301 重定向保证老客户端平滑升级；`identifier` 保持 `dev.luvio.native-isp-cockpit`，Windows 安装器复用旧目录，首次启动复制旧配置（保留原件）。
