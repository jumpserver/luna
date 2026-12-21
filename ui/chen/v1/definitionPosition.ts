export interface DraftLocation {
  sql: string;
  position: number;
}

// PostgreSQL counts Unicode code points from one; Monaco counts UTF-16 units from zero.
export function definitionOffset(sql: string, location?: DraftLocation) {
  if (!location || location.sql !== sql || !Number.isSafeInteger(location.position) || location.position < 1)
    return undefined;
  let remaining = location.position - 1;
  let offset = 0;
  for (const character of sql) {
    if (!remaining) break;
    offset += character.length;
    remaining--;
  }
  return remaining ? undefined : offset;
}

// Select a complete identifier only when the server offset points to its first character.
// A position in other syntax remains a caret, without inferring text from the diagnostic.
export function definitionSelection(sql: string, location?: DraftLocation) {
  const start = definitionOffset(sql, location);
  if (start === undefined) return undefined;
  const target = sql.slice(start);
  const atBoundary = !/[\p{L}\p{M}\p{N}_$"]$/u.test(sql.slice(0, start));
  const identifier = atBoundary ? /^(?:"(?:[^"\r\n]|"")*"|[\p{L}_][\p{L}\p{M}\p{N}_$]*)/u.exec(target)?.[0] : undefined;
  return { start, end: start + (identifier?.length || 0) };
}
