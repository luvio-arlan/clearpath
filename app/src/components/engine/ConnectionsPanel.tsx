import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pause, Play, RefreshCw, Search, Trash2, X } from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
import { formatBytes } from "../../lib/format";
import type { ConnectionItem, ConnectionsSnapshot } from "../../types/engine";

const PREVIEW_CONNECTIONS: ConnectionsSnapshot = {
  connected: true,
  uploadTotal: 14_200_000,
  downloadTotal: 186_400_000,
  items: [
    {
      id: "c-1",
      host: "api.anthropic.com",
      dstIp: "160.79.104.10",
      dstPort: "443",
      network: "tcp",
      process: "Claude",
      rule: "DOMAIN-SUFFIX",
      rulePayload: "anthropic.com",
      chains: ["🇯🇵 东京 03 | IPLC", "⚡ 自动测速", "🚀 节点选择"],
      upload: 84_200,
      download: 2_410_000,
      start: new Date().toISOString(),
    },
    {
      id: "c-2",
      host: "github.com",
      dstIp: "20.205.243.166",
      dstPort: "443",
      network: "tcp",
      process: "git",
      rule: "MATCH",
      rulePayload: "",
      chains: ["🇯🇵 东京 03 | IPLC", "🚀 节点选择"],
      upload: 42_000,
      download: 890_000,
      start: new Date().toISOString(),
    },
    {
      id: "c-3",
      host: "dns.alidns.com",
      dstIp: "223.5.5.5",
      dstPort: "443",
      network: "tcp",
      process: "mihomo",
      rule: "GEOIP",
      rulePayload: "CN",
      chains: ["DIRECT"],
      upload: 4_100,
      download: 16_800,
      start: new Date().toISOString(),
    },
  ],
};

function outboundLabel(chains: string[]): { text: string; direct: boolean } {
  const leaf = chains[0] ?? "DIRECT";
  return { text: leaf, direct: leaf === "DIRECT" || leaf === "REJECT" };
}

export const ConnectionsPanel: React.FC = () => {
  const [snap, setSnap] = useState<ConnectionsSnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [closingAll, setClosingAll] = useState(false);

  const load = useCallback(async () => {
    if (!isTauriRuntime()) {
      setSnap(PREVIEW_CONNECTIONS);
      return;
    }
    try {
      setSnap(await api.listConnections());
    } catch {
      // Transient IPC hiccup; keep last snapshot.
    }
  }, []);

  useEffect(() => {
    void load();
    if (paused) return;
    const id = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(id);
  }, [load, paused]);

  const filtered = useMemo(() => {
    const items = snap?.items ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (c: ConnectionItem) =>
        c.host.toLowerCase().includes(q) ||
        c.process.toLowerCase().includes(q) ||
        c.rule.toLowerCase().includes(q) ||
        c.rulePayload.toLowerCase().includes(q) ||
        c.chains.some((ch) => ch.toLowerCase().includes(q))
    );
  }, [snap?.items, query]);

  const handleClose = async (id: string) => {
    setBusyId(id);
    try {
      if (isTauriRuntime()) {
        await api.closeConnection(id);
        await load();
      } else {
        setSnap((prev) => (prev ? { ...prev, items: prev.items.filter((i) => i.id !== id) } : prev));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCloseAll = async () => {
    setClosingAll(true);
    try {
      if (isTauriRuntime()) {
        await api.closeAllConnections();
        await load();
      } else {
        setSnap((prev) => (prev ? { ...prev, items: [] } : prev));
      }
    } finally {
      setClosingAll(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤域名、进程、规则或出站节点"
            aria-label="过滤连接"
            className="ui-field h-8 w-full text-[12px]"
            style={{ paddingLeft: 30 }}
          />
        </label>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          title={paused ? "恢复 2 秒自动刷新" : "暂停自动刷新"}
          className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300"
        >
          {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => void load()}
          title="立即刷新连接"
          className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleCloseAll()}
          disabled={closingAll || filtered.length === 0}
          title="强制断开全部活跃连接（排查切模式/切节点残留）"
          className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium text-rose-300 disabled:opacity-40"
        >
          <Trash2 className="h-3 w-3" />
          断开全部
        </button>
      </div>

      <div className="flex shrink-0 items-center justify-between px-1 font-mono-num text-[11px] text-zinc-500">
        <span>活跃连接 {filtered.length} 条</span>
        <span>
          总计 ↓{formatBytes(snap?.downloadTotal ?? 0)} · ↑{formatBytes(snap?.uploadTotal ?? 0)}
        </span>
      </div>

      <div className="line-scroll -mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1">
        {!snap?.connected ? (
          <div className="flex flex-1 items-center justify-center text-[12px] text-zinc-500">
            开启内核接管后可实时查看所有连接与命中规则
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[12px] text-zinc-500">
            {query.trim() ? "无匹配连接" : "当前无活跃连接"}
          </div>
        ) : (
          filtered.map((item) => {
            const out = outboundLabel(item.chains);
            const ruleText = item.rulePayload ? `${item.rule},${item.rulePayload}` : item.rule || "MATCH";
            return (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-xl border border-hairline bg-well px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-mono-num text-[12px] font-medium text-zinc-100">
                      {item.host}:{item.dstPort}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded bg-fill px-1.5 py-0.5 font-mono-num text-[11px] uppercase text-zinc-400">
                      {item.network}
                    </span>
                    {item.process && (
                      <span className="shrink-0 truncate rounded bg-sky-500/12 px-1.5 py-0.5 font-mono-num text-[11px] text-sky-300">
                        {item.process}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 truncate text-[11px] text-zinc-400">
                    <span
                      className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 font-medium ${
                        out.direct
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {out.text}
                    </span>
                    <span className="truncate font-mono-num text-zinc-500" title={ruleText}>
                      {ruleText}
                    </span>
                    <span className="ml-auto shrink-0 whitespace-nowrap font-mono-num text-zinc-500">
                      ↓{formatBytes(item.download)} · ↑{formatBytes(item.upload)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleClose(item.id)}
                  disabled={busyId === item.id}
                  title="断开此连接"
                  aria-label={`断开 ${item.host}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
