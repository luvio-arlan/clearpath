import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PERIODIC_UPDATE_CHECK_MS,
  formatByteSize,
  formatTagVersion,
  formatTransferRate,
  parseReleaseNotes,
  formatTransferProgress,
  formatUpdateError,
  isPeriodicCheckDue,
  nextPreviewVersion,
} from "./updater.ts";

describe("updater helpers", () => {
  it("maps raw updater failures into clear localized Chinese copy", () => {
    assert.match(formatUpdateError(new Error("request timed out")), /超时/);
    assert.match(formatUpdateError("Invalid minisign signature"), /签名校验/);
    assert.match(formatUpdateError("EACCES permission denied"), /权限/);
    assert.match(formatUpdateError("error sending request for url"), /无法连接/);
    assert.equal(formatUpdateError("自定义中文错误提示"), "自定义中文错误提示");
  });

  it("does not mistake a network failure on the manifest URL for a missing update package", () => {
    const err = "error sending request for url (https://github.com/luvio-arlan/clearpath/releases/latest/download/latest.json)";
    assert.match(formatUpdateError(err), /无法连接/);
    assert.match(formatUpdateError("Could not fetch a valid release JSON from the remote"), /无法连接/);
    assert.match(formatUpdateError("the platform `darwin-aarch64` was not found on the response `platforms` object"), /暂未匹配/);
  });

  it("gates periodic checks by 6-hour interval", () => {
    const base = 1_700_000_000_000;
    assert.equal(isPeriodicCheckDue(null, base), true);
    assert.equal(isPeriodicCheckDue(base, base - 1), true);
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

describe("parseReleaseNotes", () => {
  it("splits changelog bullets into titled items, keeps lead, drops download section", () => {
    const raw = `v7.1.1 让主机体检提前发现「Reality 握手两端不一致」导致的静默断连。

### 工程
- 冒烟测试为 Apple Silicon 和 Intel 分别设定冷启动与空闲 CPU 预算。

### 新增
- 主机体检新增「Reality 抗量子握手两端对齐」：读取服务端 Xray 版本，和本机订阅比对。
- **零手工干预**：覆盖安装后自动生效。

### 修复
- 流量与配额改按十进制显示和输入（1 GB = 10⁹ 字节），与 VPS 商家的计费口径一致；之前按 1024 换算却标成 GB，读数比面板少约 7%，剩余额度偏多。
  继续说明 \`code\` 与 [链接](https://example.com)。

---

### 下载
| 系统 | 安装包 |
- **已安装用户**：在 App 内一键更新`;
    const { lead, items } = parseReleaseNotes(raw);
    assert.equal(lead, "v7.1.1 让主机体检提前发现「Reality 握手两端不一致」导致的静默断连。");
    assert.deepEqual(
      items.map((i) => [i.section, i.tone, i.title]),
      [
        ["新增", "new", "主机体检新增「Reality 抗量子握手两端对齐」"],
        ["新增", "new", "零手工干预"],
        ["修复", "fix", "流量与配额改按十进制显示和输入（1 GB = 10⁹ 字节）"],
        ["工程", "other", "冒烟测试为 Apple Silicon 和 Intel 分别设定冷启动与空闲 CPU 预算"],
      ],
    );
    assert.equal(items[0]?.detail, "读取服务端 Xray 版本，和本机订阅比对。");
    assert.equal(items[1]?.detail, "覆盖安装后自动生效。");
    assert.ok(items[2]?.detail?.endsWith("继续说明 code 与 链接。"));
    assert.equal(items[3]?.detail, null);
    assert.ok(!items.some((i) => i.title.includes("已安装用户")));
  });

  it("ignores colons inside brackets and handles empty input", () => {
    const { items } = parseReleaseNotes("- 新增「模式：自动」开关，切换更顺滑");
    assert.equal(items[0]?.title, "新增「模式：自动」开关，切换更顺滑");
    assert.deepEqual(parseReleaseNotes(null), { lead: null, items: [] });
  });

  it("formats byte sizes and transfer rate", () => {
    assert.equal(formatByteSize(13_841_203), "13.2 MB");
    assert.equal(formatByteSize(0), null);
    assert.equal(formatTransferRate(2 * 1024 * 1024, 12 * 1024 * 1024), "2.0 MB/s · 剩余约 6 秒");
    assert.equal(formatTransferRate(0, 100), null);
  });
});
