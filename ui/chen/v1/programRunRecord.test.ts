import { describe, expect, it, vi } from "vitest";
import { acceptQueryExecution, createQueryTab, openQueryPlan } from "./workspace";
import { beginInvocationRun, beginQueryRun, locateInvocationArgument, queryResultSnapshot, runForExecution, scalarInvocation, updateRunRecord } from "./programRunRecord";
import { invocationSQL, missingInvocationValue, newInvokeDraft } from "./programInvocation";
import type { ChenGoApi, GoExecution, GoProgramDetail, GoProgramPlan, GoRows } from "./api";

const proc: GoProgramDetail = {
  ref: { database: "db", schema: "db", name: "score", kind: "procedure" },
  properties: {}, actions: ["invoke"], parameters: ["IN", "OUT", "INOUT"].map((mode, i) => ({
    mode, data_type: "INT", name: ["threshold", "hits", "score"][i], position: i + 1
  }))
};
const form = () => {
  const draft = newInvokeDraft(proc, "mysql");
  draft.arguments[0]!.value = "19";
  draft.arguments[1]!.value = "5";
  return draft;
};
function tab() {
  const query = createQueryTab("scores", { database: "db", schema: "db" });
  query.console = { id: "original", state: "ready", database: "db", schema: "db" };
  return query;
}
function plan(): GoProgramPlan {
  return { action: "invoke", ref: proc.ref, plan_id: "p", steps: [{ sql: "SET ..." }, { sql: "CALL ..." }, { sql: "SELECT ..." }],
    sql: "CALL ...", manual: false, transaction_revision: 1, expires_at: "2099-01-01T00:00:00Z" };
}
function execution(): GoExecution {
  return { id: "e", status: "succeeded", console_id: "original", audit_status: "recorded", result_ids: ["empty", "sum", "out"],
    statement_results: ["business_result", "business_result", "output_parameters"].map((result_role, i) => ({ result_id: ["empty", "sum", "out"][i], result_role })),
    object_plan: { action: "invoke", ref: proc.ref, plan_id: "p", outcome: "completed", steps: [{ status: "succeeded" }, { status: "succeeded" }, { status: "succeeded" }] } };
}
function result(id: string, rows: unknown[][]): GoRows {
  return { id, columns: [{ name: "score", data_type: "INT" }], rows, offset: 0, total_rows: rows.length, truncated: false };
}
describe.each([false, true])("result navigation (bound=%s)", (bound) => {
  it("selects EXPLAIN B after SELECT A, then returns to A's own grid or explicitly selected history", () => {
    const query = tab();
    const record = beginQueryRun(query, { requestId: "request-a", target: "db", sql: "SELECT 'A'", dialect: "mysql", bound })!;
    const execA: GoExecution = { id: "select-a", console_id: "original", status: "succeeded", audit_status: "recorded",
      result_ids: ["rows-a"], statement_results: [{ result_id: "rows-a" }] };
    const rowsA = result("rows-a", [["A"]]);
    Object.assign(record, { executionId: execA.id, status: "succeeded", sets: [{ id: rowsA.id, titleKey: "Chen.GoV1Result", page: rowsA }] });
    Object.assign(query, { execution: execA, rows: rowsA, resultId: rowsA.id, resultExecution: execA });
    expect(queryResultSnapshot(query, query.runs!, "")).toBeUndefined();

    const number = openQueryPlan(query, "SELECT 'B'");
    query.execution = { ...execA, id: "explain-b", result_ids: [], statement_results: [] };
    query.executionPlanNumber = number;
    expect(query.resultPane).toBe(number);
    expect(query.planRuns.find((run) => run.number === query.resultPane)?.sql).toBe("SELECT 'B'");
    expect(queryResultSnapshot(query, query.runs!, "")).toBeUndefined();

    query.resultPane = "results";
    expect(queryResultSnapshot(query, query.runs!, "")).toBeUndefined();
    expect(query.rows).toBe(rowsA);
    query.resultPane = `snapshot:${record.key}`;
    expect(queryResultSnapshot(query, query.runs!, "")).toBe(record);
    query.resultPane = number;
    expect(queryResultSnapshot(query, query.runs!, "")).toBeUndefined();
    expect(query.runs).toHaveLength(1);

    query.resultPane = "results";
    query.execution = { ...execA, id: "select-c", status: "failed", result_ids: [], statement_results: [] };
    query.executionPlanNumber = undefined;
    const failure = beginQueryRun(query, { requestId: "request-c", target: "db", sql: "SELECT c", dialect: "mysql", bound })!;
    failure.status = "failed";
    failure.executionId = query.execution.id;
    expect(queryResultSnapshot(query, query.runs!, "")).toBe(failure);
    expect(queryResultSnapshot(query, query.runs!, rowsA.id)).toBeUndefined();
    query.console!.id = "replacement";
    expect(queryResultSnapshot(query, query.runs!, rowsA.id)).toBe(failure);
    query.resultPane = `snapshot:${record.key}`;
    expect(queryResultSnapshot(query, query.runs!, "")?.consoleId).toBe("original");
  });
});

