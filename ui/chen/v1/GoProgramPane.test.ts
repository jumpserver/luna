import { createReusableTemplate } from "@vueuse/core";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import type { GoProgramDefinition, GoProgramDetail, GoProgramRef } from "./api";
import * as identity from "./catalogIdentity";
import * as actions from "./programActions";
import * as invocation from "./programInvocation";
import source from "./GoProgramPane.vue?raw";

// Exercise the component's actual watcher while controlling when each console read finishes.
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: "routine-properties-test", inlineTemplate: false });
const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const component = new Function("require", "useToast", `const exports = {};\n${outputText}\nreturn exports.default;`)(
  (name: string) => {
    if (name === "vue") return { ...Vue, useId: () => "test-primary-pane", useTemplateRef: () => Vue.ref(null) };
    if (name === "vue-i18n") return { useI18n: () => ({ t: (key: string) => key, te: () => true }) };
    if (name === "@vueuse/core") return { createReusableTemplate, useElementSize: () => ({ height: Vue.ref(500) }) };
    if (name === "./usePaneResize") return { usePaneResize: () => ({}) };
    if (name === "./catalogIdentity") return identity;
    if (name === "./programActions") return actions;
    if (name === "./programInvocation") return invocation;
    if (name === "~/chen/utils/errorMessages") return { chenErrorText: () => "Read failed" };
    return {};
  },
  () => ({ add: vi.fn() })
);
const scopes: Vue.EffectScope[] = [];
afterEach(() => scopes.splice(0).forEach((scope) => scope.stop()));

