import type { HandoffPayload } from "../types/telemetry";

export function validateNodeInput(payload: HandoffPayload): HandoffPayload {
  const { resetDay, monthlyTotalGb, vlessPort, sshPort } = payload;
  if (resetDay !== undefined && !Number.isInteger(resetDay)) throw new Error("重置日必须为整数");
  if (monthlyTotalGb !== undefined && (!Number.isFinite(monthlyTotalGb) || monthlyTotalGb <= 0)) {
    throw new Error("月度配额必须为有限正数");
  }
  for (const port of [vlessPort, sshPort]) {
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new Error("端口必须为 1–65535 的整数");
    }
  }
  return resetDay === undefined ? payload : { ...payload, resetDay: Math.min(31, Math.max(1, resetDay)) };
}

const textFields = [
  "name",
  "flag",
  "city",
  "ispTag",
  "panelUsername",
  "panelPassword",
  "apiToken",
  "subUrl",
  "mihomoSubUrl",
  "sshUser",
  "sshKeyPath",
  "realityTarget",
  "source",
  "panelUrl",
] as const;
const numericFields = ["vlessPort", "sshPort", "monthlyTotalGb", "resetDay"] as const;

export function parseNodeInput(rawJson: string): HandoffPayload {
  const value: unknown = JSON.parse(rawJson);
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !("host" in value) ||
    typeof value.host !== "string" ||
    !value.host.trim()
  ) {
    throw new Error("JSON 需至少包含 host 字段");
  }
  const fields: Record<string, unknown> = { ...value };
  const payload: HandoffPayload = { host: value.host.trim(), panelUrl: "", source: "ai-handoff" };
  for (const key of textFields) {
    const field = fields[key];
    if (field == null) continue;
    if (typeof field !== "string") throw new Error(`${key} 必须为字符串`);
    payload[key] = key === "panelUrl" ? field.trim() : field;
  }
  for (const key of numericFields) {
    const field = fields[key];
    if (field == null) continue;
    if (typeof field !== "number") throw new Error(`${key} 必须为数字`);
    payload[key] = field;
  }
  return payload;
}
