import type React from "react";
import { useMemo } from "react";
import type { CustomConfig, SubscriptionProfile } from "../../types/subscription";
import { suggestChains, suggestCrossChains } from "../../lib/bypass";
import { ChainSection, type ChainNode } from "./ChainSection";
import { BypassSection } from "./BypassSection";
import { FakeIpWhitelistSection } from "./FakeIpWhitelistSection";

interface RoutingEditorProps {
  config: CustomConfig;
  profiles: SubscriptionProfile[];
  onCommit: (next: CustomConfig) => Promise<boolean>;
  onToast?: (msg: string) => void;
}

export const RoutingEditor: React.FC<RoutingEditorProps> = ({ config, profiles, onCommit, onToast }) => {
  const nodes = useMemo(() => {
    const byName = new Map<string, ChainNode>();
    for (const p of profiles) {
      for (const n of p.nodes)
        if (!byName.has(n.name)) byName.set(n.name, { name: n.name, server: n.server, source: profiles.length > 1 ? p.name : undefined });
    }
    return [...byName.values()];
  }, [profiles]);
  const suggestions = useMemo(() => [...profiles.flatMap((p) => suggestChains(p.nodes)), ...suggestCrossChains(profiles)], [profiles]);
  const patch = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });

  return (
    <>
      <FakeIpWhitelistSection config={config} onChange={patch} onToast={onToast} />
      <BypassSection config={config} onChange={patch} onToast={onToast} />
      <ChainSection chains={config.chains} nodes={nodes} suggestions={suggestions} onChange={(chains) => patch({ chains })} />
    </>
  );
};
