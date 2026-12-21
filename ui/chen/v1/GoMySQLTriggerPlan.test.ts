import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { ChenGoError } from "./api";
import type { GoProgramDefinition, GoProgramPlan, GoProgramRef } from "./api";
import { chenErrorText } from "~/chen/utils/errorMessages";
import * as identity from "./catalogIdentity";
import * as actions from "./programActions";
import * as workspace from "./workspace";
import source from "./GoObjectActionDialog.vue?raw";

const ref: GoProgramRef = { database: "ledger", schema: "ledger", kind: "trigger", name: "audit", table: "entries" };
const { descriptor } = parse(source);
const { outputText } = ts.transpileModule(compileScript(descriptor, { id: "mysql-trigger-preview" }).content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
});
const scopes: Vue.EffectScope[] = [];
afterEach(() => scopes.splice(0).forEach((scope) => scope.stop()));

function previewDialog(action: "create" | "drop", returnedRef = ref, failure?: ChenGoError) {
  const sql =
    action === "create"
      ? "CREATE TRIGGER `ledger`.`audit` BEFORE INSERT ON `ledger`.`entries` FOR EACH ROW BEGIN END"
      : "DROP TRIGGER `ledger`.`audit`";
  const plan: GoProgramPlan = {
    ref: returnedRef,
    action,
    plan_id: "mysql-trigger",
    execution_user: "local_user",
    sql,
    steps: [{ sql }],
    expires_at: new Date(Date.now() + 60000).toISOString(),
    manual: true,
    requires_implicit_commit: true,
    transaction_revision: 4
  };
  const api = {
    previewProgram: vi.fn(async () => {
      if (failure) throw failure;
      return plan;
    })
  };
  const applyPlan = vi.fn(() => true);
  const query = Vue.reactive({
    id: "tab",
    title: "trigger",
    kind: "query",
    console: { id: "own", database: "ledger", schema: "ledger", state: "ready", transaction: { revision: 4 } }
  });
  const intent = { action, consoleId: "own", ref: action === "create" ? { ...ref, name: "" } : ref };
  const props = Vue.reactive({
    api,
    applyPlan,
    queryLocked: () => false,
    intent,
    queries: [query],
    sourceCreate: action === "create",
    session: { state: "ready", dialect: "mysql" },
    restored: action === "create" ? { definition: sql, consoleId: "own" } : undefined
  });
  return { ...mountDialog(props), api, applyPlan, query, plan };
}

function mountDialog(props: Record<string, unknown>) {
  const emit = vi.fn();
  const modules: Record<string, unknown> = {
    vue: Vue,
    "./api": { ChenGoError },
    "~/chen/utils/errorMessages": { chenErrorText: (cause: Error) => cause.message },
    "./workspace": workspace,
    "./catalogIdentity": identity,
    "./programActions": actions
  };
  const translate = vi.fn((key: string, _params?: Record<string, string>) => key);
  const bindings = {
    ref: Vue.ref,
    computed: Vue.computed,
    watch: Vue.watch,
    onBeforeUnmount: Vue.onScopeDispose,
    require: (name: string) => modules[name] ?? {},
    useI18n: () => ({ t: translate })
  };
  const component = new Function(
    ...Object.keys(bindings),
    `const exports = {};\n${outputText}\nreturn exports.default;`
  )(...Object.values(bindings));
  const scope = Vue.effectScope();
  scopes.push(scope);
  const state = scope.run(() => component.setup(props, { emit, expose: vi.fn() }));
  return { state, emit, translate };
}

