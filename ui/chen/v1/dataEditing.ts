import type { GoEditChange, GoEditMetadata, GoEditPlan, GoExecution, GoRows } from "./api";
import { executionActive } from "./api";

export const GO_EDIT_LIMIT = 500;
export const GO_EDIT_MAX_BYTES = 2 * 1024 * 1024;
export function editPayloadBytes(changes: GoEditChange[], source: "grid" | "csv") {
  return new TextEncoder().encode(JSON.stringify({ changes, source })).length;
}
export interface EditCell {
  row: number;
  column: number;
  value: string | null;
}
export interface GoEditDraft {
  metadata: GoEditMetadata | null;
  pendingInputs: number;
  changes: Record<string, GoEditChange>;
  inserts: { id: string; values: Record<string, string | null> }[];
  plan: GoEditPlan | null;
  source: "grid" | "csv";
  busy: boolean;
  refreshRequired: boolean;
  refreshError?: string;
  transactionStale?: NonNullable<GoExecution["transaction"]>["outcome"];
  saveError?: GoExecution["error"];
  status: "" | "committed" | "staged" | "rolled_back" | "unknown";
}
export function createEditDraft(): GoEditDraft {
  return {
    metadata: null,
    pendingInputs: 0,
    changes: {},
    inserts: [],
    plan: null,
    source: "grid",
    busy: false,
    refreshRequired: false,
    status: ""
  };
}
export function editChanges(draft: GoEditDraft): GoEditChange[] {
  return [
    ...Object.values(draft.changes),
    ...draft.inserts.map(({ values }) => ({ op: "insert" as const, values: { ...values } }))
  ];
}
export function editDirty(draft: GoEditDraft) {
  return draft.pendingInputs > 0 || hasStagedEdits(draft);
}
export function hasStagedEdits(draft: GoEditDraft) {
  return !!Object.keys(draft.changes).length || !!draft.inserts.length;
}
export function editRowRef(draft: GoEditDraft, rows: GoRows, index: number) {
  return draft.metadata?.supported && draft.metadata.version === rows.id
    ? draft.metadata.row_refs[index + rows.offset - (draft.metadata.offset || 0)]
    : undefined;
}

// The server limits /edit to 1000 references. Continuous scrolling may have
// loaded many more rows. Fetch only segments touched by the current action.
export function editRange(rows: GoRows, indexes: number[], metadata: GoEditMetadata | null) {
  const missing = indexes.find((i) => i >= 0 && i < rows.rows.length && !metadata?.row_refs[i]);
  if (missing === undefined && metadata) return;
  let start = Math.floor((missing ?? 0) / 1000) * 1000;
  const end = Math.min(start + 1000, rows.rows.length);
  while (start < end && metadata?.row_refs[start]) start++;
  return { offset: rows.offset + start, limit: Math.max(1, end - start) };
}

