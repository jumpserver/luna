import type { ChenGoApi, GoExecution, GoProgramDetail, GoProgramPlan, GoRows } from "./api";
import { executionActive, reconcileExecution } from "./api";
import type { ProgramInvokeDraft } from "./programInvocation";
import { copyInvokeDraft, invocationInputs, invocationSQL } from "./programInvocation";
import { programSideEffectsMessage, transactionNoticeKey } from "./resultPresentation";
import type { QueryWorkspaceTab } from "./workspace";
import { markRaw } from "vue";
import { firstPageSize } from "./workspace";

export interface ProgramRunSet {
  id: string;
  titleKey: string;
  ordinal?: number;
  page?: GoRows;
  error?: string;
}
export interface ProgramRunRecord {
  key: string;
  source: "invoke" | "query";
  sourceKey: string;
  consoleId: string;
  target: string;
  dialect: string;
  startedAt: string;
  finishedAt?: string;
  manual: boolean;
  transactionState?: string;
  auditStatus?: GoExecution["audit_status"];
  driverAffected?: string[];
  sql: string;
  planId?: string;
  executionId?: string;
  status: GoExecution["status"];
  error?: { code?: string; message: string };
  draft?: ProgramInvokeDraft;
  argumentLabels?: string[];
  steps: { sql: string; status?: string; durability?: string; affected?: string }[];
  sets: ProgramRunSet[];
  parametersKey?: string;
  scalar?: boolean;
  outcome?: string;
  transactionNotice?: string;
  priorCommitted?: boolean;
  effectsNotice?: string;
  revision?: number;
  affected?: string[];
  policy?: boolean;
  truncated?: boolean;
}

interface RunOrigin { requestId: string; dialect: string; target: string; sql: string; bound?: boolean }
function newRecord(query: QueryWorkspaceTab, origin: RunOrigin, source: ProgramRunRecord["source"]) {
  const console = query.console;
  if (!console) return;
  query.runs ??= [];
  const existing = query.runs.find((run) => run.key === origin.requestId);
  if (existing) return existing;
  const sourceKey = source === "invoke" ? "Chen.RunSourceInvoke" :
    origin.bound ? "Chen.RunSourceBoundQuery" : "Chen.RunSourceIndependentQuery";
  query.runs.unshift({
    key: origin.requestId, source, sourceKey, consoleId: console.id, target: origin.target, dialect: origin.dialect,
    sql: origin.sql, startedAt: new Date().toISOString(), manual: !!console.transaction?.manual,
    transactionState: console.transaction?.state, status: "queued", steps: [], sets: []
  });
  if (query.runs.length > 50) query.runs.pop();
  return query.runs[0];
}

// A plan or a pin owns its own content. Query snapshots share the results pane, never the navigation strip.
export function queryResultSnapshot(query: QueryWorkspaceTab, records: ProgramRunRecord[], selectedResultId: string) {
  if (query.kind !== "query" || typeof query.resultPane === "number") return;
  if (query.resultPane !== "results") {
    const key = query.resultPane.slice("snapshot:".length);
    return records.find((record) => record.key === key);
  }
  if (query.pinnedResults.some((pin) => pin.id === query.pinnedResultId)) return;
  const latest = records[0];
  if (!latest) return;
  const rows = query.rows;
  const owner = query.resultExecution;
  const sameConsole = query.console?.state === "ready" && owner?.console_id === query.console.id;
  // A history snapshot must not cover the live grid's retry control or its partial results.
  if (
    query.resultLoadError && query.resultLoadError.execution.id === query.execution?.id &&
    query.resultLoadError.execution.console_id === query.console?.id
  ) return;
  if (
    latest.executionId &&
    latest.consoleId === query.console?.id &&
    latest.executionId === query.execution?.id &&
    sameConsole && owner?.id === latest.executionId && latest.status === "failed"
  )
    return;
  if (
    sameConsole && selectedResultId && !owner?.object_plan &&
    (selectedResultId === rows?.id || (rows?.id === query.resultId && query.replacedResultIds?.includes(selectedResultId)))
  ) return;
  if (latest.status !== "succeeded" || latest.consoleId !== query.console?.id) return latest;
  // Refresh and database paging replace a live page without creating a new
  // SQL history entry. Keep the grid (including its save/retry notices) in
  // front until the user explicitly opens a snapshot or submits new SQL.
  if (
    sameConsole && rows && rows.id === query.resultId && !owner?.object_plan &&
    query.execution?.console_id === query.console?.id
  ) {
    const source = query.executionQueryPage?.source_result_id || query.executionBrowse?.source_result_id ||
      query.executionRefresh?.viewId;
    if (latest.sets.some((set) => set.id === source || query.replacedResultIds?.includes(set.id))) return;
    if (
      owner?.id === latest.executionId &&
      (query.executionEditPlan || query.executionTransaction?.action || query.execution?.edit)
    ) return;
  }
  const ownRows = sameConsole && owner?.id === latest.executionId && latest.sets.some((set) => set.id === rows?.id);
  if (!ownRows) return latest;
  // Explaining a different SQL statement preserves the cached, editable rows of the previous query.
  if (query.executionPlanNumber === undefined && query.execution?.id !== latest.executionId) return latest;
}

