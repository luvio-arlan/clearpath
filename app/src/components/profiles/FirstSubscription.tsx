import type React from "react";
import { Plus, ShieldCheck } from "lucide-react";
import brandIcon from "../../../src-tauri/icons/128x128.png";
import type { useEngine } from "../../hooks/useEngine";
import { isEngineOn } from "../../lib/engine";

/** 先用共享的引擎状态判断首页。没有订阅时不必加载线路选择、出口画像与图表。 */
export function overviewPlaceholder(engine: ReturnType<typeof useEngine>, loading: boolean, hasProfile: boolean, connected: boolean, onImport: () => void) {
  const phase = engine.status.phase;
  if (hasProfile || phase === "running" || (phase === "unsupported" && connected)) return null;
  if (loading && !engine.unavailable)
    return (
      <div role="status" className="page-loading">
        正在读取订阅…
      </div>
    );
  if (!engine.pending && engine.ready && !isEngineOn(phase) && phase !== "installing") return <FirstSubscription onImport={onImport} />;
  return null;
}

export const FirstSubscription: React.FC<{ onImport: () => void }> = ({ onImport }) => (
  <section className="glass-card flex min-h-[360px] flex-1 flex-col items-center justify-center rounded-2xl p-8 text-center">
    <img src={brandIcon} alt="" width={66} height={66} />
    <h2 className="mt-5 text-[23px] font-semibold tracking-tight">导入第一份订阅</h2>
    <p className="mt-2 text-[13px] leading-relaxed text-zinc-300">使用订阅链接、粘贴配置或选择本地文件。</p>
    <p className="mt-1 text-[12px] text-zinc-500">支持 Clash / Mihomo、Sing-box、V2Ray 和 Surge</p>
    <button type="button" onClick={onImport} className="lg-cta mt-6 inline-flex h-10 items-center gap-2 px-6 text-[14px] font-medium">
      <Plus size={16} />
      导入订阅
    </button>
    <div className="mt-7 inline-flex items-center gap-1.5 text-[12px] text-zinc-400">
      <ShieldCheck size={15} />
      导入后可先查看线路，手动连接后才会接管流量。
    </div>
  </section>
);
