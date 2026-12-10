import React, { useMemo } from "react";
import type { CustomConfig, SubscriptionProfile } from "../../types/subscription";
import { suggestChains } from "../../lib/bypass";
import { ChainSection } from "./ChainSection";
import { BypassSection } from "./BypassSection";

interface RoutingEditorProps {
  config: CustomConfig;
  profiles: SubscriptionProfile[];
  onCommit: (next: CustomConfig) => void;
}

export const RoutingEditor: React.FC<RoutingEditorProps> = ({ config, profiles, onCommit }) => {
  const nodeNames = useMemo(
    () => Array.from(new Set(profiles.flatMap((p) => p.nodes.map((n) => n.name)))),
    [profiles]
  );
  const suggestions = useMemo(() => profiles.flatMap((p) => suggestChains(p.nodes)), [profiles]);
  const patch = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });

  return (
    <div className="mx-auto flex max-w-[820px] flex-col gap-4 pb-4">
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
