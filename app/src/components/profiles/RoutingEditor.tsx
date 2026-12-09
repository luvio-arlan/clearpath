import React, { useMemo } from "react";
import { Route, Save } from "lucide-react";
import type { CustomConfig, SubscriptionProfile } from "../../types/subscription";
import { suggestChains } from "../../lib/bypass";
import { ChainSection } from "./ChainSection";
import { BypassSection } from "./BypassSection";

interface RoutingEditorProps {
  config: CustomConfig;
  profiles: SubscriptionProfile[];
  saving: boolean;
  dirty: boolean;
  onChange: (next: CustomConfig) => void;
  onSave: () => Promise<void>;
}

export const RoutingEditor: React.FC<RoutingEditorProps> = ({ config, profiles, saving, dirty, onChange, onSave }) => {
  const nodeNames = useMemo(
    () => Array.from(new Set(profiles.flatMap((p) => p.nodes.map((n) => n.name)))),
    [profiles]
  );
  const suggestions = useMemo(() => profiles.flatMap((p) => suggestChains(p.nodes)), [profiles]);
  const patch = (partial: Partial<CustomConfig>) => onChange({ ...config, ...partial });

  return (
    <div className="mx-auto max-w-[780px] space-y-5 pb-4">
      <div className="glass-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-zinc-100">
            <Route className="h-4 w-4 text-emerald-400" />
            中转与直连
            {dirty && (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                未保存
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-zinc-400">
            串联自有线路机与落地机，并让内网和指定站点在 TUN 下直连
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onSave()}
          disabled={saving || !dirty}
          className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? "保存中..." : "保存"}
        </button>
      </div>

      <ChainSection
        chains={config.chains}
        nodeNames={nodeNames}
        suggestions={suggestions}
        onChange={(chains) => patch({ chains })}
      />
      <BypassSection config={config} onChange={patch} />
    </div>
  );
};
