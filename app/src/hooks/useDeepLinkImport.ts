import { useCallback, useEffect, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import type { DeepLinkImport } from "../types/engine";

/** clash:// / clearpath:// install-config 链接：冷启动取暂存、运行中听事件，交给导入窗口由用户确认。 */
export function useDeepLinkImport() {
  const [pending, setPending] = useState<DeepLinkImport | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    void api.takeDeepLinkImport().then((req) => alive && req && setPending(req)).catch(() => {});
    const unlisten = subscribeEvent<DeepLinkImport>("cockpit://deep-link-import", (req) => {
      if (!alive) return;
      setPending(req);
      void api.takeDeepLinkImport().catch(() => {});
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);
  const clear = useCallback(() => setPending(null), []);
  return { pending, clear };
}
