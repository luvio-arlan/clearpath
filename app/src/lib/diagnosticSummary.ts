import type { AuditItem, AuditReport, IpCareReport } from "../types/telemetry";

export function auditOutcome(item: AuditItem): boolean | null {
  if ((item.key === "dns" && item.actual === "未探测（VPS 缺少 python3 / dig）") || (item.key === "bt_block" && item.actual === "无法核验")) return null;
  return item.passed;
}

export function summarizeAudit(report: AuditReport | null) {
  let checked = 0;
  let passed = 0;
  let unknown = 0;
  if (report) {
    for (const item of report.items) {
      const outcome = auditOutcome(item);
      if (outcome === null) unknown++;
      else {
        checked++;
        if (outcome) passed++;
      }
    }
  }
  return { checked, passed, unknown, score: checked ? Math.round((100 * passed) / checked) : null };
}

/** 侧栏 IP 养护角标等级：高危（含 Google 锁区与黑名单）与仅波动分开，无报告时为 null。 */
export function ipCareAlertLevel(report: IpCareReport | null): "high" | "watch" | null {
  if (!report) return null;
  if (report.riskLevel === "high" || report.googleRadar.status === "cn_locked" || report.dnsblListed > 0) return "high";
  if (report.riskLevel === "watch" || report.googleRadar.status === "drifted") return "watch";
  return null;
}
