import type React from "react";
import { Plus, Server } from "lucide-react";

interface WelcomeCardProps {
  onImport: () => void;
  onAddHost: () => void;
}

export const WelcomeCard: React.FC<WelcomeCardProps> = ({ onImport, onAddHost }) => (
  <section className="glass-card flex h-full min-h-[360px] flex-col items-center justify-center rounded-[16px] px-8 py-10 text-center">
    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-fill text-zinc-200">
      <Server size={26} strokeWidth={1.6} />
    </span>
    <h2 className="mt-5 text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">接入第一台 VPS</h2>
    <p className="mt-2 max-w-[360px] text-[13px] leading-[20px] text-zinc-400">添加自有主机的 SSH 与面板信息，查看健康状态、链路延迟与流量用量。</p>
    <div className="mt-6 flex flex-col items-center gap-3">
      <button type="button" onClick={onAddHost} className="lg-cta inline-flex h-10 items-center gap-1.5 rounded-[10px] px-5 text-[13px] font-medium">
        <Plus size={16} />
        接入主机
      </button>
      <button
        type="button"
        onClick={onImport}
        className="text-[12px] font-medium text-zinc-400 underline-offset-4 transition-colors hover:text-zinc-100 hover:underline"
      >
        前往我的订阅
      </button>
    </div>
  </section>
);
