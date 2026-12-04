# 澄径 Clearpath · GitHub Releases 自动更新配置指南

本应用内置了 `tauri-plugin-updater` + GitHub Actions 自动发布流水线（`.github/workflows/release-app.yml`，[发布仓库](https://github.com/luvio-arlan/clearpath)）。配置一次签名密钥后，每次在 GitHub 推送新版本 Tag（如 `v1.0.0`），已安装用户的桌面看板支持 **应用内一键下载、验签与重启更新**。

## 首次发布前的 3 步一次性配置

### 1. 生成 Tauri Ed25519 签名密钥对（仅需执行一次）

```bash
cd app
pnpm tauri signer generate -w ~/.tauri/native-isp-cockpit.key
```

命令会输出两样东西：
- **私钥文件**：`~/.tauri/native-isp-cockpit.key`（严禁提交到 Git！文件名沿用旧名，已有密钥无需改名）
- **公钥字符串**：一段 Base64 文本

### 2. 配置公钥与 GitHub Secrets

1. 将**公钥字符串**填入 [tauri.conf.json](../app/src-tauri/tauri.conf.json) 的 `plugins.updater.pubkey` 字段（`endpoints` 指向 `https://github.com/luvio-arlan/clearpath/releases/latest/download/latest.json`）。
2. 在发布仓库的 `Settings → Secrets and variables → Actions` 新增两个 Repository Secret：
   - `TAURI_SIGNING_PRIVATE_KEY`：粘贴 `~/.tauri/native-isp-cockpit.key` 的完整内容
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：生成密钥时设置的密码（无密码则留空字符串）

### 3. 发版触发全平台自动构建与客户端热更新

同步更新 `app/package.json`、`app/src-tauri/Cargo.toml`、`app/src-tauri/tauri.conf.json` 中的版本号并在根目录 `CHANGELOG.md` 顶部补充对应 `## vX.Y.Z` 章节后：

```bash
node scripts/check.mjs
git add -A
git commit -m "chore(release): v1.0.0"
git tag v1.0.0
git push origin main --tags
```

GitHub Actions 会自动编译 macOS（Apple Silicon + Intel）和 Windows（NSIS）安装包，并生成 `latest.json` 上传至[发布页](https://github.com/luvio-arlan/clearpath/releases)；客户端启动或点击「检查更新」时读取清单并校验更新包签名。

## 仓库更名与老版本平滑热更新说明

客户端版本查询与签名更新清单均配置为优先请求 `luvio-arlan/clearpath`、404 自动回退 `luvio-arlan/native-isp-vps`，因此仓库更名前后均可无缝检测与更新。

- **GitHub 自动 301 重定向**：仓库由 `luvio-arlan/native-isp-vps` 改名为 `luvio-arlan/clearpath` 后，GitHub 会自动保留旧地址的 HTTP 301 重定向（含 `releases/latest/download/latest.json` 与安装包下载链接），因此尚未升级的老版本客户端依然可以正常触发应用内热更新并平滑升级至 Clearpath。
- **保留应用身份与旧安装目录**：`identifier` 保持为 `"dev.luvio.native-isp-cockpit"`。Windows NSIS 按产品名管理卸载记录；`src-tauri/windows/upgrade.nsh` 检测当前用户已注册的旧版并复用其目录，安装成功后迁移快捷方式并移除旧卸载记录。首次启动 Clearpath 时会将旧配置与凭据复制到新目录，保留原件。
