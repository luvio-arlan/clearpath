# 合规与凭据边界

本文件是 AGENTS.md「不可越过的边界」的完整版本，适用于代码、文档、提交信息、发布说明与 AI 助手的所有输出。

## 项目定位、合规与凭据边界

- **项目定位**：MIT 公开开源，定位为个人极客技术分享、开发环境配置、自定义网络客户端配置管理与网络可观测性工程实践项目（Linux 内核网络调优、跨地域链路观测、本机 Wi-Fi 诊断、云主机 IP 信誉监测、主流订阅管理与 Tauri v2 + Rust 桌面架构）。
- **自定义配置与订阅支持**：完整支持用户自有的 Clash（Mihomo）、Sing-box、V2Ray/Xray、Surge 订阅链接与本地配置导入、合并、DNS 覆写、分流规则及本机客户端接入；不得用于违法用途。
- **自建 3x-ui 订阅出厂四项必配**：① 易读订阅标题 `subTitle`（驱动 `Profile-Title` 与 `Content-Disposition`，避免裸 IP）；② 干净节点命名模板 `remarkTemplate`（如 `{{INBOUND}} · Reality`）；③ 流量配额与月重置同步写入 `clients.total_gb`、`inbounds.total/traffic_reset/traffic_reset_day` 与 `client_traffics`（保证 `Subscription-Userinfo` `total > 0`），并在 `cockpit-handoff` 填齐 `monthlyTotalGb` / `resetDay`；④ 启用 `subClashEnableRouting=true`、`subClashRemoteDNS=true` 与含防环及 `GEOIP,*,DIRECT,no-resolve` 的 `subClashRules`，交付前用 `curl -sI` 复核响应头。
- **对外文案与合规红线**：公开文档、Release Notes、包元信息与脚本注释严禁出现内置/推荐第三方节点或订阅源、商业导流/返佣或引导违法表述；`README.md` 必须保留「开源定位与法律合规声明」。
- **凭据安全边界**：纯本地开源工具，无远端节点、商业接口或遥测上报；严禁提交或明文输出订阅 URL、节点凭据、真实 IP、SSH 密钥、API Key 或签名私钥；AI 助手只读 `~/.config/clearpath/` 报告与历史，**绝不读取 `secrets.json`、`intel_keys.json` 与 `webdav.json`**。
