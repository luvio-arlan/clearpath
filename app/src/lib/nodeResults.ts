/** Events and command replies can arrive either side of an active-node change. */
export function withNodeResult<T>(results: Map<string, T>, nodeId: string, value: T, initial = false) {
  if (initial && results.has(nodeId)) return results;
  return new Map(results).set(nodeId, value);
}
