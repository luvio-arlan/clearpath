import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PERIODIC_UPDATE_CHECK_MS,
  formatTagVersion,
  formatTransferProgress,
  formatUpdateError,
  isPeriodicCheckDue,
  nextPreviewVersion,
  summarizeReleaseNotes,
} from "./updater.ts";

describe("updater helpers", () => {
  it("summarizes markdown release notes cleanly and strips formatting noise", () => {
    const raw = `
### ✨ 交互升级
- **节点拖拽重排**（\`NodeRailList.tsx\`）：零依赖平滑拖拽排序
- **25 端口白话改版**：详见 [文档](https://example.com)
> 已安装用户可在 App 内一键静默更新
`;
    const summary = summarizeReleaseNotes(raw, 120);
    assert.ok(summary.includes("节点拖拽重排"));
    assert.ok(!summary.includes("**"));
    assert.ok(!summary.includes("`"));
    assert.ok(!summary.includes("https://"));
    assert.ok(!summary.includes("已安装用户"));
    assert.equal(summarizeReleaseNotes("", 88), "包含最新功能优化与稳定性修复，支持应用内一键自动更新");
  });

  it("maps raw updater failures into clear localized Chinese copy", () => {
    assert.match(formatUpdateError(new Error("request timed out")), /超时/);
    assert.match(formatUpdateError("Invalid minisign signature"), /签名校验/);
    assert.match(formatUpdateError("EACCES permission denied"), /权限/);
    assert.match(formatUpdateError("error sending request for url"), /无法连接/);
    assert.equal(formatUpdateError("自定义中文错误提示"), "自定义中文错误提示");
  });

  it("gates periodic checks by 6-hour interval", () => {
    const base = 1_700_000_000_000;
    assert.equal(isPeriodicCheckDue(null, base), true);
    assert.equal(isPeriodicCheckDue(base, base + PERIODIC_UPDATE_CHECK_MS - 1), false);
    assert.equal(isPeriodicCheckDue(base, base + PERIODIC_UPDATE_CHECK_MS), true);
  });

  it("formats version tags, preview bump, and transfer byte counts", () => {
    assert.equal(formatTagVersion("0.5.4"), "v0.5.4");
    assert.equal(formatTagVersion("V0.5.5"), "v0.5.5");
    assert.equal(formatTagVersion("  "), null);
    assert.equal(nextPreviewVersion("0.5.4"), "0.5.5");
    assert.equal(formatTransferProgress(5 * 1024 * 1024, 20 * 1024 * 1024), "5.0 / 20.0 MB");
    assert.equal(formatTransferProgress(3.2 * 1024 * 1024, 0), "已下载 3.2 MB");
    assert.equal(formatTransferProgress(0, 0), null);
  });
});
