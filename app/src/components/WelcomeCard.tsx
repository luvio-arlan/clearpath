import type React from "react";
import { Plus, Server } from "lucide-react";

interface WelcomeCardProps {
  onImport: () => void;
  onAddHost: () => void;
}

export const WelcomeCard: React.FC<WelcomeCardProps> = ({ onImport, onAddHost }) => (
  <section className="glass-card flex h-full min-h-[360px] flex-col items-center justify-center rounded-2xl p-8 text-center">
    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-fill text-zinc-200">
      <Server size={26} strokeWidth={1.6} />
    </span>
    <h2 className="mt-5 text-[22px] font-semibold tracking-tight">接入第一台 VPS</h2>
    <p className="mt-2 text-[13px] text-zinc-400">查看自有主机的健康状态、链路延迟与流量用量。</p>
    <div className="mt-6 flex items-center gap-3">
      <button type="button" onClick={onAddHost} className="lg-cta inline-flex h-10 items-center gap-1.5 px-5 text-[13px] font-medium">
        <Plus size={16} />
        接入主机
      </button>
      <button type="button" onClick={onImport} className="lg-glass-pill h-10 px-5 text-[13px] font-medium text-zinc-200">
        从我的订阅选择
      </button>
    </div>
  </section>
);
