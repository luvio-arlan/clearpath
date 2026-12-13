# ADR-0005 · macOS 签名与公证按凭据条件执行

- 状态：采纳（2026-12-13）
- 背景：提示词要求 macOS 公证。仓库目前只有 Tauri 更新签名密钥，没有 Apple Developer ID 证书和公证凭据。
- 决定：发布流水线在存在 `APPLE_CERTIFICATE`、`APPLE_ID`、`APPLE_TEAM_ID`、`APPLE_PASSWORD` 时签名并公证，并用 `spctl` 校验；没有时沿用 ad-hoc 签名，并在 Release 摘要里明确标注「未公证」。
- 理由：缺凭据时停发会让 v7 完全无法交付；此前的版本也都未公证，用户安装方式不变。自动更新的完整性由 Ed25519 验签保证，与公证无关。