export function beginQueryRun(query: QueryWorkspaceTab, origin: RunOrigin) {
  return newRecord(query, origin, "query");
}
export function scalarInvocation(detail: GoProgramDetail, dialect: string) {
  if (detail.ref.kind !== "function") return false;
  if (dialect === "mysql") return true;
  return dialect === "postgresql" && detail.properties.returns_set === false &&
    ["b", "d", "e", "r", "m"].includes(String(detail.properties.return_type_kind)) &&
    !(detail.parameters || []).some((p) => ["OUT", "INOUT", "TABLE"].includes(p.mode));
}
export function beginInvocationRun(query: QueryWorkspaceTab, requestId: string, dialect: string, detail: GoProgramDetail, draft: ProgramInvokeDraft, plan?: GoProgramPlan) {
  const record = newRecord(query, {
    requestId, dialect, target: [detail.ref.schema, detail.ref.name].join("."), sql: plan?.sql || invocationSQL(detail, draft, dialect)
  }, "invoke");
  if (!record) return;
  record.scalar = scalarInvocation(detail, dialect);
  record.draft = copyInvokeDraft(draft);
  record.parametersKey = draft.signature;
  record.argumentLabels = invocationInputs(detail).map((p) => p.name || `$${p.position}`);
  record.planId = plan?.plan_id;
  record.steps = plan?.steps.map((s) => ({ sql: s.sql })) || [];
  return record;
}

export function runForExecution(query: QueryWorkspaceTab, value: GoExecution, requestId?: string) {
  return query.runs?.find((r) => r.consoleId === value.console_id && (
    r.executionId === value.id || (requestId && r.key === requestId) ||
    (value.object_plan?.plan_id && value.object_plan.plan_id === r.planId)
  ));
}

// The archive and the live view consume the same protected rows. Only the
// in-flight read can own a larger batch than the 50-row history snapshot.
const firstReads = new WeakMap<ProgramRunSet, { read?: Promise<GoRows>; signal: AbortSignal }>();

// Edits and transaction commands may have no SQL history entry. Keep only
// unresolved receipts on their originating tab until final audit or unlock.
const pendingReceipts = new WeakMap<QueryWorkspaceTab, { consoleId: string; byId: Map<string, GoExecution> }>();
export function trackRunReceipt(query: QueryWorkspaceTab, execution: GoExecution, paused: boolean) {
  if (query.closed || query.console?.id !== execution.console_id) return;
  let pending = pendingReceipts.get(query);
  if (pending && pending.consoleId !== execution.console_id) {
    pendingReceipts.delete(query);
    pending = undefined;
  }
  if (executionActive(execution) || (execution.audit_status !== "pending" && !paused)) {
    pending?.byId.delete(execution.id);
    if (pending?.byId.size === 0) pendingReceipts.delete(query);
    return;
  }
  if (!pending) {
    pending = { consoleId: execution.console_id, byId: new Map() };
    pendingReceipts.set(query, pending);
  }
  pending.byId.set(execution.id, execution);
}
export function pendingRunReceipts(query: QueryWorkspaceTab) {
  const pending = pendingReceipts.get(query);
  return pending && pending.consoleId === query.console?.id ? [...pending.byId.values()] : [];
}
export function matchesPendingReceipt(query: QueryWorkspaceTab, value: GoExecution) {
  const previous = pendingReceipts.get(query)?.byId.get(value.id);
  return previous && previous.console_id === value.console_id && query.console?.id === value.console_id &&
    (!previous.request_id || !value.request_id || previous.request_id === value.request_id) &&
    previous.edit?.plan_id === value.edit?.plan_id && reconcileExecution(previous, value) === value;
}

