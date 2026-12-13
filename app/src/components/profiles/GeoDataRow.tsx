import type React from "react";
import { useState } from "react";
import { Database, Loader2 } from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
import { useEngineStatus } from "../../hooks/useEngine";
import { FormRow, IconTile } from "../ui/Controls";

/** GeoIP / GeoSite 规则数据库：内核每 24 小时自动更新，也可手动立即更新。 */
export const GeoDataRow: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const running = useEngineStatus().phase === "running";
  const [busy, setBusy] = useState(false);
  const update = async () => {
    if (!isTauriRuntime()) {
      onToast("预览模式下不更新规则数据库");
      return;
    }
    setBusy(true);
    try {
      await api.updateGeoData();
      onToast("规则数据库已更新");
    } catch (e) {
      onToast(typeof e === "string" ? e : "规则数据库更新失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormRow
      title="规则数据库"
      subtitle={running ? "GeoIP / GeoSite 每 24 小时自动更新" : "开启代理后可更新 GeoIP / GeoSite"}
      icon={
        <IconTile tone="bg-teal-500">
          <Database className="h-[14px] w-[14px]" />
        </IconTile>
      }
    >
      <button
        type="button"
        disabled={!running || busy}
        onClick={() => void update()}
        className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[12.5px] font-medium text-zinc-200 disabled:opacity-40"
      >
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {busy ? "更新中" : "立即更新"}
      </button>
    </FormRow>
  );
};
