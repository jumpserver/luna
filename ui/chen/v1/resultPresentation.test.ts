import { describe, expect, it } from "vitest";
import type { GoExecution } from "./api";
import { additionalRunOutcome, objectGridVisible, runStatusKey, isMySQLFunctionReturn, programResultTitle, programSideEffectsMessage } from "./resultPresentation";

function failedProcedureCall(): GoExecution & {
  transaction: NonNullable<GoExecution["transaction"]>;
  object_plan: NonNullable<GoExecution["object_plan"]>;
} {
  return {
    id: "execution",
    console_id: "console",
    status: "failed",
    error: { code: "2D000", message: "invalid transaction termination" },
    transaction: { supported: true, manual: true, state: "idle", revision: 4, outcome: "rolled_back" },
    object_plan: {
      plan_id: "plan",
      action: "invoke",
      ref: { database: "qa", schema: "public", name: "test_procedure", kind: "procedure" },
      outcome: "rolled_back",
      steps: [{ status: "failed" }],
      side_effects_possible: true
    },
    result_ids: [],
    statement_results: [],
    audit_status: "recorded"
  };
}

describe("object execution result ownership", () => {
  it("distinguishes an acknowledged server timeout, a user cancellation and an unknown outcome", () => {
    expect(runStatusKey("canceled", "query_timeout")).toBe("RightPanel.AIStatusTimeout");
    expect(runStatusKey("canceled", "query_canceled")).toBe("Chen.GoV1Status_canceled");
    expect(runStatusKey("unknown", "query_timeout")).toBe("Chen.GoV1Status_unknown");
  });
  it("shows one status for equivalent outcomes and keeps distinct durability information", () => {
    expect(additionalRunOutcome("failed", "failed")).toBeUndefined();
    expect(additionalRunOutcome("succeeded", "completed")).toBeUndefined();
    expect(additionalRunOutcome("succeeded", "staged")).toBe("staged");
    expect(additionalRunOutcome("failed", "rolled_back")).toBe("rolled_back");
    expect(additionalRunOutcome("unknown", "unknown")).toBe("unknown");
  });
  it("keeps old rows out of a failed object definition, while ordinary queries keep their pinned grid", () => {
    const execution = failedProcedureCall();
    execution.object_plan.action = "edit";
    execution.error = { code: "42703", message: 'column "unknown" does not exist' };
    expect(objectGridVisible(true, execution, undefined, "old-with-19")).toBe(false);
    expect(objectGridVisible(false, execution, undefined, "old-with-19")).toBe(true);
    expect(objectGridVisible(true, { ...execution, status: "succeeded", result_ids: ["new"] }, undefined, "old-with-19")).toBe(false);
    expect(objectGridVisible(true, { ...execution, status: "succeeded", result_ids: ["new"] }, undefined, "new")).toBe(true);
    expect(objectGridVisible(true, null, "current-plan", "old-with-19")).toBe(false);
  });
  it("retains the driver's side-effect warning for PostgreSQL auto-mode 22P02", () => {
    const execution = failedProcedureCall();
    execution.object_plan.ref.kind = "function";
    execution.object_plan.outcome = "failed";
    execution.transaction.manual = false;
    execution.error = { code: "22P02", message: 'invalid input syntax for integer: "abc"' };
    expect(programSideEffectsMessage(execution, "postgresql")).toBe("Chen.ProgramSideEffects");
  });
});

describe("scalar result heading for MySQL", () => {
  it("requires the exact function, execution role, loaded result ID and one returned column", () => {
    const base = failedProcedureCall();
    const ref = { ...base.object_plan.ref, kind: "function" as const };
    const execution: GoExecution = {
      ...base,
      object_plan: { ...base.object_plan, ref },
      statement_results: [{ result_id: "scalar", result_role: "function_return" }]
    };
    const column = { name: "`qa`.`score`(?)", data_type: "int" };
    const rows = {
      id: "scalar",
      source_sql: "SELECT qa.score(?)",
      columns: [column],
      rows: [[null]],
      offset: 0,
      total_rows: 1,
      truncated: false
    };
    expect(isMySQLFunctionReturn(ref, execution, rows)).toBe(true);
    expect(isMySQLFunctionReturn(undefined, execution, rows)).toBe(false);
    expect(isMySQLFunctionReturn({ ...ref, name: "other" }, execution, rows)).toBe(false);
    expect(isMySQLFunctionReturn(ref, { ...execution, object_plan: base.object_plan }, rows)).toBe(false);
    expect(isMySQLFunctionReturn(ref, { ...execution, object_plan: undefined }, rows)).toBe(false);
    expect(
      isMySQLFunctionReturn(
        ref,
        { ...execution, statement_results: [{ result_id: "scalar", result_role: "output_parameters" }] },
        rows
      )
    ).toBe(false);
    expect(isMySQLFunctionReturn(ref, execution, { ...rows, id: "another" })).toBe(false);
    expect(isMySQLFunctionReturn(ref, execution, { ...rows, columns: [column, column] })).toBe(false);
    expect(rows.columns[0]?.name).toBe("`qa`.`score`(?)");
    expect(rows.rows).toEqual([[null]]);
  });
});