describe("execution plan history", () => {
  it("keeps accepted plan receipts on their owning workspace, including updates while the pane is closed", () => {
    const query = tab();
    const reply: GoExecution = {
      id: "explain-1", console_id: "original", status: "succeeded", audit_status: "pending",
      result_ids: [], statement_results: [],
      plan: { request_id: "plan-1", mode: "ESTIMATED", dialect: "mysql", database: "db", schema: "db" }
    };
    query.executionSql = "SELECT 7";
    expect(acceptQueryExecution(query, reply)).toBe(true);
    expect(acceptQueryExecution(query, { ...reply, audit_status: "recorded" })).toBe(true);
    expect(query.sqlHistory).toHaveLength(1);
    expect(query.sqlHistory![0]).toMatchObject({ execution: { id: reply.id, audit_status: "recorded" }, sql: "SELECT 7" });
    expect(acceptQueryExecution(query, { ...reply, console_id: "other" })).toBe(false);
    for (let i = 2; i <= 51; i++) {
      query.execution = null;
      query.executionSql = "SELECT " + i;
      acceptQueryExecution(query, { ...reply, id: "explain-" + i });
    }
    expect(query.sqlHistory).toHaveLength(50);
    expect(query.sqlHistory![0]!.sql).toBe("SELECT 51");
    expect(query.sqlHistory!.at(-1)!.sql).toBe("SELECT 2");
    query.execution = null;
    acceptQueryExecution(query, { ...reply, id: "ordinary", plan: undefined });
    expect(query.sqlHistory).toHaveLength(50);
    expect(query.sqlHistory![0]!.execution.id).toBe("explain-51");
  });
});

