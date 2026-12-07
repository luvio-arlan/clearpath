export function startPendingJob(jobs: Map<string, symbol>, key: string) {
  if (jobs.has(key)) return null;
  const token = Symbol();
  jobs.set(key, token);
  const current = () => jobs.get(key) === token;
  return {
    current,
    finish: () => current() && jobs.delete(key),
  };
}