describe("procedure result tabs for MySQL", () => {
  it("numbers only multiple business result sets within this call, including empty sets, and keeps output parameters separate", () => {
    const execution = failedProcedureCall();
    execution.statement_results = [
      { result_id: "one", result_role: "business_result" },
      { result_id: "empty", result_role: "business_result" },
      { result_id: "out", result_role: "output_parameters" }
    ];
    const t = (key: string) => key.replace("Chen.ProgramResult.", "");
    const title = (id: string) => programResultTitle(execution, id, "", t, true);
    expect([title("empty"), title("one"), title("out")]).toEqual([
      "business_result 2",
      "business_result 1",
      "output_parameters"
    ]);
    expect(programResultTitle(execution, "one", "", t, false)).toBe("business_result");
    expect(programResultTitle({ ...execution, object_plan: undefined }, "one", "", t, true)).toBe("business_result");
    for (const plan of [
      { ...execution.object_plan, action: "readDefinition" as const },
      { ...execution.object_plan, ref: { ...execution.object_plan.ref, kind: "function" as const } }
    ]) {
      expect(programResultTitle({ ...execution, object_plan: plan }, "one", "", t, true)).toBe("business_result");
    }
    execution.statement_results.shift();
    expect(title("empty")).toBe("business_result");
  });
});

describe("programSideEffectsMessage", () => {
  const generic = "Chen.ProgramSideEffects";
  const outsideTransaction = "Chen.ProgramNonTransactionalEffects";

  it("keeps the warning about nontransactional effects after PostgreSQL confirms rollback", () => {
    const execution = failedProcedureCall();
    execution.error = { code: "2D000", message: "事务终止无效" };
    expect(programSideEffectsMessage(execution, "postgresql")).toBe(outsideTransaction);
    execution.object_plan.steps[0]!.durability = "rolled_back";
    expect(programSideEffectsMessage(execution, "postgresql")).toBe(outsideTransaction);
    expect(programSideEffectsMessage(execution, "mysql")).toBe(generic);
  });

  it("retains the database warning for a lost connection or an unconfirmed rollback", () => {
    const execution = failedProcedureCall();
    expect(programSideEffectsMessage({ ...execution, status: "unknown" }, "postgresql")).toBe(generic);
    expect(programSideEffectsMessage({ ...execution, error: { code: "08006", message: "" } }, "postgresql")).toBe(
      generic
    );
    expect(programSideEffectsMessage({ ...execution, transaction: undefined }, "postgresql")).toBe(generic);
    execution.transaction.outcome = "unknown";
    expect(programSideEffectsMessage(execution, "postgresql")).toBe(generic);
  });

  it("retains the database warning for a prior commit or a step with possible lasting changes", () => {
    const execution = failedProcedureCall();
    execution.transaction.prior_committed = true;
    expect(programSideEffectsMessage(execution, "postgresql")).toBe(generic);
    execution.transaction.prior_committed = false;
    for (const durability of ["committed", "session", "unknown", "pending"]) {
      execution.object_plan.steps = [{ status: "failed", durability }];
      expect(programSideEffectsMessage(execution, "postgresql")).toBe(generic);
    }
    execution.object_plan.steps = [{ status: "succeeded", durability: "committed" }, { status: "failed" }];
    expect(programSideEffectsMessage(execution, "postgresql")).toBe(generic);
  });

  it("does not add a warning when the server reports no possible side effects", () => {
    const execution = failedProcedureCall();
    execution.object_plan.side_effects_possible = false;
    expect(programSideEffectsMessage(execution, "postgresql")).toBeUndefined();
    expect(programSideEffectsMessage(null, "postgresql")).toBeUndefined();
  });
});