describe("bound execution records", () => {
  it("archives all business and OUT sets under one logical action and never reruns SQL for a snapshot", async () => {
    const query = tab();
    const draft = form();
    const record = beginInvocationRun(query, "request", "mysql", proc, draft, plan())!;
    draft.arguments[0]!.value = "99";
    const event = execution();
    expect(record.draft!.arguments[0]!.value).toBe("19");
    expect(runForExecution(query, event)).toBe(record);
    const rows = vi.fn(async (id: string) => result(id, id === "empty" ? [] : [[5]]));
    const api = { rows } as unknown as ChenGoApi;
    await Promise.all([1, 2].map(() => updateRunRecord(query, record, event, api, new AbortController().signal, String)));
    expect(query.runs).toHaveLength(1);
    expect(rows).toHaveBeenCalledTimes(3);
    expect(record.sets.map(({ titleKey, ordinal }) => [titleKey, ordinal])).toEqual([
      ["Chen.ProgramResult.business_result", 1], ["Chen.ProgramResult.business_result", 2], ["Chen.ProgramResult.output_parameters", undefined]
    ]);
    expect(record.sets[0]!.page).toEqual(result("empty", []));
    expect(record.steps.map((s) => s.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    query.console!.id = "new-session";
    await updateRunRecord(query, record, { ...event, status: "failed" }, api, new AbortController().signal, String);
    expect(record.status).toBe("succeeded");
    expect(record.consoleId).toBe("original");
  });
  it("attributes native MySQL SET counts to driver steps, preserving the real result and audit receipt", async () => {
    const query = tab();
    const body = plan();
    body.steps.push({ sql: "SET @out = NULL" });
    const run = beginInvocationRun(query, "call", "mysql", proc, form(), body)!;
    const response = execution();
    response.object_plan!.steps = [
      { status: "succeeded", durability: "session" }, { status: "succeeded", result_role: "business_result" },
      { status: "succeeded", result_role: "output_parameters" }, { status: "succeeded", durability: "session" }
    ];
    response.statement_results = [{ rows_affected: "0" }, ...response.statement_results, { rows_affected: "0" }];
    const api = { rows: vi.fn(async (id: string) => result(id, [[55]])) } as unknown as ChenGoApi;
    await updateRunRecord(query, run, response, api, new AbortController().signal, String);
    expect(run.affected).toEqual([]);
    expect(run.steps.map((s) => s.affected)).toEqual(["0", undefined, undefined, "0"]);
    expect(run.sets[2]!.page?.rows).toEqual([[55]]);
    expect(run.auditStatus).toBe("recorded");
    response.statement_results.push({ rows_affected: "17" });
    response.audit_status = "failed";
    await updateRunRecord(query, run, response, api, new AbortController().signal, String);
    expect(run.driverAffected).toEqual(["0", "0", "17"]);
    expect(run.auditStatus).toBe("failed");
  });
  it("keeps a failed attempt separate, preserves the previous grid, and locates only an identifiable argument", async () => {
    const query = tab();
    const before = beginInvocationRun(query, "first", "postgresql", proc, form())!;
    before.sets = [{ id: "prior", titleKey: "Chen.GoV1Result", page: result("prior", [[19]]) }];
    const draft = form();
    draft.arguments[0]!.value = "abc";
    const failure = beginInvocationRun(query, "second", "postgresql", proc, draft)!;
    const event = { ...execution(), status: "failed" as const, error: { code: "22P02", message: 'invalid input syntax for integer: "abc"' } };
    await updateRunRecord(query, failure, event, {} as ChenGoApi, new AbortController().signal, String);
    expect(query.runs!.map((r) => r.key)).toEqual(["second", "first"]);
    expect(failure.sets).toEqual([]);
    expect(before.sets[0]?.page?.rows).toEqual([[19]]);
    expect(locateInvocationArgument(failure)).toBe(0);
    failure.error = { code: "MYSQL_1142", message: "SELECT command denied" };
    expect(locateInvocationArgument(failure)).toBe(-1);
  });
  it("labels independent and bound query origins from their actual owning entry", () => {
    const query = tab();
    const origin = { target: "db", sql: "SELECT 1", dialect: "mysql" };
    const bound = beginQueryRun(query, { ...origin, bound: true, requestId: "b" });
    const independent = beginQueryRun(query, { ...origin, requestId: "i" });
    expect(bound?.sourceKey).toBe("Chen.RunSourceBoundQuery");
    expect(independent?.sourceKey).toBe("Chen.RunSourceIndependentQuery");
    expect(runForExecution(query, { ...execution(), console_id: "other" }, "b")).toBeUndefined();
  });
});

describe("local invocation SQL", () => {
  it("labels actual PostgreSQL and MySQL scalar returns while preserving set, composite and named OUT columns", () => {
    const fn: GoProgramDetail = { ...proc, ref: { ...proc.ref, kind: "function" }, parameters: [],
      properties: { returns_set: false, return_type_kind: "b" } };
    expect(scalarInvocation(fn, "postgresql")).toBe(true);
    expect(scalarInvocation(fn, "mysql")).toBe(true);
    expect(scalarInvocation({ ...fn, properties: { ...fn.properties, returns_set: true } }, "postgresql")).toBe(false);
    expect(scalarInvocation({ ...fn, properties: { ...fn.properties, return_type_kind: "c" } }, "postgresql")).toBe(false);
    expect(scalarInvocation({ ...fn, parameters: proc.parameters }, "postgresql")).toBe(false);
    expect(scalarInvocation(proc, "mysql")).toBe(false);
  });
  it("quotes a qualified target and describes native MySQL OUT/INOUT without making OUT editable", () => {
    const draft = form();
    const target = { ...proc, ref: { ...proc.ref, name: "s`core" } };
    expect(draft.arguments).toHaveLength(2);
    expect(invocationSQL(target, draft, "mysql")).toBe("SET @out_2 = NULL, @inout_3 = 5;\nCALL `db`.`s``core`(19, @out_2, @inout_3);\nSELECT @out_2 AS `hits`, @inout_3 AS `score`;");
    draft.arguments[0]!.value = " ";
    expect(missingInvocationValue(target, draft)).toBe(0);
    draft.arguments[0]!.value = "abc";
    expect(missingInvocationValue(target, draft)).toBe(-1);
  });
  it("distinguishes omitted defaults, NULL, empty text and SQL delimiters in a live PostgreSQL preview", () => {
    const detail: GoProgramDetail = { ...proc, ref: { ...proc.ref, schema: "public", kind: "function" },
      parameters: [{ mode: "IN", name: "note", position: 1, data_type: "text", type: { schema: "pg_catalog", name: "text" }, has_default: true }] };
    const draft = newInvokeDraft(detail, "postgresql");
    expect(invocationSQL(detail, draft, "postgresql")).toBe('SELECT * FROM "public"."score"();');
    draft.arguments[0] = { mode: "null" };
    expect(invocationSQL(detail, draft, "postgresql")).toContain('NULL::"pg_catalog"."text"');
    draft.arguments[0] = { mode: "value", value: "" };
    expect(missingInvocationValue(detail, draft)).toBe(-1);
    expect(invocationSQL(detail, draft, "postgresql")).toContain("''::");
    draft.arguments[0]!.value = "a'\\b";
    expect(invocationSQL(detail, draft, "postgresql")).toContain("E'a''\\\\b'");
  });
});