describe("table trigger plans for MySQL", () => {
  it.each(["create", "drop"] as const)(
    "requires an explicit confirmation before applying a manual %s plan",
    async (action) => {
      const h = previewDialog(action);
      if (action === "drop") await h.state.prepare();
      await vi.waitFor(() => expect(h.state.preview.value).toEqual(h.plan));
      const request = h.api.previewProgram.mock.calls[0];
      expect(request).toEqual([
        "own",
        expect.objectContaining({ ref: { ...ref, name: action === "create" ? "" : ref.name }, action })
      ]);
      h.state.apply();
      expect(h.applyPlan).not.toHaveBeenCalled();
      h.state.confirmCommit.value = true;
      h.state.apply();
      expect(h.applyPlan).toHaveBeenCalledOnce();
      expect(h.applyPlan).toHaveBeenCalledWith(
        h.query,
        h.plan,
        "own",
        action === "create" ? expect.objectContaining({ definition: h.plan.sql }) : undefined
      );
    }
  );
  it("cancels a source preview without writing and invalidates confirmation when the owning transaction changes", async () => {
    const h = previewDialog("create");
    await vi.waitFor(() => expect(h.state.preview.value).toBeTruthy());
    h.state.confirmCommit.value = true;
    h.query.console.transaction.revision++;
    expect(h.state.preview.value).toBeUndefined();
    expect(h.state.confirmCommit.value).toBe(false);
    h.state.close();
    expect(h.emit).toHaveBeenCalledWith("close");
    expect(h.applyPlan).not.toHaveBeenCalled();
  });
  it("keeps the original error and draft target when an authorized conflict identifies another parent", async () => {
    const found = { ...ref, table: "entries`old" };
    const cause = new ChenGoError("object_changed", "catalog conflict", 409, found);
    const h = previewDialog("create", ref, cause);
    await vi.waitFor(() => expect(h.state.error.value).toContain("catalog conflict"));
    expect(h.translate).toHaveBeenCalledWith("Chen.ProgramMySQLTriggerNameConflict", {
      trigger: "`ledger`.`audit`",
      table: "`ledger`.`entries``old`"
    });
    expect(h.state.currentRef.value).toEqual({ ...ref, name: "" });
    expect(h.state.conflict.value).toBeUndefined();
    expect(h.state.preview.value).toBeUndefined();
    expect(h.applyPlan).not.toHaveBeenCalled();
  });

  it("shows only the original error when there is no visible conflict in the requested database", async () => {
    const cause = new ChenGoError("object_changed", "catalog conflict", 409, {
      ...ref,
      schema: "another",
      database: "another"
    });
    const h = previewDialog("create", ref, cause);
    await vi.waitFor(() => expect(h.state.error.value).toBe("catalog conflict"));
    expect(h.translate).not.toHaveBeenCalledWith("Chen.ProgramMySQLTriggerNameConflict", expect.anything());
    expect(h.state.conflict.value).toBeUndefined();
    expect(h.applyPlan).not.toHaveBeenCalled();
  });

  it("rejects a plan for the same trigger name on a different parent table", async () => {
    const h = previewDialog("drop", { ...ref, table: "wrong" });
    await h.state.prepare();
    expect(h.state.error.value).toBe("Chen.ProgramDefinitionChanged");
    expect(h.state.preview.value).toBeUndefined();
    expect(h.applyPlan).not.toHaveBeenCalled();
  });
});

const routineRef = (kind: "function" | "procedure"): GoProgramRef => ({
  database: "ledger",
  schema: "ledger",
  name: "summary",
  kind
});

function commentDialog(
  kind: "function" | "procedure",
  actions = ["editComment"],
  definitionStatus: GoProgramDefinition["status"] = "complete"
) {
  const target = routineRef(kind);
  const sql = `ALTER ${kind.toUpperCase()} \`ledger\`.\`summary\` COMMENT 'updated'`;
  const plan = {
    ref: target,
    action: "edit",
    steps: [{ sql }],
    sql,
    expires_at: new Date(Date.now() + 60000).toISOString()
  };
  const detail = { ref: target, actions, properties: { routine_comment: "prior" } };
  const original = { ref: target, status: definitionStatus, version: "from-native-source", text: "original source" };
  const api = {
    previewProgram: vi.fn(async () => plan),
    consoleObjectDetail: vi.fn(async () => detail),
    consoleObjectDefinition: vi.fn(async () => original)
  };
  const transaction = Vue.reactive({ state: "idle", manual: false, revision: 2 });
  const applyPlan = vi.fn(() => true);
  const props = {
    api,
    applyPlan,
    commentOnly: true,
    queryLocked: () => false,
    intent: { action: "edit", ref: target, consoleId: "own" },
    queries: [
      {
        id: "active",
        kind: "query",
        console: { id: "own", database: "ledger", schema: "ledger", state: "ready", transaction }
      }
    ],
    session: { state: "ready", dialect: "mysql" }
  };
  return { ...mountDialog(props), target, transaction, api, applyPlan, plan };
}

