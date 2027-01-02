import { useCallback, useEffect, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import type { DeepLinkImport } from "../types/engine";
import { reportError } from "../lib/report";

/** clash:// / clearpath:// install-config 链接：冷启动取暂存、运行中听事件，交给导入窗口由用户确认。 */
export function useDeepLinkImport() {
  const [pending, setPending] = useState<DeepLinkImport | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    let received = false;
    const unlisten = subscribeEvent<DeepLinkImport>("cockpit://deep-link-import", (req) => {
      if (!alive) return;
      received = true;
      setPending(req);
      void api.takeDeepLinkImport().catch(reportError("deeplink.take"));
    });
    // Register first so a link arriving during window creation cannot fall between take and listen.
    void unlisten
      .catch(reportError("deeplink.listen"))
      .then(() => (alive && !received ? api.takeDeepLinkImport() : null))
      .then((req) => alive && !received && req && setPending(req))
      .catch(reportError("deeplink.take"));
    return () => {
      alive = false;
      void unlisten.then((fn) => fn()).catch(reportError("deeplink.unlisten"));
    };
  }, []);
  const clear = useCallback(() => setPending(null), []);
  return { pending, clear };
}
