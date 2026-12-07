export function withNodeResult<T>(
  results: Map<string, T>, nodeId: string, value: T, initial = false, timestamp?: (result: T) => number,
) {
  const prior = results.get(nodeId);
  if (prior !== undefined && (initial || (timestamp && timestamp(prior) > timestamp(value)))) return results;
  return new Map(results).set(nodeId, value);
}