describe.each(["function", "procedure"] as const)("native MySQL %s comments", (kind) => {
  it("previews only a structured comment on the same connection and preserves the unsaved draft on close", async () => {
    const h = commentDialog(kind);
    await vi.waitFor(() => expect(h.state.comment.value).toBe("prior"));
    h.state.comment.value = "updated";
    await h.state.prepare();
    expect(h.api.previewProgram).toHaveBeenCalledWith("own", {
      action: "edit",
      ref: h.target,
      baseline: "from-native-source",
      comment: "updated",
      oid: undefined
    });
    expect(h.state.preview.value.steps).toEqual(h.plan.steps);
    expect(h.state.targetPath.value).toBe("ledger / summary");
    h.state.close();
    expect(h.state.discard.value).toBe(true);
    expect(h.applyPlan).not.toHaveBeenCalled();
    h.state.comment.value = "prior";
    expect(h.state.unsaved.value).toBe(false);
  });

  it("accepts 65,535 UTF-8 bytes and refuses text the native dictionary would truncate or replace", async () => {
    const h = commentDialog(kind);
    await vi.waitFor(() => expect(h.state.comment.value).toBe("prior"));
    h.state.comment.value = "中".repeat(21845);
    expect(h.state.commentError.value).toBeUndefined();
    expect(h.state.valid.value).toBe(true);
    h.state.comment.value += "a";
    expect(h.state.commentError.value).toBe("Chen.Errors.mysql_routine_comment_too_long");
    await h.state.prepare();
    h.state.comment.value = "积分🎯";
    expect(h.state.commentError.value).toBe("Chen.Errors.mysql_routine_comment_encoding");
    await h.state.prepare();
    expect(h.api.previewProgram).not.toHaveBeenCalled();
  });

  it("disables preview in a manual transaction, on an empty replacement, or after authorisation is lost", async () => {
    const h = commentDialog(kind);
    await vi.waitFor(() => expect(h.state.comment.value).toBe("prior"));
    h.state.comment.value = "";
    expect(h.state.commentError.value).toBe(`Chen.Errors.mysql_${kind}_comment_clear_unsupported`);
    expect(h.state.valid.value).toBe(false);
    h.state.comment.value = "updated";
    h.transaction.manual = true;
    expect(h.state.commentNeedsAuto.value).toBe(true);
    await h.state.prepare();
    expect(h.api.previewProgram).not.toHaveBeenCalled();
    const denied = commentDialog(kind, ["edit"]);
    await vi.waitFor(() => expect(denied.state.error.value).toBe("Chen.ProgramMySQLRoutineCommentUnavailable"));
    denied.state.comment.value = "updated";
    await denied.state.prepare();
    expect(denied.api.consoleObjectDefinition).not.toHaveBeenCalled();
    expect(denied.api.previewProgram).not.toHaveBeenCalled();
    const restricted = commentDialog(kind, ["editComment"], "restricted");
    await vi.waitFor(() => expect(restricted.state.error.value).toBe("Chen.ProgramDefinitionUnavailable"));
    restricted.state.comment.value = "updated";
    expect(restricted.state.valid.value).toBe(false);
  });
});