// Reads can outlive both the grid and the bounded history. Defer a retirement
// until the last reader settles, then check the live views and pins again.
interface ResultRead {
  count: number;
  retire?: () => void;
}
const resultReads = new WeakMap<ChenGoApi, Map<string, ResultRead>>();
export function beginResultRead(api: ChenGoApi, id: string) {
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
export function retireResults(
  api: ChenGoApi,
  queries: { readonly value: QueryWorkspaceTab[] },
  consoleId: string,
  ids: (string | undefined)[]
) {
  if (!ids.length) return;
  const active = queries.value.filter((item) => !item.closed && item.console?.id === consoleId);
  // Closing the console releases all of its results on the server.
  if (!active.some((item) => item.console?.state === "ready")) return;
  const retained = new Set(active.flatMap((item) => [
    item.rows?.id,
    item.cachedResult?.id,
    ...item.resultTabs.map((tab) => tab.id),
    ...(item.resultLoadError?.execution.result_ids || []),
    ...pendingRunReceipts(item).flatMap((receipt) => receipt.result_ids)
  ]));
  for (const id of new Set(ids)) {
    if (!id || retained.has(id)) continue;
    const read = resultReads.get(api)?.get(id);
    if (read) read.retire = () => retireResults(api, queries, consoleId, [id]);
    else void api.releaseResult(id).catch(() => {});
  }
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
function runSet(query: QueryWorkspaceTab, executionId: string, id: string) {
  const run = query.runs?.find((item) => item.executionId === executionId && item.consoleId === query.console?.id);
  return run?.sets.find((item) => item.id === id);
}
export function sharedFirstRead(query: QueryWorkspaceTab, executionId: string, id: string) {
  const set = runSet(query, executionId, id);
  if (!set) return;
  const pending = firstReads.get(set);
  if (pending && !pending.signal.aborted) return pending.read ?? set.page;
}
export function restoreRunPage(query: QueryWorkspaceTab, executionId: string, page: GoRows) {
  const set = runSet(query, executionId, page.id);
  if (set?.error && !page.offset) {
    set.page = firstRows(page, 50);
    delete set.error;
  }
}

// Archive a bounded page from the result cache on its original session. No SQL is resubmitted.
export async function updateRunRecord(
  query: QueryWorkspaceTab,
  run: ProgramRunRecord,
  execution: GoExecution,
  api: ChenGoApi,
  signal: AbortSignal,
  errorText: (cause: unknown) => string,
  firstPage?: GoRows
) {
  if (query.console?.id !== run.consoleId || execution.console_id !== run.consoleId) return;
  trackRunReceipt(query, execution, signal.aborted);
  run.executionId = execution.id;
  run.status = execution.status;
  run.auditStatus = execution.audit_status;
  run.finishedAt = execution.finished_at;
  run.error = execution.error && { ...execution.error };
  run.transactionNotice = transactionNoticeKey(execution);
  run.priorCommitted = execution.transaction?.prior_committed;
  run.effectsNotice = programSideEffectsMessage(execution, run.dialect === 'postgresql' ? 'postgresql' : 'mysql');
  if (execution.transaction) {
    run.transactionState = execution.transaction.state;
    run.revision = execution.transaction.revision;
  }
  run.policy = execution.status !== 'succeeded' && (!!execution.confirmation || !!execution.review ||
    ["command_review_required", "command_warning_confirmation_required", "implicit_commit_confirmation_required"].includes(execution.error?.code || ""));
  const counts = execution.statement_results.flatMap((s) => s.rows_affected === undefined ? [] : [s.rows_affected]);
  run.affected = counts;
  run.driverAffected = undefined;
  if (execution.object_plan) {
    run.outcome = execution.object_plan.outcome;
    run.truncated = execution.object_plan.results_truncated;
    execution.object_plan.steps.forEach((step, i) => {
      const item = run.steps[i];
      if (item) {
        item.status = step.status;
        item.durability = step.durability;
        item.affected = undefined;
      }
    });
    const steps = execution.object_plan.steps;
    if (execution.object_plan.action === "invoke" && run.dialect === "mysql" &&
        steps.some((step) => step.durability === "session") && counts.length) {
      // The driver reports counts in statement order, without a step ID. Attribute only an exact match.
      const commands = steps.flatMap((step, i) => step.status === "succeeded" && !step.result_role ? [i] : []);
      run.affected = [];
      if (commands.length === counts.length && commands.every((i) => run.steps[i])) {
        commands.forEach((step, i) => {
          if (steps[step]!.durability === "session") run.steps[step]!.affected = counts[i];
          else run.affected!.push(counts[i]!);
        });
      } else {
        run.driverAffected = counts;
      }
    }
  }
  if (execution.status !== "succeeded" || execution.audit_status !== "recorded" || signal.aborted) return;
  const rows = execution.statement_results.filter((s) => s.result_id);
  const business = rows.filter((s) => s.result_role === "business_result");
  const ids = execution.result_ids;
  const pending = ids.filter((id) => {
    const set = run.sets.find((s) => s.id === id);
    if (!set) return true;
    const pending = firstReads.get(set);
    return !set.page && !set.error && (!pending?.read || pending.signal.aborted);
  });
  for (const id of pending) {
    if (run.sets.some((s) => s.id === id)) continue;
    const statement = rows.find((s) => s.result_id === id);
    const titleKey = statement?.result_role ? `Chen.ProgramResult.${statement.result_role}` : "Chen.GoV1Result";
    run.sets.push({
      id,
      titleKey,
      ordinal:
        business.length > 1 && statement?.result_role === "business_result"
          ? business.indexOf(statement) + 1
          : !statement?.result_role && ids.length > 1
            ? ids.indexOf(id) + 1
            : undefined
    });
  }
  if (!pending.length) return;
  // Lock can abort a secondary history page after another result is live.
  // Resume just the unfinished pages on the same console after unlock.
  const suspended = () => {
    if (!query.closed && run.executionId === execution.id && run.auditStatus === "recorded")
      trackRunReceipt(query, execution, true);
  };
  signal.addEventListener("abort", suspended, { once: true });
  await Promise.all(pending.map(async (id) => {
    const set = run.sets.find((s) => s.id === id);
    if (!set) return;
    const endRead = beginResultRead(api, id);
    try {
      const limit = id === ids[0] || query.kind === "console" ? firstPageSize(query) : 50;
      const read = firstPage?.id === id ? undefined : api.rows(id, 0, limit, signal);
      firstReads.set(set, { read, signal });
      const page = read ? await read : firstPage!;
      if (
        signal.aborted ||
        query.closed ||
        query.console?.id !== run.consoleId ||
        query.console.state !== "ready" ||
        run.executionId !== execution.id ||
        run.auditStatus !== "recorded"
      ) return;
      if (page.id !== id || page.offset !== 0) throw new Error("invalid_request");
      markRaw(page.rows);
      set.page = firstRows(page, 50);
    } catch (cause) {
      if (!signal.aborted && !query.closed && query.console?.id === run.consoleId) set.error = errorText(cause);
    } finally {
      const pendingRead = firstReads.get(set);
      if (pendingRead?.signal === signal) delete pendingRead.read;
      endRead();
    }
  })).finally(() => signal.removeEventListener("abort", suspended));
}

export function locateInvocationArgument(run: ProgramRunRecord) {
  if (run.error?.code !== "22P02" || !run.draft) return -1;
  const indexes = run.draft.arguments.flatMap((a, i) =>
    a.mode === "value" && a.value && run.error!.message.includes(`"${a.value}"`) ? [i] : []
  );
  return indexes.length === 1 ? indexes[0]! : -1;
}
