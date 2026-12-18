import { describe, expect, it } from "vitest";
import type { GoProgramDetail } from "./api";
import { isPostgresRoutine, supportsMySQLRoutineEditor } from "./programActions";
import { newInvokeDraft, programInvokeRequest } from "./programInvocation";
import {
  createQueryTab,
  finishResultTransaction,
  mysqlRoutineTemplate,
  postgresRoutineTemplate,
  postgresTriggerTemplate,
  programEditorLocked,
  resultLoadingLocked
} from "./workspace";
import { objectKey, sameProgramRef } from "./catalogIdentity";

describe("native MySQL procedure editor", () => {
  it("requires the native procedure capability and creates qualified compound SQL", () => {
    const caps = { version: 2, collections: { routine: { actions: ["procedureSourceEditor"], kinds: ["procedure"] } } };
    expect(supportsMySQLRoutineEditor("mysql", "procedure", caps)).toBe(true);
    expect(supportsMySQLRoutineEditor("mysql", "procedure")).toBe(false);
    expect(supportsMySQLRoutineEditor("mariadb", "procedure", caps)).toBe(false);
    expect(supportsMySQLRoutineEditor("mysql", "function", caps)).toBe(false);
    expect(mysqlRoutineTemplate("procedure", "qa`db", "update x")).toBe(
      "CREATE PROCEDURE `qa``db`.`update x`()\nBEGIN\n\nEND;"
    );
  });

  it("binds inputs to the native ref and optional readable version without requiring source access for EXECUTE", () => {
    const detail: GoProgramDetail = {
      ref: { database: "qa", schema: "qa", name: "adjust", kind: "procedure" },
      actions: ["invoke", "sourceEditor"],
      properties: {},
      parameters: ["IN", "OUT", "INOUT"].map((mode, i) => ({
        position: i + 1,
        mode,
        data_type: "varchar(20)",
        collation: "utf8mb4_bin"
      }))
    };
    const draft = newInvokeDraft(detail);
    draft.arguments[0] = { mode: "null" };
    draft.arguments[1] = { mode: "value", value: "7" };
    const visible = programInvokeRequest(detail, draft, "native-fingerprint");
    expect(visible).toEqual({
      action: "invoke",
      ref: detail.ref,
      baseline: "native-fingerprint",
      arguments: draft.arguments
    });
    const restricted = programInvokeRequest(detail, draft);
    expect(restricted).not.toHaveProperty("baseline");
    expect(restricted).not.toHaveProperty("oid");
    expect(programInvokeRequest({ ...detail, actions: ["inspect"] }, draft)).toBeNull();
    expect(
      programInvokeRequest(
        { ...detail, parameters: detail.parameters!.map((p) => ({ ...p, collation: "utf8mb4_0900_ai_ci" })) },
        draft
      )
    ).toBeNull();
  });
});

describe("native MySQL function editor", () => {
  it("opens only advertised native functions and creates a qualified scalar definition", () => {
    const caps = { version: 2, collections: { routine: { actions: ["functionSourceEditor"], kinds: ["function"] } } };
    expect(supportsMySQLRoutineEditor("mysql", "function", caps)).toBe(true);
    expect(supportsMySQLRoutineEditor("mysql", "procedure", caps)).toBe(false);
    expect(supportsMySQLRoutineEditor("mariadb", "function", caps)).toBe(false);
    expect(supportsMySQLRoutineEditor("oceanbase-mysql", "function", caps)).toBe(false);
    expect(mysqlRoutineTemplate("function", "qa`db", "mixed Name")).toBe(
      "CREATE FUNCTION `qa``db`.`mixed Name`() RETURNS INTEGER\nDETERMINISTIC\nRETURN NULL;"
    );
  });

  it("keeps same-name functions and procedures separate and binds explicit NULL against the visible version", () => {
    const detail: GoProgramDetail = {
      ref: { database: "qa", schema: "qa", name: "score", kind: "function" },
      actions: ["sourceEditor", "invoke"],
      properties: { return_type: "int" },
      parameters: [{ name: "n", position: 1, mode: "IN", data_type: "int" }]
    };
    const draft = newInvokeDraft(detail);
    draft.arguments[0] = { mode: "null" };
    const procedure = { ...detail.ref, kind: "procedure" as const };
    expect(sameProgramRef(detail.ref, { ...detail.ref })).toBe(true);
    for (const ref of [
      procedure,
      { ...detail.ref, schema: "other" },
      { ...detail.ref, database: "other" },
      { ...detail.ref, name: "another" }
    ])
      expect(sameProgramRef(detail.ref, ref)).toBe(false);
    expect(programInvokeRequest({ ...detail, ref: procedure }, draft)).toBeNull();
    expect(programInvokeRequest(detail, draft, "visible")).toEqual({
      action: "invoke",
      ref: detail.ref,
      baseline: "visible",
      arguments: [{ mode: "null" }]
    });
    expect(programInvokeRequest(detail, draft)).not.toHaveProperty("baseline");
  });
});