describe("object page delete preview and cancellation", () => {
  it("preserves new-routine draft paths and equal PostgreSQL database and schema names", () => {
    const ref = routineRef("procedure");
    const props = { api: {}, queries: [], queryLocked: () => false, session: { state: "ready", dialect: "mysql" } };
    const draft = mountDialog({
      ...props,
      intent: { ref: { ...ref, name: "" }, consoleId: "own", action: "create" },
      sourceCreate: true
    });
    expect(draft.state.targetPath.value).toBe("ledger / ledger");
    const pg = mountDialog({
      ...props,
      session: { ...props.session, dialect: "postgresql" },
      intent: { ref, consoleId: "own", action: "drop" }
    });
    expect(pg.state.targetPath.value).toBe("ledger / ledger / summary");
  });
  it("retains the PostgreSQL dependency code and native diagnostic when RESTRICT refuses deletion", () => {
    const message = "cannot drop function summary(integer) because a view depends on it";
    const translated = chenErrorText({ code: "2BP01", message }, (key) => key);
    expect(translated.split("\n")).toEqual([
      "Chen.Errors.database_dependent_objects",
      `Chen.Errors.original_detail (2BP01): ${message}`
    ]);
    const masked = chenErrorText(
      { code: "2BP01", message: "Database diagnostic details are hidden by the data masking policy" },
      (key) => key
    );
    expect(masked.split("\n")).toEqual([
      "Chen.Errors.database_dependent_objects (2BP01)",
      "Chen.Errors.diagnostic_hidden"
    ]);
  });
  const objects = [
    ["postgresql", "function"],
    ["postgresql", "procedure"],
    ["postgresql", "trigger"],
    ["mysql", "function"],
    ["mysql", "procedure"]
  ] as const;
  it.each(objects)("keeps the exact %s %s version and cancels without sending a delete", async (dialect, kind) => {
    const target: GoProgramRef = {
      database: "ledger",
      schema: dialect === "mysql" ? "ledger" : "public",
      kind,
      name: "audit",
      ...(kind === "trigger"
        ? { table: "entries" }
        : dialect === "postgresql"
          ? { input_types: [{ schema: "pg_catalog", name: "int4" }] }
          : {})
    };
    const oid = dialect === "postgresql" ? 5432 : undefined;
    const sql =
      dialect === "mysql"
        ? `DROP ${kind.toUpperCase()} \`ledger\`.\`audit\``
        : kind === "trigger"
          ? 'DROP TRIGGER "audit" ON "public"."entries" RESTRICT'
          : `DROP ${kind.toUpperCase()} "public"."audit"("pg_catalog"."int4") RESTRICT`;
    const plan = {
      action: "drop",
      ref: target,
      sql,
      steps: [{ sql }],
      requires_implicit_commit: dialect === "mysql",
      expires_at: new Date(Date.now() + 60000).toISOString()
    };
    const api = { previewProgram: vi.fn(async () => plan) };
    const applyPlan = vi.fn();
    const h = mountDialog({
      api,
      applyPlan,
      queryLocked: () => false,
      session: { state: "ready", dialect },
      intent: { action: "drop", ref: target, oid, baseline: "observed", consoleId: "own" },
      queries: [{ id: "tab", kind: "query", console: { id: "own", database: "ledger", state: "ready" } }]
    });
    await h.state.prepare();
    expect(api.previewProgram).toHaveBeenCalledWith("own", { action: "drop", ref: target, oid, baseline: "observed" });
    expect(h.state.preview.value.steps[0].sql).toBe(sql);
    expect(h.state.targetPath.value).toBe(
      dialect === "mysql"
        ? "ledger / audit"
        : kind === "trigger"
          ? "ledger / public / entries / audit"
          : "ledger / public / audit"
    );
    if (dialect === "mysql") h.state.apply();
    h.state.close();
    expect(h.emit).toHaveBeenCalledWith("close");
    expect(applyPlan).not.toHaveBeenCalled();
  });
});
