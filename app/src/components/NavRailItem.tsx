import type React from "react";
import type { NavItem } from "./navigation";
import type { NavKey } from "../lib/workspace";

interface NavRailItemProps {
  item: NavItem;
  active: boolean;
  onNavigate: (page: NavKey) => void;
  auditScore: number | null;
  auditAllPass: boolean;
  ipCareAlertLevel: "high" | "watch" | null;
  engineOn: boolean;
  proxyWarning: boolean;
  proxyLabel: string;
  proxyTitle: string;
}

/** 侧栏单个页面入口，展示运行状态与体检角标；与页面状态解耦后可整体记忆化。 */
export const NavRailItem: React.FC<NavRailItemProps> = ({
  item,
  active,
  onNavigate,
  auditScore,
  auditAllPass,
  ipCareAlertLevel,
  engineOn,
  proxyWarning,
  proxyLabel,
  proxyTitle,
}) => {
  const Icon = item.icon;
  const showAuditScore = item.id === "audit" && auditScore !== null;
  const showIpCareMark = item.id === "ipcare" && ipCareAlertLevel !== null;
  const showProxyMark = item.id === "proxy" && engineOn;
  const ipTitle = ipCareAlertLevel === "high" ? "检测到 IP 高危或地区异常" : "检测到 IP 纯净度或区域波动";
  const ipLabel = ipCareAlertLevel === "high" ? "高危" : "波动";
  return (
    <button
      type="button"
      onClick={() => onNavigate(item.id)}
      aria-current={active ? "page" : undefined}
      title={showProxyMark ? proxyTitle : showIpCareMark ? ipTitle : undefined}
      className={`flex h-[var(--rail-row)] w-full items-center justify-between gap-2 rounded-[10px] px-3 text-[13px] transition-colors duration-[var(--motion-hover)] ${
        active ? "lg-nav-active font-medium text-[var(--ink-primary)]" : "text-zinc-200 hover:bg-hover"
      }`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <Icon className={`h-[17px] w-[17px] shrink-0 ${active ? "text-[var(--ink-primary)]" : "text-zinc-400"}`} />
        <span className="truncate">{item.label}</span>
      </span>
      <span className="flex w-[46px] shrink-0 items-center justify-end gap-1">
        {showAuditScore && (
          <span
            className={`whitespace-nowrap rounded-full px-1.5 font-mono-num text-[11px] font-semibold leading-[18px] ${
              auditAllPass ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {auditScore}
          </span>
        )}
        {showIpCareMark && (
          <span
            className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium ${ipCareAlertLevel === "high" ? "text-rose-300" : "text-amber-300"}`}
          >
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${ipCareAlertLevel === "high" ? "bg-rose-400" : "bg-amber-400"}`} />
            {ipLabel}
          </span>
        )}
        {showProxyMark && (
          <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium ${proxyWarning ? "text-amber-300" : "text-emerald-300"}`}>
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${proxyWarning ? "bg-amber-400" : "bg-emerald-400"}`} />
            {proxyLabel}
          </span>
        )}
      </span>
    </button>
  );
};
