/** 一次只采纳一轮结果。失效后，上一轮的 finally 也不能解锁新请求。 */
export function requestGate() {
  let active: symbol | null = null;
  return {
    start(replace = false) {
      if (active && !replace) return null;
      const id = Symbol();
      active = id;
      return {
        current: () => active === id,
        finish() {
          if (active === id) active = null;
        },
      };
    },
    invalidate() {
      active = null;
    },
  };
}
