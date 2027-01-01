// HAR is untrusted. Only a closed vocabulary and bounded numbers cross this boundary.
export const FILE_LIMIT = 4 * 1024 * 1024;
export interface Sample {
  kind: "HTTP" | "HTTPS" | "SSE" | "WebSocket";
  version: string;
  status: number;
  durationMs: number | null;
  headersMs: number | null;
  firstMs: number | null;
  bytes: number | null;
  count: number | null;
  closeCode: number | null;
  end: "complete" | "limit" | "handshake" | "interrupted" | "window" | "archive";
  events: { kind: string; ms: number | null; bytes: number | null }[];
}
export interface RecordRow extends Sample {
  method: string;
  index: number;
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const field = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x < Number.MAX_SAFE_INTEGER ? Math.round(x) : null);
const encoder = new TextEncoder();
const versions = new Set(["HTTP/1.0", "HTTP/1.1", "HTTP/2", "HTTP/3", "h2", "h3"]);
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"]);

function messages(row: RecordRow, raw: unknown) {
  if (!Array.isArray(raw)) return;
  let bytes = 0;
  let count = 0;
  let first: number | undefined;
  for (const value of raw) {
    const msg = obj(value);
    if (msg["type"] !== "send" && msg["type"] !== "receive") continue;
    const stamp = typeof msg["time"] === "number" && Number.isFinite(msg["time"]) ? msg["time"] : null;
    if (stamp !== null) first ??= stamp;
    const ms = stamp === null || first === undefined ? null : num((stamp - first) * 1000);
    const size = msg["opcode"] === 1 && typeof msg["data"] === "string" ? encoder.encode(msg["data"]).byteLength : null;
    bytes += size ?? 0;
    count++;
    if (row.events.length < 40) row.events.push({ ms, bytes: size, kind: msg["type"] === "send" ? "发送" : "接收" });
  }
  row.count = count;
  if (count === row.events.length && row.events.every((e) => e.bytes !== null) && count) row.bytes = bytes;
}

function events(row: RecordRow, content: Record<string, unknown>) {
  if (typeof content["text"] !== "string" || content["encoding"]) return;
  let count = 0;
  let data = false;
  let size = 0;
  // An unfinished final event has no dispatch boundary.
  for (const match of content["text"].replace(/^\uFEFF/, "").matchAll(/([^\r\n]*)(?:\r\n|\r|\n)/g)) {
    const line = match[1] ?? "";
    if (line) {
      data ||= line === "data" || line.startsWith("data:");
      if (count < 40) size += encoder.encode(line).byteLength;
    } else {
      if (data && ++count <= 40) row.events.push({ kind: "event", bytes: size, ms: null });
      data = false;
      size = 0;
    }
  }
  row.count = count;
}

function summary(input: unknown, index: number): RecordRow[] {
  const entry = obj(input);
  const request = obj(entry["request"]),
    response = obj(entry["response"]),
    content = obj(response["content"]);
  const scheme = /^(https?|wss?):\/\//i.exec(field(request["url"]))?.[1]?.toLowerCase();
  if (!scheme) return [];
  const method = field(request["method"]).toUpperCase();
  const version = field(response["httpVersion"]);
  const status = num(response["status"]) ?? 0;
  const ws = scheme.startsWith("ws") || Array.isArray(entry["_webSocketMessages"]);
  const sse = field(content["mimeType"]).split(";")[0]?.trim().toLowerCase() === "text/event-stream";
  const row: RecordRow = {
    index: index + 1,
    method: methods.has(method) ? method : "其他",
    version: versions.has(version) ? version : "—",
    kind: ws ? "WebSocket" : sse ? "SSE" : scheme === "https" ? "HTTPS" : "HTTP",
    status: status >= 100 && status <= 599 ? status : 0,
    headersMs: num(obj(entry["timings"])["wait"]),
    durationMs: num(entry["time"]),
    firstMs: null,
    bytes: ws ? null : num(content["size"]),
    count: null,
    end: "archive",
    closeCode: null,
    events: [],
  };
  if (ws) messages(row, entry["_webSocketMessages"]);
  else if (sse) events(row, content);
  return [row];
}

export function parseArchive(text: string): RecordRow[] {
  if (text.length > FILE_LIMIT || encoder.encode(text).byteLength > FILE_LIMIT) throw new Error("HAR 文件超过 4 MiB");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("HAR 格式不正确");
  }
  const entries = obj(obj(json)["log"])["entries"];
  if (!Array.isArray(entries) || !entries.length) throw new Error("文件中没有请求记录");
  if (entries.length > 200) throw new Error("请将测试范围缩小至 200 条以内");
  const rows = entries.flatMap(summary);
  if (!rows.length) throw new Error("未找到 HTTP 或 WebSocket 记录");
  return rows;
}

export function advice(s: Sample): string {
  if (s.end === "interrupted") return "传输中断，检查服务端日志与超时设置。";
  if (!s.status) return "没有响应状态，请核对连接和证书。";
  if (s.status === 429) return "服务限流，请降低频率并检查配额。";
  if (s.status >= 500) return "服务端异常，请核对上游状态与日志。";
  if (s.status >= 400) return "请求被拒绝，请检查路径、访问权限和请求方式。";
  if (s.status >= 300) return "收到重定向，请核对目标地址。";
  if (s.end === "handshake") return "服务未接受 WebSocket 升级。";
  if (s.closeCode && ![1000, 1001].includes(s.closeCode)) return "连接异常关闭，请核对关闭码和心跳。";
  if (s.end === "limit") return "已达到采样上限，仅显示部分数据。";
  if ((s.kind === "SSE" || s.kind === "WebSocket") && s.count === 0) return "未观察到完整消息，检查推送频率与缓冲设置。";
  if ((s.headersMs ?? 0) > 1000) return "响应等待超过 1 秒，建议对照服务端耗时。";
  if (s.end === "window") return "已到采样时限，显示窗口内的数据。";
  return s.end === "archive" ? "仅显示归档提供的数据，缺失项以横线表示。" : "测试完成。";
}
