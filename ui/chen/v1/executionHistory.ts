export function recordExecution<T>(history: readonly T[], entry: T, id: (item: T) => string): T[] {
  const index = history.findIndex((item) => id(item) === id(entry));
  if (index < 0) return [entry, ...history].slice(0, 50);
  const updated = history.slice();
  updated[index] = entry;
  return updated;
}
