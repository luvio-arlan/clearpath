import { useEffect, useRef } from "react";
import { visibleInterval } from "../lib/visibility";

/** 隐藏时撤销定时器。恢复后只补一次错过的轮询，并从该次重新计时。 */
export function useVisibleInterval(fn: () => void, ms: number | null) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (ms == null) return;
    return visibleInterval(() => fnRef.current(), ms);
  }, [ms]);
}
