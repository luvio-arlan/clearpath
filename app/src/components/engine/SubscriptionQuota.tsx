import type React from "react";
import { cleanLabel } from "../../lib/display";
import { formatBytes } from "../../lib/format";
import { describeQuota, expireLabel } from "../../lib/lines";
import type { SubscriptionLive } from "../../types/subscription";

export const SubscriptionFooter: React.FC<{ live: SubscriptionLive }> = ({ live }) => {
  const q = describeQuota(live.userInfo, Date.now());
  if (!q) return null;
  const low = q.remaining < q.total * 0.1;
  const soon = q.expireDays != null && q.expireDays <= 7;
  return (
    <div className="quota-footer shrink-0 border-t border-hairline px-1 pt-2.5">
      <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
        <span
          className={`truncate font-mono-num ${low ? "text-amber-300" : "text-zinc-300"}`}
          title={`${cleanLabel(live.profileName) || "订阅"} · 已用 ${formatBytes(q.used)} / ${formatBytes(q.total)}`}
        >
          已用 {Number(q.pct.toFixed(1))}% · 剩余 {formatBytes(q.remaining)}
        </span>
        <span className={`shrink-0 font-mono-num ${soon ? "text-amber-300" : "text-zinc-500"}`}>{expireLabel(q.expireDays)}</span>
      </div>
      <div aria-hidden className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-track">
        <div
          className={`h-full rounded-full bg-gradient-to-r transition-[width] duration-500 motion-reduce:transition-none ${low ? "from-amber-500 to-rose-400" : "from-emerald-500 to-sky-400"}`}
          style={{ width: `${q.pct}%` }}
        />
      </div>
    </div>
  );
};
