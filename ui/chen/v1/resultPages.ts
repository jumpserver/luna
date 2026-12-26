import type { ChenGoApi, GoRows } from "./api";
import { markRaw } from "vue";

type ResultCache = Pick<ChenGoApi, "rows">;

// Reads can outlive both the grid and the bounded history. Defer a retirement
// until the last reader settles, then check the live views and pins again.
interface ResultRead {
  count: number;
  retire?: () => void;
}
const resultReads = new WeakMap<ResultCache, Map<string, ResultRead>>();
export function beginResultRead(api: ResultCache, id: string) {
  const reads = resultReads.get(api) ?? new Map<string, ResultRead>();
  resultReads.set(api, reads);
  const read: ResultRead = reads.get(id) ?? { count: 0 };
  reads.set(id, read);
  read.count++;
  return () => {
    if (--read.count) return;
    reads.delete(id);
    read.retire?.();
  };
}

export function releaseResultWhenIdle(api: ChenGoApi, id: string, canRelease: () => boolean) {
  const release = () => {
    if (canRelease()) void api.releaseResult(id).catch(() => {});
  };
  const read = resultReads.get(api)?.get(id);
  if (read) read.retire = release;
  else release();
}

export function firstRows(page: GoRows, limit: number): GoRows {
  if (page.rows.length <= limit) return page;
  const cursor = page.cursor_source;
  return {
    ...page,
    rows: markRaw(page.rows.slice(0, limit)),
    next_offset: limit,
    ...(cursor && { cursor_source: { ...cursor, cells: cursor.cells.filter((cell) => cell.row < limit) } })
  };
}