function routine(name: string, kind: GoProgramRef["kind"] = "function"): GoProgramRef {
  return { database: "db", schema: "db", name, kind };
}
function createDefinition(ref: GoProgramRef, environment: Record<string, string>): GoProgramDefinition {
  return { ref, status: "complete", source: "SHOW CREATE", version: "version", text: "definition", environment };
}
function createDetail(ref: GoProgramRef, properties: GoProgramDetail["properties"]): GoProgramDetail {
  return { ref, properties, actions: [] };
}
function pane(
  target: GoProgramRef,
  readDefinition: () => Promise<GoProgramDefinition>,
  readDetail: () => Promise<GoProgramDetail>,
  dialect = "mysql",
  createState?: "draft"
) {
  const api = { consoleObjectDefinition: vi.fn(readDefinition), consoleObjectDetail: vi.fn(readDetail) };
  const props = Vue.reactive({
    api,
    dialect,
    object: { ref: target, label: target.name },
    sessionId: "session",
    consoleId: "own-console",
    ready: true,
    query: {},
    createState,
    source: { baseline: null as GoProgramDefinition | null, draft: "" },
    revision: 1,
    section: "properties"
  });
  const scope = Vue.effectScope();
  scopes.push(scope);
  const emit = vi.fn();
  const state = scope.run(() => component.setup(props, { emit, expose: vi.fn() }));
  return { api, props, state, emit };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("routine input panel lifetime", () => {
  it("prepares a rerun with a copy of the selected record's parameters instead of the latest inputs", async () => {
    const target = routine("points");
    const detail = { ...createDetail(target, {}), actions: ["invoke"],
      parameters: [{ name: "amount", mode: "IN", position: 1, data_type: "INT" }] };
    const { props, state, emit } = pane(target, async () => createDefinition(target, {}), async () => detail);
    await settle();
    const draft = invocation.newInvokeDraft(detail);
    draft.arguments[0]!.value = "7";
    const latest = invocation.copyInvokeDraft(draft);
    latest.arguments[0]!.value = "42";
    const earlier = { key: "first", source: "invoke", draft, parametersKey: draft.signature };
    const inputs = Object.assign(props, { invokeAllowed: true, invokeDraft: latest });
    props.query = { runs: [{ ...earlier, key: "latest", draft: latest }, earlier] };
    emit.mockImplementation((event, value) => {
      if (event === "invokeDraft") inputs.invokeDraft = value;
    });
    const prepare = vi.fn(() => invocation.programInvokeRequest(detail, inputs.invokeDraft));
    state.invokePanel.value = { prepare };
    state.showSnapshot(earlier);
    await state.rerun();
    expect(prepare).toHaveReturnedWith(expect.objectContaining({ arguments: [{ mode: "value", value: "7" }] }));
    inputs.invokeDraft.arguments[0]!.value = "9";
    expect(draft.arguments[0]!.value).toBe("7");
    expect(latest.arguments[0]!.value).toBe("42");
  });

  it("mounts only after first opening and keeps inputs mounted when showing a result or history", async () => {
    const target = routine("points");
    const { props, state } = pane(target, async () => createDefinition(target, {}),
      async () => createDetail(target, {}));
    const panel = props as typeof props & { panel?: string };
    expect(state.parametersOpened.value).toBe(false);
    panel.panel = "parameters";
    await Vue.nextTick();
    panel.panel = "results";
    await Vue.nextTick();
    panel.panel = "logs";
    await Vue.nextTick();
    expect(state.parametersOpened.value).toBe(true);
    const tag = descriptor.template!.content.match(/<GoProgramInvokePanel\s+([\s\S]*?)\/>/)![1]!;
    expect(tag).toContain('v-if="parametersOpened && detail && canInvoke && !createState"');
    expect(tag).toContain('v-show="panel === \'parameters\'"');
  });
});
describe("routine creation properties for MySQL", () => {
  it("publishes the version of a paged definition while keeping comment editing disabled", async () => {
    const ref = routine("points");
    const page = { ...createDefinition(ref, {}), status: "truncated" as const, next_offset: 100 };
    const { emit, state } = pane(ref, async () => page,
      async () => ({ ...createDetail(ref, {}), actions: ["drop", "editComment"] }));
    await settle();
    expect(emit).toHaveBeenCalledWith("definition", page);
    expect(state.canEditComment.value).toBe(false);
  });

  it("retains the last authorized definition and local draft on disconnect and clears them on an identity change", async () => {
    const ref = routine("points");
    const snapshot = createDefinition(ref, {});
    const { props, state, api } = pane(ref, async () => snapshot, async () => ({
      ...createDetail(ref, {}), actions: ["edit", "definition"]
    }), "postgresql");
    await settle();
    props.source.baseline = snapshot;
    props.source.draft = "local unsaved change";
    props.ready = false;
    await settle();
    expect(state.canEdit.value).toBe(false);
    expect(state.editableDefinition.value).toBe(true);
    expect(state.definition.value.text).toBe("definition");
    expect(props.source.draft).toBe("local unsaved change");
    expect(api.consoleObjectDefinition).toHaveBeenCalledTimes(1);
    props.object = { label: "other", ref: routine("other") };
    await settle();
    expect(state.definition.value).toBeUndefined();
    expect(state.editableDefinition.value).toBeFalsy();
  });

  it("keeps the public summary compact and the SQL mode, definer and original catalog type available in details", async () => {
    const target = routine("points");
    const { state, props } = pane(target, async () => createDefinition(target, {}), async () => ({
      ...createDetail(target, {
        return_type: "int", return_type_kind: "b", routine_comment: "awarded points",
        sql_mode: "STRICT_TRANS_TABLES", definer: "fixture", routine_type: "FUNCTION"
      }),
      parameters: [{ position: 1, mode: "IN", name: "count", data_type: "int" }]
    }));
    await settle();
    expect(state.compactFunction.value).toBe(true);
    const summary = () => state.propertySummary.value.map((p: { value: string }) => p.value);
    expect(summary()).toEqual(["points(IN count int)", "int"]);
    expect(state.routineComment.value).toBe("awarded points");
    expect(state.detailProperties.value).toEqual({ return_type_kind: "b", sql_mode: "STRICT_TRANS_TABLES", definer: "fixture" });
    // Without a query panel, the catalog shows the full summary.
    Object.assign(props, { query: undefined });
    expect(summary()).toEqual([
      "points", "db", "Chen.ProgramKind.function", "points(IN count int)", "int", "awarded points"
    ]);
  });

  it.each(["function", "procedure"] as const)(
    "keeps the %s directory values and fills only absent or null fields",
    async (kind) => {
      const ref = routine("points", kind);
      const definition = createDefinition(ref, {
        sql_mode: "STRICT_TRANS_TABLES",
        character_set_client: "latin1",
        collation_connection: "utf8mb4_bin",
        database_collation: "",
        time_zone: "SYSTEM"
      });
      const info = createDetail(ref, {
        sql_mode: "",
        character_set_client: "utf8mb4",
        collation_connection: null,
        routine_comment: "points"
      });
      const { api, state } = pane(
        ref,
        async () => definition,
        async () => info
      );
      await settle();
      expect(state.visibleProperties.value).toEqual({
        sql_mode: "",
        character_set_client: "utf8mb4",
        collation_connection: "utf8mb4_bin",
        database_collation: "",
        routine_comment: "points"
      });
      expect(api.consoleObjectDefinition).toHaveBeenCalledTimes(1);
      expect(api.consoleObjectDetail).toHaveBeenCalledTimes(1);
      expect(info.properties.collation_connection).toBeNull();
    }
  );

  it.each(["function", "procedure"] as const)(
    "offers a comment-only edit for a capable %s and complete source",
    async (kind) => {
      const target = routine("points", kind);
      const definition = createDefinition(target, {});
      const info = { ...createDetail(target, {}), actions: ["drop", "editComment"] };
      const { state } = pane(
        target,
        async () => definition,
        async () => info
      );
      await settle();
      expect(state.canEditComment.value).toBe(true);
      expect(state.canEdit.value).toBe(false);
      expect(state.actions.value.map((action: { label: string }) => action.label)).toEqual(["Chen.ProgramAction.drop"]);
      const legacy = pane(
        target,
        async () => definition,
        async () => ({ ...info, actions: ["edit"] })
      );
      await settle();
      expect(legacy.state.canEditComment.value).toBe(false);
      const restricted = pane(
        target,
        async () => ({ ...definition, status: "restricted" }),
        async () => info
      );
      await settle();
      expect(restricted.state.canEditComment.value).toBe(false);
      const select = vi.fn();
      const menu = actions.programActions({ ref: target }, info.actions, true, (key) => key, select);
      expect(menu.map((entry) => entry.label)).toEqual(["Chen.ProgramEditComment", "Chen.ProgramAction.drop"]);
      menu[0]!.onSelect();
      expect(select).toHaveBeenCalledWith({ ref: target, oid: undefined, action: "edit" });
    }
  );

  it("rejects late responses after switching objects or refreshing the same routine", async () => {
    const a = routine("first");
    const b = routine("second");
    const lateA = deferred<GoProgramDetail>();
    const lateB = deferred<GoProgramDefinition>();
    const firstRead = vi
      .fn<() => Promise<GoProgramDefinition>>()
      .mockResolvedValueOnce(createDefinition(a, { database_collation: "old A" }))
      .mockReturnValueOnce(lateB.promise)
      .mockResolvedValueOnce(createDefinition(b, { database_collation: "current B" }));
    const secondRead = vi
      .fn<() => Promise<GoProgramDetail>>()
      .mockReturnValueOnce(lateA.promise)
      .mockResolvedValueOnce(createDetail(b, { routine_comment: "current" }));
    const { props, state } = pane(a, firstRead, secondRead);
    await settle();
    props.object = { ref: b, label: b.name };
    await Vue.nextTick();
    expect(state.visibleProperties.value).toEqual({});
    props.revision++;
    await settle();
    lateB.resolve(createDefinition(b, { database_collation: "old B" }));
    lateA.resolve(createDetail(a, { routine_comment: "old A" }));
    await settle();
    expect(state.visibleProperties.value).toEqual({ routine_comment: "current", database_collation: "current B" });
    expect(firstRead).toHaveBeenCalledTimes(3);
    expect(secondRead).toHaveBeenCalledTimes(2);
  });

  it("clears completed metadata before reading another revision of the same object", async () => {
    const ref = routine("same");
    const current = deferred<GoProgramDetail>();
    const readDefinition = vi
      .fn<() => Promise<GoProgramDefinition>>()
      .mockResolvedValueOnce(createDefinition(ref, { database_collation: "old" }))
      .mockResolvedValueOnce(createDefinition(ref, { database_collation: "new" }));
    const readDetail = vi
      .fn<() => Promise<GoProgramDetail>>()
      .mockResolvedValueOnce(createDetail(ref, { routine_comment: "old" }))
      .mockReturnValueOnce(current.promise);
    const { props, state } = pane(ref, readDefinition, readDetail);
    await settle();
    expect(state.visibleProperties.value.routine_comment).toBe("old");
    props.revision++;
    await settle();
    expect(state.visibleProperties.value).toEqual({});
    current.resolve(createDetail(ref, { routine_comment: "new" }));
    await settle();
    expect(state.visibleProperties.value).toEqual({ routine_comment: "new", database_collation: "new" });
  });

  it("shows only the directory attributes when SHOW CREATE is restricted", async () => {
    const ref = routine("allowed");
    const restricted: GoProgramDefinition = { ref, status: "restricted", source: "SHOW CREATE FUNCTION" };
    const { state } = pane(
      ref,
      async () => restricted,
      async () => createDetail(ref, { sql_mode: "", return_type: "int" })
    );
    await settle();
    expect(state.mysqlDefinition.value).toBeUndefined();
    expect(state.visibleProperties.value).toEqual({ sql_mode: "", return_type: "int" });
  });

  it("preserves authorized SHOW CREATE attributes if the independent directory read fails", async () => {
    const ref = routine("visible");
    const { state } = pane(
      ref,
      async () => createDefinition(ref, { sql_mode: "ANSI" }),
      async () => {
        throw new Error("Read failed");
      }
    );
    await settle();
    expect(state.detailError.value).toBeTruthy();
    expect(state.visibleProperties.value).toEqual({ sql_mode: "ANSI" });
  });

  it("does not import a definition for another object or another dialect", async () => {
    const ref = routine("owned");
    const wrong = pane(
      ref,
      async () => createDefinition(routine("other"), { sql_mode: "ANSI" }),
      async () => createDetail(ref, {})
    );
    const postgres = pane(
      ref,
      async () => createDefinition(ref, { sql_mode: "ANSI" }),
      async () => createDetail(ref, { owner: "tester" }),
      "postgresql"
    );
    await settle();
    expect(wrong.state.visibleProperties.value).toEqual({});
    expect(wrong.api.consoleObjectDetail).not.toHaveBeenCalled();
    expect(postgres.state.mysqlDefinition.value).toBeUndefined();
    expect(postgres.state.visibleProperties.value).toEqual({ owner: "tester" });
  });
});

describe("native MySQL trigger editor", () => {
  const ref = { ...routine("audit_insert", "trigger"), table: "orders" };
  const source = {
    ...createDefinition(ref, { collation_connection: "utf8mb4_bin", time_zone: "SYSTEM" }),
    source: "SHOW CREATE TRIGGER",
    text: "CREATE TRIGGER audit_insert AFTER INSERT ON orders FOR EACH ROW SET @seen = 1"
  };
  const info = {
    ...createDetail(ref, {
      event_object_table: "orders",
      action_timing: "AFTER",
      event_manipulation: "INSERT",
      events: ["INSERT"],
      action_order: "2",
      action_orientation: "ROW",
      definer: "test@localhost",
      sql_mode: "ANSI",
      privilege_check: "execution",
      state: "O"
    }),
    actions: ["inspect", "sourceEditor", "definition", "drop"]
  };

  it("reads the owned console's trigger and shows its actual directory and SHOW CREATE fields", async () => {
    const { api, props, state, emit } = pane(
      ref,
      async () => source,
      async () => info
    );
    await settle();
    expect(api.consoleObjectDetail).toHaveBeenCalledWith(
      "own-console",
      { ref, oid: undefined },
      expect.any(AbortSignal)
    );
    expect(api.consoleObjectDefinition).toHaveBeenCalledWith(
      "own-console",
      { ref, oid: undefined },
      expect.any(AbortSignal)
    );
    expect(state.mysqlDefinition.value).toEqual(source);
    expect(state.visibleProperties.value).toEqual({
      event_object_table: "orders",
      action_timing: "AFTER",
      event_manipulation: "INSERT",
      action_order: "2",
      action_orientation: "ROW",
      definer: "test@localhost",
      sql_mode: "ANSI",
      collation_connection: "utf8mb4_bin"
    });
    props.source.baseline = source;
    props.source.draft = "draft";
    expect(state.canEdit.value).toBe(false);
    expect(state.canInvoke.value).toBe(false);
    expect(state.actions.value.map((item: { label: string }) => item.label)).toEqual(["Chen.ProgramAction.drop"]);
    state.save();
    expect(emit).not.toHaveBeenCalledWith("objectAction", expect.anything());
  });

  it.each([
    { table: "other" },
    { database: "other" },
    { schema: "other" },
    { name: "other" },
    { kind: "function" as const }
  ])("rejects mismatched directory and definition identities (%o)", async (mismatch) => {
    const other = { ...ref, ...mismatch };
    const wrongDetail = pane(
      ref,
      async () => source,
      async () => ({ ...info, ref: other })
    );
    const wrongSource = pane(
      ref,
      async () => ({ ...source, ref: other }),
      async () => info
    );
    await settle();
    expect(wrongDetail.api.consoleObjectDefinition).not.toHaveBeenCalled();
    for (const { state, emit } of [wrongDetail, wrongSource]) {
      expect(state.definition.value).toBeUndefined();
      expect(state.visibleProperties.value).toEqual({});
      expect(state.detailError.value).toBe("Chen.ProgramDefinitionChanged");
      expect(emit).not.toHaveBeenCalledWith("definition", expect.anything());
    }
  });

  it.each([
    ["inspect", "sourceEditor"],
    ["inspect", "definition"]
  ])(
    "requires directory grants for definition and sourceEditor before requesting SHOW CREATE (%s, %s)",
    async (...grants) => {
      const readDetail = vi
        .fn<() => Promise<GoProgramDetail>>()
        .mockResolvedValueOnce(info)
        .mockResolvedValueOnce({ ...info, actions: grants });
      const { api, props, state } = pane(ref, async () => source, readDetail);
      await settle();
      expect(state.mysqlDefinition.value).toEqual(source);
      props.revision++;
      await settle();
      expect(api.consoleObjectDefinition).toHaveBeenCalledTimes(1);
      expect(state.definition.value).toBeUndefined();
      expect(state.visibleProperties.value.collation_connection).toBeUndefined();
      expect(state.definitionError.value).toBe("Chen.ProgramDefinitionUnavailable");
    }
  );

  it("keeps only authorized directory data when SHOW CREATE is restricted", async () => {
    const restricted: GoProgramDefinition = { ref, status: "restricted", source: "SHOW CREATE TRIGGER" };
    const { state } = pane(
      ref,
      async () => restricted,
      async () => info
    );
    await settle();
    expect(state.mysqlDefinition.value).toBeUndefined();
    expect(state.visibleProperties.value.action_timing).toBe("AFTER");
    expect(state.visibleProperties.value.collation_connection).toBeUndefined();
  });

  it("opens a fresh draft without reading an existing body and submits creation through the normal preview", async () => {
    const draft = { ...ref, name: "" };
    const { api, props, state, emit } = pane(
      draft,
      async () => source,
      async () => info,
      "mysql",
      "draft"
    );
    await settle();
    expect(api.consoleObjectDetail).not.toHaveBeenCalled();
    expect(api.consoleObjectDefinition).not.toHaveBeenCalled();
    props.source.draft = source.text;
    state.save();
    expect(emit).toHaveBeenCalledWith("objectAction", { ref: draft, oid: undefined, action: "create" });
    expect(state.canInvoke.value).toBe(false);
  });
});
