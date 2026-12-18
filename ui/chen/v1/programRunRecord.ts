import type { ChenGoApi, GoExecution, GoProgramDetail, GoProgramPlan, GoRows } from "./api";
import type { ProgramInvokeDraft } from "./programInvocation";
import { copyInvokeDraft, invocationInputs, invocationSQL } from "./programInvocation";
import { programSideEffectsMessage, transactionNoticeKey } from "./resultPresentation";
import type { QueryWorkspaceTab } from "./workspace";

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
  if (sameConsole && selectedResultId && selectedResultId === rows?.id && !owner?.object_plan) return;
  if (latest.status !== "succeeded" || latest.consoleId !== query.console?.id) return latest;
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

// Archive a bounded page from the result cache on its original session. No SQL is resubmitted.
export async function updateRunRecord(query: QueryWorkspaceTab, run: ProgramRunRecord, execution: GoExecution, api: ChenGoApi, signal: AbortSignal, errorText: (cause: unknown) => string) {
  if (query.console?.id !== run.consoleId || execution.console_id !== run.consoleId) return;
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
  if (execution.status !== "succeeded") return;
  const rows = execution.statement_results.filter((s) => s.result_id);
  const business = rows.filter((s) => s.result_role === "business_result");
  const ids = execution.result_ids;
  const pending = ids.filter((id) => !run.sets.some((s) => s.id === id));
  for (const id of pending) {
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
  await Promise.all(pending.map(async (id) => {
    const set = run.sets.find((s) => s.id === id);
    if (!set) return;
    try {
      const page = await api.rows(id, 0, 50, signal);
      if (!signal.aborted && query.console?.id === run.consoleId && page.id === id) set.page = page;
    } catch (cause) {
      if (!signal.aborted) set.error = errorText(cause);
    }
  }));
}

export function locateInvocationArgument(run: ProgramRunRecord) {
  if (run.error?.code !== "22P02" || !run.draft) return -1;
  const indexes = run.draft.arguments.flatMap((a, i) =>
    a.mode === "value" && a.value && run.error!.message.includes(`"${a.value}"`) ? [i] : []
  );
  return indexes.length === 1 ? indexes[0]! : -1;
}
