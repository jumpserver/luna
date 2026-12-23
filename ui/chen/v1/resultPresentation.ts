import type { GoExecution, GoProgramRef, GoRows, GoSession } from "./api";
import { sameProgramRef } from "./catalogIdentity";

export function runTime(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString([], { hourCycle: "h23" });
}

export function runStatusKey(status: GoExecution["status"], errorCode?: string) {
  if (status === "canceled" && errorCode === "query_timeout") return "RightPanel.AIStatusTimeout";
  return `Chen.GoV1Status_${status}`;
}

export function additionalRunOutcome(status: GoExecution["status"], outcome?: string) {
  if ((status === "failed" && outcome === "failed") || (status === "succeeded" && outcome === "completed")) return;
  return outcome;
}

// Other workspace views keep their pinned grids. An object action can show only its own returned rows.
export function objectGridVisible(
  resultsOnly: boolean | undefined, execution: GoExecution | null, pendingPlan: string | undefined, loadedId?: string
) {
  if (!resultsOnly) return true;
  if (pendingPlan) return false;
  if (!execution?.object_plan) return true;
  return execution.status === "succeeded" && !!loadedId && execution.result_ids.includes(loadedId);
}

export function transactionNoticeKey(execution?: GoExecution | null) {
  const outcome = execution?.transaction?.outcome;
  if (!outcome) return;
  if (outcome === "rolled_back") return execution?.status === "succeeded" ? "Chen.Transaction.RolledBack" : "Chen.Transaction.AutoRolledBack";
  if (outcome === "unknown") return "Chen.Transaction.OutcomeUnknown";
  if (outcome === "implicit_commit") return execution?.status === "succeeded" ? "Chen.Transaction.ImplicitCommitted" : "Chen.Transaction.ImplicitFailed";
  return "Chen.Transaction.Committed";
}

export function isMySQLFunctionReturn(
  editorRef: GoProgramRef | undefined,
  execution: GoExecution | null,
  rows: GoRows | null
) {
  if (editorRef?.kind !== "function" || !execution?.object_plan || rows?.columns.length !== 1) return false;
  const plan = execution.object_plan;
  return (
    plan.action === "invoke" &&
    sameProgramRef(editorRef, plan.ref) &&
    execution.statement_results.some(
      (statement) => statement.result_id === rows.id && statement.result_role === "function_return"
    )
  );
}

export function programSideEffectsMessage(execution: GoExecution | null, dialect: GoSession["dialect"]) {
  const plan = execution?.object_plan;
  if (!execution || !plan?.side_effects_possible) return undefined;

  const tx = execution.transaction;
  const step = plan.steps[0];
  // A failed CALL inside this PostgreSQL transaction could not commit its table changes.
  // Sequence increments and effects outside the transaction are still possible.
  const confirmedRollback =
    dialect === "postgresql" &&
    execution.status === "failed" &&
    execution.error?.code === "2D000" &&
    plan.action === "invoke" &&
    plan.ref.kind === "procedure" &&
    plan.outcome === "rolled_back" &&
    tx?.manual === true &&
    tx.state === "idle" &&
    tx.outcome === "rolled_back" &&
    !tx.prior_committed &&
    plan.steps.length === 1 &&
    step?.status === "failed" &&
    (step.durability === undefined || step.durability === "rolled_back");
  return confirmedRollback ? "Chen.ProgramNonTransactionalEffects" : "Chen.ProgramSideEffects";
}

export function programResultTitle(
  execution: GoExecution,
  id: string,
  sql: string,
  translate: (key: string) => string,
  mysqlProcedureEditor = false
) {
  const statements = execution.statement_results;
  const role = statements.find((result) => result.result_id === id)?.result_role;
  if (!role) return queryResultTitle(sql);
  const title = translate(`Chen.ProgramResult.${role}`);
  const plan = execution.object_plan;
  if (!mysqlProcedureEditor || plan?.action !== "invoke" || plan.ref.kind !== "procedure" || role !== "business_result")
    return title;
  const sets = statements.filter((result) => result.result_id && result.result_role === role);
  return sets.length > 1 ? `${title} ${sets.findIndex((result) => result.result_id === id) + 1}` : title;
}

// Presentation only: execution boundaries and source SQL always come from the server.
// Prefer a table name only when the statement has one unambiguous FROM source.
export function queryResultTitle(sql: string) {
  const identifier =
    '(?:"(?:[^"\\r\\n]|"")*"|`(?:[^`\\r\\n]|``)*`|\\[(?:[^\\]\\r\\n]|\\]\\])*\\]|[\\p{L}_][\\p{L}\\p{N}_$]*)';
  const tokens =
    sql.match(
      new RegExp(
        `--[^\\r\\n]*|/\\*[\\s\\S]*?\\*/|'(?:[^']|'')*'|(?<dollar>\\$[a-z_][\\w$]*\\$|\\$\\$)[\\s\\S]*?\\k<dollar>|${identifier}|[^\\s]`,
        "gu"
      )
    ) || [];
  const words = tokens.filter((token) => !token.startsWith("--") && !token.startsWith("/*"));
  const keyword = (token: string | undefined) => (token && /^[a-z]+$/i.test(token) ? token.toUpperCase() : "");
  const from = words.findIndex((token) => keyword(token) === "FROM");
  const unambiguous =
    keyword(words[0]) === "SELECT" &&
    from > 0 &&
    words.filter((token) => keyword(token) === "SELECT").length === 1 &&
    words.filter((token) => keyword(token) === "FROM").length === 1 &&
    !words.some((token) => ["JOIN", "UNION", "INTERSECT", "EXCEPT"].includes(keyword(token) || ""));
  if (unambiguous) {
    const namePattern = new RegExp(`^${identifier}$`, "u");
    let end = from + 1;
    let name = words[end];
    if (name && namePattern.test(name) && !["ONLY", "LATERAL", "UNNEST"].includes(keyword(name) || "")) {
      while (words[end + 1] === "." && words[end + 2] && namePattern.test(words[end + 2]!)) {
        end += 2;
        name = words[end]!;
      }
      const rest = words.slice(end + 1);
      const boundary = rest.findIndex((token) =>
        ["WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "OFFSET", "FETCH", "FOR", ";"].includes(keyword(token) || token)
      );
      const sourceTail = boundary < 0 ? rest : rest.slice(0, boundary);
      if (!sourceTail.some((token) => [",", "("].includes(token))) {
        const quoted = name[0];
        return quoted === '"' || quoted === "`"
          ? name.slice(1, -1).replaceAll(quoted + quoted, quoted)
          : quoted === "["
            ? name.slice(1, -1).replaceAll("]]", "]")
            : name;
      }
    }
  }
  const compact = sql.replace(/\s+/g, " ").trim();
  return compact.length > 64 ? `${compact.slice(0, 63)}…` : compact || "SQL";
}
