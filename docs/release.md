# 签名与发版

应用通过 `tauri-plugin-updater` 从 GitHub Releases 验签更新；推送 `vX.Y.Z` 标签即由 [release-app.yml](../.github/workflows/release-app.yml) 全自动构建发布。

流水线：`preflight` 核对版本并查询 `main` 上同一提交的 CI——已通过直接复用，进行中则 `ci-wait` 等它，没有才由 `quality-gate` 在 macOS + Windows 自跑；构建与门禁并行，两个 Mac 架构同机先后构建（只排一次 Mac 队列）；三个包全部就绪且门禁通过后才发布。建议先推 `main`、待 CI 变绿再推标签，发布约 10–15 分钟。

## 一次性配置

1. 生成 Ed25519 密钥（私钥**严禁**入库；文件名沿用旧名，已有密钥无需改名）：
   ```bash
   pnpm --dir app tauri signer generate -w ~/.tauri/native-isp-cockpit.key
   ```
2. 公钥填入 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 的 `plugins.updater.pubkey`。
3. 仓库 `Settings → Secrets and variables → Actions` 新增 `TAURI_SIGNING_PRIVATE_KEY`（私钥全文）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码留空）。

## 发版

同步 `app/package.json`、`app/src-tauri/Cargo.toml`（含 `Cargo.lock`）、`app/src-tauri/tauri.conf.json` 三处版本号，并在 `CHANGELOG.md` 顶部新增 `## vX.Y.Z`：

```bash
bash scripts/check.sh
git commit -am "chore(release): vX.Y.Z" && git tag vX.Y.Z && git push origin main vX.Y.Z
```

流水线：**质量门禁**（校验标签与版本，macOS + Windows 跑 `node scripts/check.mjs`）→ **并行构建**（Apple Silicon / Intel / Windows NSIS）→ **验签与原子发布**（验证三个更新包签名，生成 `latest.json` 与 `SHA256SUMS.txt`，草稿一次性转为 Latest 并在线复核下载）。手动运行可选 `dry_run`；发布后可用 `node scripts/release-manifest.mjs verify-live --version X.Y.Z --repo luvio-arlan/clearpath` 重跑线上检查。

## 兼容性

- 更新检查优先走 GitHub Releases API，限流时回退 CDN `latest.json`，跳过 draft / prerelease，并校验本平台签名包已就绪；安装前落盘历史并关闭隧道子进程。
- 仓库由 `native-isp-vps` 更名为 `clearpath`，GitHub 301 重定向保证老客户端平滑升级；`identifier` 保持 `dev.luvio.native-isp-cockpit`，Windows 安装器复用旧目录，首次启动复制旧配置（保留原件）。
