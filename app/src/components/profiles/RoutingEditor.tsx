import React, { useMemo } from "react";
import type { CustomConfig, SubscriptionProfile } from "../../types/subscription";
import { suggestChains } from "../../lib/bypass";
import { ChainSection, type ChainNode } from "./ChainSection";
import { BypassSection } from "./BypassSection";

interface RoutingEditorProps {
  config: CustomConfig;
  profiles: SubscriptionProfile[];
  onCommit: (next: CustomConfig) => void;
}

export const RoutingEditor: React.FC<RoutingEditorProps> = ({ config, profiles, onCommit }) => {
  const nodes = useMemo(() => {
    const byName = new Map<string, ChainNode>();
    for (const n of profiles.flatMap((p) => p.nodes)) if (!byName.has(n.name)) byName.set(n.name, { name: n.name, server: n.server });
    return [...byName.values()];
  }, [profiles]);
  const suggestions = useMemo(() => profiles.flatMap((p) => suggestChains(p.nodes)), [profiles]);
  const patch = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 pb-4">
      <ChainSection
        chains={config.chains}
        nodes={nodes}
        suggestions={suggestions}
        onChange={(chains) => patch({ chains })}
      />
      <BypassSection config={config} onChange={patch} />
    </div>
  );
};
