import test from "node:test";
import assert from "node:assert/strict";
import { subscriptionRequest } from "./importDraft.ts";

test("import consumes only the active source, retaining whitespace in configuration text", () => {
  const file = { name: "Japan.YML", text: "  from-file\n" };
  const link = " https://example.test/ ";
  assert.deepEqual(subscriptionRequest("paste", "", link, "  paste\n", file), { name: undefined, rawContent: "  paste\n" });
  assert.deepEqual(subscriptionRequest("file", "", link, "paste", file), { name: "Japan", rawContent: file.text });
  assert.deepEqual(subscriptionRequest("url", "  Work ", link, "paste", file), { name: "Work", url: link.trim() });
  assert.throws(() => subscriptionRequest("file", "", link, "paste", null), /文件/);
  assert.throws(() => subscriptionRequest("paste", "", link, "", file), /粘贴/);
  assert.throws(() => subscriptionRequest("url", "", "file:///a", "paste", file), /HTTP/);
});