export function mergeEditRange(
  rows: GoRows,
  previous: GoEditMetadata | null,
  next: GoEditMetadata,
  offset: number,
  limit: number
): GoEditMetadata | null {
  if (next.version !== rows.id || (next.offset ?? 0) !== offset) return null;
  if (!next.supported) return previous ? null : { ...next, offset: rows.offset };
  if (
    next.row_refs.length !== Math.min(limit, rows.rows.length) ||
    next.row_refs.some((ref) => !ref) ||
    next.columns.length !== rows.columns.length ||
    next.columns.some((column, index) => column.index !== index || column.name !== rows.columns[index]?.name) ||
    (previous &&
      (previous.version !== next.version ||
        previous.offset !== rows.offset ||
        previous.schema !== next.schema ||
        previous.table !== next.table ||
        previous.mode !== next.mode ||
        JSON.stringify(previous.columns) !== JSON.stringify(next.columns)))
  )
    return null;
  const refs = previous?.row_refs.slice() ?? [];
  for (const [i, ref] of next.row_refs.entries()) {
    const index = offset - rows.offset + i;
    if (refs[index] && refs[index] !== ref) return null;
    refs[index] = ref;
  }
  return { ...next, offset: rows.offset, row_refs: refs };
}
export function editDraftRows(draft: GoEditDraft, rows: GoRows): GoRows {
  // Loading edit metadata must not rebuild unchanged results and reload the grid.
  if (!hasStagedEdits(draft)) return rows;
  return {
    ...rows,
    rows: [
      ...rows.rows.map((row, index) => {
        const ref = editRowRef(draft, rows, index);
        const values = ref && draft.changes[ref]?.values;
        return values ? row.map((value, column) => (values[column] === undefined ? value : values[column])) : row;
      }),
      // Reading missing keys tracks newly staged values; undefined alone means DEFAULT.
      ...draft.inserts.map(({ values }) => rows.columns.map((_, index) => values[index]))
    ]
  };
}
// Keep a fill atomic: a rejected cell or an oversized request must leave the previous draft intact.
export function stageEditCells(draft: GoEditDraft, rows: GoRows, cells: EditCell[]) {
  const next: GoEditDraft = {
    ...draft,
    changes: Object.fromEntries(
      Object.entries(draft.changes).map(([ref, change]) => [
        ref,
        change.values ? { ...change, values: { ...change.values } } : change
      ])
    ),
    inserts: draft.inserts.map((item) => ({ ...item, values: { ...item.values } }))
  };
  let length = 0;
  for (const { row, column, value } of cells) {
    length += value?.length || 0;
    if (length > GO_EDIT_MAX_BYTES) return "size";
    if (!stageEditCell(next, rows, row, column, value, false)) return false;
  }
  // The same fill can restore a previous edit and free up a row in the batch.
  const changes = editChanges(next);
  if (changes.length > GO_EDIT_LIMIT) return false;
  if (editPayloadBytes(changes, next.source) > GO_EDIT_MAX_BYTES) return "size";
  Object.assign(draft, next);
  return true;
}
export function stageEditCell(
  draft: GoEditDraft,
  rows: GoRows,
  rowIndex: number,
  columnIndex: number,
  value: string | null,
  checkLimit = true
) {
  const column = draft.metadata?.columns.find((item) => item.index === columnIndex);
  const insertion = draft.inserts[rowIndex - rows.rows.length];
  if (
    !draft.metadata?.supported ||
    draft.metadata.version !== rows.id ||
    !column ||
    draft.refreshRequired ||
    (value === null && !column.nullable)
  )
    return false;
  if (insertion) {
    if (!column.insertable) return false;
    insertion.values[columnIndex] = value;
  } else {
    if (draft.source === "csv") return false;
    const ref = editRowRef(draft, rows, rowIndex);
    if (!column.editable || !ref || draft.changes[ref]?.op === "delete") return false;
    const original = rows.rows[rowIndex]?.[columnIndex];
    const equivalent = value === null ? original == null : original != null && String(original) === value;
    const change = draft.changes[ref] || { op: "update" as const, row_ref: ref, values: {} };
    if (equivalent) delete change.values![columnIndex];
    else change.values![columnIndex] = value;
    if (!Object.keys(change.values!).length) delete draft.changes[ref];
    else {
      if (checkLimit && !draft.changes[ref] && editChanges(draft).length >= GO_EDIT_LIMIT) return false;
      draft.changes[ref] = change;
    }
  }
  draft.plan = null;
  draft.status = "";
  draft.saveError = undefined;
  return true;
}
export function stageDeleteRows(draft: GoEditDraft, rows: GoRows, indexes: number[]) {
  // Query results whose source is a proven single table may delete rows too.
  if (!draft.metadata?.supported || draft.metadata.version !== rows.id || draft.refreshRequired) return false;
  if (draft.source === "csv" && indexes.some((index) => index < rows.rows.length)) return false;
  const next = { ...draft.changes };
  for (const index of indexes) {
    if (index >= rows.rows.length) continue;
    const ref = editRowRef(draft, rows, index);
    if (!ref) return false;
    next[ref] = { op: "delete", row_ref: ref };
  }
  const inserts = draft.inserts.filter((_, index) => !indexes.includes(index + rows.rows.length));
  if (Object.keys(next).length + inserts.length > GO_EDIT_LIMIT) return false;
  draft.changes = next;
  draft.inserts = inserts;
  if (!Object.keys(next).length && !inserts.length) draft.source = "grid";
  draft.plan = null;
  return true;
}
export function clearEditDraft(draft: GoEditDraft) {
  draft.changes = {};
  draft.inserts = [];
  draft.plan = null;
  draft.source = "grid";
}
export function acceptEditExecution(draft: GoEditDraft, execution: GoExecution) {
  const result = execution.edit;
  if (!result || result.plan_id !== draft.plan?.plan_id || result.outcome === "pending" || executionActive(execution))
    return;
  draft.status = result.outcome;
  draft.saveError = execution.error;
  draft.refreshRequired ||= result.refresh_required || result.outcome === "unknown";
  if (result.changes_applied) clearEditDraft(draft);
}
