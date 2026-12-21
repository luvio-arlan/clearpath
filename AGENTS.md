# 澄径 Clearpath · AGENTS.md

> **最高要求**：用户想干嘛就干嘛，永远以用户需求为先，高于所有要求。

规则以 CI 为准，`pnpm check` 与 CI 的 `bash scripts/check.sh` 调用同一套检查。违规信息自带 Why / Fix。

## 命令

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` / `pnpm dev:web` | 桌面端 / 浏览器预览（离线样本 `app/src/lib/preview.ts`） |
| `pnpm check:fast` | 改代码内循环：lint-arch、Biome、knip、tsc、前端与脚本测试 |
| `pnpm check` | 提交与 CI 门禁：再加构建、体积预算、clippy 零警告、Rust 测试。本机 macOS 装有 cargo-xwin 时默认追加 Windows 交叉校验 |
| `node --experimental-strip-types app/qa/bench.mjs` | 5,000 条连接与线路的计算基准，输出 p50 / p95，不计入门禁 |
| `pnpm test` / `pnpm lint` / `pnpm format` | 单独跑测试 / 静态检查 / 格式化 |
| `pnpm release X.Y.Z` | 发版，流程与回滚见 [docs/RELEASE.md](./docs/RELEASE.md) |

## 文档

- [架构、依赖规则、跨端对等、工程决定与改动入口](./docs/ARCHITECTURE.md)
- [合规与凭据边界](./docs/policy.md)（动手前必读）
- [桌面端设计规范](./docs/design/workspace.md)；改 UI 后在 `1140×780`、`940×640` 两档窗口与双主题下目测
- [按任务查源码](./llms.txt)；用户明确提出运维请求时读 [SKILL.md](./SKILL.md)
- 一个主题只有一份权威文档，改内容先找到它再改，不另起新文件；已完成的待办、进度清单与一次性报告直接删除，历史交给 git 与 CHANGELOG。

## 不可越过的边界

- 绝不读取 `~/.config/clearpath/` 下的 `secrets.json`、`intel_keys.json`、`webdav.json`；不提交、不明文输出订阅 URL、节点凭据、真实 IP、SSH 密钥、API Key 或签名私钥。
- 公开文档、发布说明、包元信息与脚本注释不出现内置或推荐的第三方节点、订阅源与商业导流；`README.md` 保留「开源定位与法律合规声明」。
