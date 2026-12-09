import React from "react";
import { formatBytes } from "../../lib/format";
import { describeQuota, expireLabel } from "../../lib/lines";
import type { SubscriptionLive } from "../../types/subscription";
import type { LocalShieldStatus } from "../../types/telemetry";

export const SubscriptionQuota: React.FC<{ live: SubscriptionLive; shield?: LocalShieldStatus }> = ({ live, shield }) => {
  const q = describeQuota(live.userInfo, Date.now());
  const low = q != null && q.remaining < q.total * 0.1;
  const soon = q?.expireDays != null && q.expireDays <= 7;
  return (
    <section className="glass-card rounded-2xl px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <span className="truncate font-medium text-zinc-200">{q ? "订阅流量" : "本次流量"}</span>
        <span className="shrink-0 font-mono-num text-zinc-400">
          {q
            ? `${formatBytes(q.used)} / ${formatBytes(q.total)}`
            : `↓ ${formatBytes(shield?.localDownTotal ?? 0)} · ↑ ${formatBytes(shield?.localUpTotal ?? 0)}`}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-track">
        <div
          className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${low ? "from-amber-500 to-rose-400" : "from-emerald-500 to-sky-400"}`}
          style={{ width: `${q ? Math.max(2, q.pct) : 0}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between gap-2 font-mono-num text-[11px] text-zinc-500">
        <span className={`truncate ${soon || low ? "text-amber-300" : ""}`}>
          {q ? `剩余 ${formatBytes(q.remaining)} · ${expireLabel(q.expireDays)}` : "订阅未提供流量与到期信息"}
        </span>
        <span className="shrink-0 font-sans">{live.nodeCount} 条线路</span>
      </div>
    </section>
  );
};

export const SubscriptionFooter: React.FC<{ live: SubscriptionLive }> = ({ live }) => {
  const q = describeQuota(live.userInfo, Date.now());
  if (!q) return null;
  const low = q.remaining < q.total * 0.1;
  const soon = q.expireDays != null && q.expireDays <= 7;
  return (
    <div className="shrink-0 border-t border-hairline px-1 pt-2.5">
      <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
        <span className="truncate text-zinc-400" title={live.profileName}>
          {live.profileName || "订阅"} · 已用
        </span>
        <span className="shrink-0 font-mono-num text-zinc-300">
          {formatBytes(q.used)} / {formatBytes(q.total)}
        </span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-track">
        <div
          className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${low ? "from-amber-500 to-rose-400" : "from-emerald-500 to-sky-400"}`}
          style={{ width: `${Math.max(2, q.pct)}%` }}
        />
      </div>
      <div className={`mt-1 truncate font-mono-num text-[11px] ${soon || low ? "text-amber-300" : "text-zinc-500"}`}>
        剩余 {formatBytes(q.remaining)} · {expireLabel(q.expireDays)}
      </div>
    </div>
  );
};
