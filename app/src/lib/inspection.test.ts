import { test } from "node:test";
import assert from "node:assert/strict";
import { advice, FILE_LIMIT, parseArchive } from "./inspection.ts";

function archive(entries: unknown[]) {
  return JSON.stringify({ log: { entries } });
}
const request = { url: "https://example.invalid/private?private", method: "GET", headers: [{ name: "Authorization", value: "private" }] };

test("HAR discards URLs, headers, payloads and unknown display fields", () => {
  const data = parseArchive(
    archive([
      {
        request: { ...request, method: "private" },
        response: { status: 429, httpVersion: "private", content: { text: "private", size: 7 } },
        timings: { wait: 4.5 },
        time: 7,
      },
    ]),
  );
  assert.equal(data.length, 1);
  const row = data[0];
  assert.ok(row);
  assert.equal(row.kind, "HTTPS");
  assert.equal(row.headersMs, 5);
  assert.equal(row.bytes, 7);
  assert.match(advice(row), /限流/);
  assert.doesNotMatch(JSON.stringify(data), /private|example|Authorization/);
});
test("SSE dispatch boundaries, WebSocket directions and missing timing stay distinct", () => {
  const [sse, ws, missing] = parseArchive(
    archive([
      {
        request,
        response: {
          status: 200,
          content: { mimeType: "text/event-stream; charset=utf-8", text: "\ufeffdata: private\r\ndata: next\r\n\r\n: hi\n\ndata\n\ndata: unfinished" },
        },
      },
      {
        request,
        response: { status: 101 },
        _webSocketMessages: [
          { type: "receive", opcode: 1, time: 1, data: "澄" },
          { type: "send", opcode: 2, time: 1.25, data: "private" },
        ],
      },
      { request, response: { content: { mimeType: "text/event-stream", encoding: "base64" } } },
    ]),
  );
  assert.equal(sse?.count, 2);
  assert.equal(ws?.count, 2);
  assert.equal(ws?.events[0]?.bytes, 3);
  assert.equal(ws?.events[1]?.kind, "发送");
  assert.equal(ws?.events[1]?.ms, 250);
  assert.equal(ws?.bytes, null);
  assert.equal(sse?.firstMs, null);
  assert.equal(missing?.count, null);
  assert.doesNotMatch(JSON.stringify([sse, ws]), /private|澄/);
});
test("malformed or oversized archives are rejected without echoing input", () => {
  assert.throws(() => parseArchive("private"), /^Error: HAR 格式/);
  assert.throws(() => parseArchive("x".repeat(FILE_LIMIT + 1)), /MiB/);
  assert.throws(() => parseArchive(archive(Array(201).fill(null))), /200/);
  assert.throws(() => parseArchive(archive([{ request: { url: "file:///private" } }])), /记录/);
  const result = parseArchive(archive([{ request, response: { content: { mimeType: "text/event-stream", text: "data: s\n\n".repeat(65) } } }]));
  assert.equal(result[0]?.count, 65);
  assert.equal(result[0]?.events.length, 40);
});