describe("routine editor for PostgreSQL", () => {
  it("opens functions and procedures in their own PostgreSQL editor", () => {
    expect(isPostgresRoutine("postgresql", "function")).toBe(true);
    expect(isPostgresRoutine("postgresql", "procedure")).toBe(true);
    expect(isPostgresRoutine("postgresql", "trigger")).toBe(false);
    expect(isPostgresRoutine("mysql", "procedure")).toBe(false);
  });

  it("creates source with the selected kind and quoted schema and name", () => {
    expect(postgresRoutineTemplate("procedure", 'a"b', "mixed Case")).toContain(
      'CREATE PROCEDURE "a""b"."mixed Case"()\n'
    );
    expect(postgresRoutineTemplate("procedure", "public")).toContain('"public"."new_procedure"()\n');
    expect(postgresRoutineTemplate("function", "public")).toContain('"public"."new_function"() RETURNS void\n');
  });

  it("binds a trigger draft to a quoted parent table and keeps same-name triggers distinct", () => {
    const definition = postgresTriggerTemplate('App"Schema', "order details");
    expect(definition).toContain('ON "App""Schema"."order details"');
    expect(definition).toContain('EXECUTE FUNCTION "App""Schema"."trigger_function"()');
    const ref = { database: "db", schema: "public", table: "a", kind: "trigger" as const, name: "mark" };
    expect(objectKey({ ref, label: ref.name })).not.toEqual(
      objectKey({ ref: { ...ref, table: "b" }, label: ref.name })
    );
  });

  it("allows an object preview after rolling back a RETURNING result while the grid remains stale", () => {
    const query = createQueryTab("editor", { database: "db", schema: "public" });
    query.console = {
      id: "c",
      state: "ready",
      database: "db",
      schema: "public",
      transaction: { supported: true, manual: true, state: "idle", revision: 3 }
    };
    query.rows = {
      id: "result",
      source_sql: "INSERT INTO public.items DEFAULT VALUES RETURNING id",
      columns: [{ name: "id", data_type: "integer" }],
      rows: [[7]],
      total_rows: 1,
      offset: 0,
      truncated: false
    };
    finishResultTransaction(query, "rolled_back");
    expect(resultLoadingLocked(query)).toBe(true);
    expect(programEditorLocked(query)).toBe(false);
    expect(query.rows.rows).toEqual([[7]]);
    query.busy = true;
    expect(programEditorLocked(query)).toBe(true);
    query.busy = false;
    query.edit.inserts = [{ id: "unsaved", values: { id: "8" } }];
    expect(programEditorLocked(query)).toBe(true);
    query.edit.inserts = [];
    finishResultTransaction(query, "unknown");
    expect(programEditorLocked(query)).toBe(true);
  });

  it("sends IN and INOUT values in order while leaving OUT to PostgreSQL", () => {
    const type = { schema: "pg_catalog", name: "int4" };
    const detail: GoProgramDetail = {
      ref: { database: "db", schema: "public", name: "adjust", kind: "procedure", input_types: [type, type] },
      oid: 1001,
      properties: {},
      actions: ["invoke"],
      parameters: ["IN", "OUT", "INOUT"].map((mode, i) => ({ position: i + 1, mode, type, data_type: "integer" }))
    };
    const draft = newInvokeDraft(detail);
    expect(draft.arguments).toHaveLength(2);
    draft.arguments[0] = { mode: "null" };
    draft.arguments[1] = { mode: "value", value: "7" };
    expect(programInvokeRequest(detail, draft)).toEqual({
      action: "invoke",
      ref: detail.ref,
      oid: detail.oid,
      arguments: [{ mode: "null" }, { mode: "value", value: "7" }]
    });
    expect(programInvokeRequest({ ...detail, oid: 1002 }, draft)).toBeNull();
  });
});
