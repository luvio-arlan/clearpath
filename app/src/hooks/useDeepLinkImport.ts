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
    // Drain serially. A late startup response must not replace a newer link.
    let pendingRead = Promise.resolve();
    const drain = () => {
      pendingRead = pendingRead
        .then(() => (alive ? api.takeDeepLinkImport() : null))
        .then((req) => {
          if (alive && req) setPending(req);
        })
        .catch(reportError("deeplink.take"));
    };
    const unlisten = subscribeEvent<null>("cockpit://deep-link-import", drain);
    void unlisten.catch(reportError("deeplink.listen")).then(drain);
    return () => {
      alive = false;
      void unlisten.then((fn) => fn()).catch(reportError("deeplink.unlisten"));
    };
  }, []);
  const clear = useCallback(() => setPending(null), []);
  return { pending, clear };
}
