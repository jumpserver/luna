import { compile } from "@vue/compiler-dom";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as identity from "./catalogIdentity";
import { acceptEditExecution } from "./dataEditing";
import * as runs from "./programRunRecord";
import { ChenGoError, executionActive } from "./api";
import * as actions from "./programActions";
import * as workspace from "./workspace";
import source from "./GoDatabaseSessionSurface.vue?raw";
import queryPane from "./GoQueryPane.vue?raw";

const { descriptor } = parse(source);
const transpile = (code: string) =>
  ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
    .outputText;
const setupScript = transpile(compileScript(descriptor, { id: "program-console" }).content);

type SfcChild = NonNullable<NonNullable<typeof descriptor.template>["ast"]>["children"][number];

function findNavigation(nodes: SfcChild[], entry = false): Extract<SfcChild, { tag: string }> | undefined {
  for (const node of nodes) {
    if (!("tag" in node)) continue;
    if (entry ? node.tag === "UButton" && node.loc.source.includes("-bound-entry") :
      node.tag === "nav" && node.loc.source.includes("Chen.GoOverviewProperties")) return node;
    const nested = findNavigation(node.children, entry);
    if (nested) return nested;
  }
}

const nav = findNavigation(descriptor.template!.ast!.children)!;
const entry = findNavigation(descriptor.template!.ast!.children!, true)!;
const entryRender = new Function(
  "Vue",
  transpile(compile(entry.loc.source, { prefixIdentifiers: true, expressionPlugins: ["typescript"] }).code)
)({ ...Vue, resolveComponent: (tag: string) => tag });
const navRender = new Function(
  "Vue",
  transpile(compile(nav.loc.source, { prefixIdentifiers: true, expressionPlugins: ["typescript"] }).code)
)({ ...Vue, resolveComponent: (tag: string) => tag });

function controls(root: Vue.VNode, tag: string): Vue.VNode[] {
  const children = Array.isArray(root.children) ? root.children.filter(Vue.isVNode) : [];
  return [...(root.type === tag ? [root] : []), ...children.flatMap((child) => controls(child, tag))];
}

// Run the real workspace setup and navigation, with session startup and all network access replaced.
function fixture(tab?: { id: string; orgId: string; assetId: string; account: string; protocol: string }) {
  const console = {
    id: "console-a",
    database: "test",
    schema: "public",
    state: "ready",
    transaction: { manual: true, state: "active", revision: 3 }
  };
  let consoles = 0;
  const api = {
    authenticateSelector: vi.fn(),
    authenticate: vi.fn(),
    closeSession: vi.fn(async () => {}),
    events: vi.fn(() => new Promise(() => {})),
    rollbackReceipt: vi.fn(),
    confirmExecution: vi.fn(),
    cancel: vi.fn(),
    openConsole: vi.fn(async (_session: string, context: { database: string; schema: string }) => ({
      ...console,
      ...context,
      id: `console-${++consoles}`
    })),
    closeConsole: vi.fn(),
    transactionState: vi.fn(async () => ({ state: "active" })),
    browse: vi.fn(),
    execution: vi.fn(),
    execute: vi.fn(),
    catalogObjectDetail: vi.fn(),
    catalogRelations: vi.fn(),
    consoleObjectDetail: vi.fn(),
    applyProgram: vi.fn(() => new Promise(() => {}))
  };
  const region = { focus: vi.fn() };
  const getElementById = vi.fn(() => region);
  const vue = {
    ...Vue,
    watch: vi.fn(),
    onMounted: vi.fn(),
    onBeforeUnmount: vi.fn(),
    useId: () => "test-id",
    useTemplateRef: () => Vue.ref(null)
  };
  const imports: Record<string, unknown> = {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key: string) => key }) },
    "@vueuse/core": {
      createReusableTemplate: () => [{}, {}],
      useLocalStorage: () => Vue.ref(280),
      useElementSize: () => ({ width: Vue.ref(1200) }),
      useIntervalFn: vi.fn()
    },
    "./api": { ChenGoError, executionActive, createChenGoApi: () => api },
    "~/composables/useWorkspaceTabs": { registerWorkspaceSessionCloseGuard: vi.fn() },
    "~/store/modules/userInfo": { useUserInfoStore: () => ({ currentSite: "site", currentAccountId: "operator" }) },
    "~/chen/composables/useChenSqlAiSessions": { unregisterChenSqlAiSession: vi.fn() },
    "./programRunRecord": runs,
    "./requestId": { newChenRequestId: (() => { let id = 0; return () => `mock-request-${++id}`; })() },
    "./catalogIdentity": identity,
    "./programActions": actions,
    "~/chen/utils/errorMessages": { chenErrorText: (e: Error) => e.message },
    "./dataEditing": { acceptEditExecution, editDirty: () => false },
    "./workspace": {
      ...workspace,
      useResultLoadingPreferences: () => Vue.ref({}),
      useChenWorkspacePreferences: () => Vue.ref({})
    },
    "./usePaneResize": {
      usePaneResize: () => ({}),
      useChenSidebarWidth: (width: { value: number }) => ({
        desktop: Vue.computed(() => width.value >= 720),
        width: Vue.ref(280),
        max: Vue.ref(800),
        resize: { dragging: Vue.ref(false), listeners: {} }
      })
    }
  };
  const dependencies = {
    require: (name: string) => imports[name] ?? {},
    useToast: () => ({ add: vi.fn() }),
    useAiPanel: () => ({}),
    useWorkspaceTabs: () => ({ markSessionConnected: vi.fn(), markSessionDisconnected: vi.fn() }),
    isDesktopRuntime: () => false,
    window: { location: { origin: "http://localhost" } },
    document: { getElementById },
    shallowRef: Vue.shallowRef,
    shallowReactive: Vue.shallowReactive
  };
  const component = new Function(
    ...Object.keys(dependencies),
    `const exports = {};\n${setupScript}\nreturn exports.default;`
  )(...Object.values(dependencies));
  const state = component.setup(tab ? { tab } : { selector: "test" }, { expose: vi.fn() });
  state.session.value = {
    id: "session",
    state: "ready",
    dialect: "postgresql",
    permissions: { can_copy: false, can_paste: false }
  };
  const item: workspace.ProgramWorkspaceTab = state.openProgram({
    label: "check_total",
    ref: { database: "test", schema: "public", name: "check_total", kind: "function" }
  });
  const renderNav = () => navRender({ ...state, stagedPrograms: state.stagedPrograms, item }, []);
  const boundEntry = () => entryRender({ ...state, item }, []).props;
  return { state, api, region, getElementById, item, renderNav, boundEntry };
}

describe("object editor SQL console", () => {
  it.each(["mysql", "postgresql"])("keeps the %s context selector visible but disables switching on a bound query", dialect => {
    const menu = parse(queryPane).descriptor.template!.content.match(/<GoQueryContextMenu\s+[\s\S]*?\/>/)![0];
    const render = new Function("Vue", compile(menu, { prefixIdentifiers: true }).code)(
      { ...Vue, resolveComponent: (tag: string) => tag }
    );
    const console = { id: "owner", database: "ledger", schema: "public", transaction: { manual: false } };
    const context = (bound: boolean) => render({
      query: { kind: "query", console }, querySource: { bound }, session: { dialect }, visible: true, canRun: true
    }, []).props;
    expect(context(true)).toMatchObject({ disabled: true, console, dialect });
    expect(context(false)).toMatchObject({ disabled: false, console, dialect });
    console.transaction.manual = true;
    expect(context(false).disabled).toBe(true);
  });

  it("offers an explicit bound query entry on objects that own a console", () => {
    const { state, item, renderNav, boundEntry } = fixture();
    expect(item.section).toBe("definition");
    expect(boundEntry().label).toBe("Chen.BoundQueryOpen");
    item.ownsConsole = false;
    expect(controls(renderNav(), "UButton")).toHaveLength(0);
    void state.toggleProgramConsole(item);
    expect(item.section).toBe("definition");
  });

  it.each(["definition", "properties"] as const)(
    "returns to %s and preserves unsaved SQL, transaction and permissions",
    async (section) => {
      const { state, api, item, boundEntry } = fixture();
      await Promise.resolve();
      item.section = section;
      const query = workspace.workspaceQuery(item)!;
      const originalConsole = query.console;
      const permissions = state.session.value.permissions;
      query.sql = "SELECT total FROM work";
      query.resultId = "existing-result";
      await boundEntry().onClick();
      expect(item.section).toBe("execution");
      await state.toggleProgramConsole(item);
      expect(item.section).toBe(section);
      await boundEntry().onClick();
      expect(workspace.workspaceQuery(item)).toBe(query);
      expect(query.console).toBe(originalConsole);
      expect(query.console?.transaction).toMatchObject({ manual: true, state: "active", revision: 3 });
      expect(query.sql).toBe("SELECT total FROM work");
      expect(query.resultId).toBe("existing-result");
      expect(state.session.value.permissions).toBe(permissions);
      expect(permissions).toMatchObject({ can_paste: false, can_copy: false });
      expect(api.openConsole).toHaveBeenCalledTimes(1);
      expect(api.closeConsole).not.toHaveBeenCalled();
      expect(api.execute).not.toHaveBeenCalled();
      expect(query.pending).toBeNull();
    }
  );

  it("focuses the existing editor on entry and restores the bound entry button on return", async () => {
    const { state, item, region, getElementById, boundEntry } = fixture();
    const editor = { focus: vi.fn() };
    state.setQueryPane(item.id, editor);
    await boundEntry().onClick();
    expect(getElementById).toHaveBeenCalledWith(`${item.id}-sql-console`);
    expect(editor.focus).toHaveBeenCalledOnce();
    await state.toggleProgramConsole(item);
    expect(getElementById).toHaveBeenLastCalledWith(`${item.id}-bound-entry`);
    expect(region.focus).toHaveBeenCalledTimes(2);
    expect(editor.focus).toHaveBeenCalledOnce();
  });

  it("creates a new connection only for the independent query and leaves the bound context untouched", async () => {
    const { state, item, api, boundEntry } = fixture();
    await Promise.resolve();
    const bound = item.data.console!;
    await boundEntry().onClick();
    const independent = await state.newQuery();
    expect(independent.console.id).not.toBe(bound.id);
    state.selectTab(item);
    await boundEntry().onClick();
    expect(item.data.console).toBe(bound);
    expect(api.openConsole).toHaveBeenCalledTimes(2);
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("pins each SQL submission to its originating connection and records only explicit runs", async () => {
    const { state, api, item, boundEntry } = fixture();
    api.execute.mockImplementation(() => new Promise(() => {}));
    await Promise.resolve();
    await boundEntry().onClick();
    const ownerId = item.data.console!.id;
    void state.submit(item.data, "SELECT 1", 1);
    const other = await state.newQuery();
    expect(other.console.id).not.toBe(ownerId);
    expect(other.runs ?? []).toHaveLength(0);
    void state.submit(other, "SELECT 2", 1);
    state.selectTab(item);
    expect(api.execute.mock.calls.map((args) => args[0])).toEqual([ownerId, other.console.id]);
    expect(item.data.runs).toMatchObject([{ consoleId: ownerId, sourceKey: "Chen.RunSourceBoundQuery", sql: "SELECT 1" }]);
    expect(other.runs).toMatchObject([{ consoleId: other.console.id, sourceKey: "Chen.RunSourceIndependentQuery", sql: "SELECT 2" }]);
    expect(item.data.console!.transaction!.revision).toBe(3);
  });

  it("keeps managed authentication recovery inline and restores generic reconnect for refusals", async () => {
    const { state, api } = fixture({ id: "pane", orgId: "org", assetId: "db", account: "reader", protocol: "mysql" });
    api.authenticate.mockRejectedValueOnce(new ChenGoError("gateway", "unknown", 502))
      .mockRejectedValueOnce(new ChenGoError("authentication_failed", "refused", 403));
    await state.replaceConnection("https://a.example", "first");
    expect(state.workspace.markSessionDisconnected).toHaveBeenCalledWith("pane", "unknown", { inline: true });
    await state.startSession();
    expect(state.workspace.markSessionDisconnected).toHaveBeenLastCalledWith("pane", "refused", { inline: false });
    expect(api.authenticate.mock.calls).toEqual([["first"], ["first"]]);
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("retries the same identity after a definite session quota refusal without treating an access refusal as capacity", async () => {
    const { state, api } = fixture();
    api.authenticateSelector.mockRejectedValueOnce(new ChenGoError("session_limit", "session capacity", 429))
      .mockRejectedValueOnce(new ChenGoError("authentication_failed", "permission denied", 403));
    await state.replaceConnection("http://localhost", "test");
    expect(state.sessionCapacityReached.value).toBe(true);
    expect(state.authenticationUnknown.value).toBe(false);
    await state.startSession();
    expect(api.authenticateSelector.mock.calls).toEqual([["test"], ["test"]]);
    expect(state.sessionCapacityReached.value).toBe(false);
    expect(state.authenticationUnknown.value).toBe(false);
    expect(state.session.value).toBeNull();
  });

  it("lets the user inspect another tab when this workspace reaches its connection quota without closing it", async () => {
    const { state, api, item } = fixture();
    await Promise.resolve();
    api.openConsole.mockRejectedValueOnce(new ChenGoError("console_limit", "capacity", 429));
    const blocked = await state.newQuery();
    const choices = state.capacityConnections(blocked);
    expect(choices.map((choice: { label: string }) => choice.label)).toEqual([state.objectTitle(item)]);
    choices[0].onSelect();
    expect(state.activeTab.value).toBe(item);
    expect(api.closeConsole).not.toHaveBeenCalled();
    expect(api.execute).not.toHaveBeenCalled();
    await state.connectQuery(blocked);
    expect(blocked.console.id).not.toBe(item.data.console!.id);
    expect(state.capacityConnections(blocked)).toEqual([]);
  });

  it("returns known failed DDL to the current definition buffer without reopening or reapplying the old preview", async () => {
    const { state, item, api } = fixture();
    await Promise.resolve();
    const query = item.data;
    query.objectDraft = { planId: "bad-ddl", consoleId: query.console!.id,
      intent: { action: "edit", ref: item.object.ref }, definition: "original submitted edit" };
    query.execution = { id: "failure", result_ids: [], statement_results: [], audit_status: "recorded", status: "failed", console_id: query.console!.id,
      error: { code: "42703", message: "column missing" },
      object_plan: { plan_id: "bad-ddl", action: "edit", ref: item.object.ref, draft_position: 8, steps: [], outcome: "rolled_back" } };
    const editor = { focusDefinition: vi.fn() };
    state.setDefinitionPane(item.id, editor);
    item.source.draft = "more recent unsaved correction";
    await state.restoreProgram(query);
    expect(editor.focusDefinition).toHaveBeenCalledOnce();
    expect(editor.focusDefinition).toHaveBeenCalledWith(undefined);
    expect(item.source.draft).toBe("more recent unsaved correction");
    item.source.draft = query.objectDraft.definition;
    await state.restoreProgram(query);
    expect(editor.focusDefinition).toHaveBeenLastCalledWith({ sql: item.source.draft, position: 8 });
    expect(state.programIntent.value).toBeNull();
    expect(api.execute).not.toHaveBeenCalled();
    expect(api.applyProgram).not.toHaveBeenCalled();
  });

  it("preserves PostgreSQL edits made while the saved definition is being read back", async () => {
    const { state, item, api } = fixture();
    await Promise.resolve();
    const saved = { ref: item.object.ref, status: "complete", source: "pg_get_functiondef",
      text: "canonical definition", version: "v2" };
    let finish!: (value: typeof saved) => void;
    const definition = new Promise<typeof saved>(resolve => { finish = resolve; });
    const read = vi.fn(() => definition);
    Object.assign(api, { consoleObjectDefinition: read });
    item.source.draft = "saved edit";
    state.sourceReads.set(item, { rollback: false, save: {
      consoleId: item.data.console!.id, planId: "edit", draftAtSubmit: item.source.draft, submitted: item.source.draft
    } });
    const pending = state.readAppliedProgram(item);
    expect(read).toHaveBeenCalledOnce();
    state.updateProgramDraft(item, "next edit");
    finish(saved);
    await pending;
    expect(item.source).toEqual({ baseline: saved, draft: "next edit" });
    expect(workspace.programDirty(item)).toBe(true);
  });

  it("adds schema only when same-name, same-signature programs would collide", () => {
    const { state, item } = fixture();
    const title = state.objectTitle(item);
    const other = state.openProgram({
      ...item.object, ref: { ...item.object.ref, schema: "archive" }
    });
    expect(state.objectTitle(item)).toBe(`public.${title}`);
    expect(state.objectTitle(other)).toBe(`archive.${title}`);
  });

});

describe.each(["function", "procedure"] as const)("native MySQL %s object actions", (kind) => {
  it("keeps comment and delete requests on their own console and binds the observed definition version", async () => {
    const { state, api } = fixture();
    state.session.value.dialect = "mysql";
    const ref = { database: "ledger", schema: "ledger", name: "summary", kind };
    const tab = state.openProgram({ ref, label: ref.name }, undefined, true);
    await Promise.resolve();
    tab.source.baseline = { status: "complete", ref, text: "original", version: "observed", source: "SHOW CREATE" };
    tab.source.draft = "original";
    const consoleId = tab.data.console.id;
    await state.programAction({ ref, action: "edit" }, tab);
    expect(state.programIntent.value).toMatchObject({ action: "edit", ref, consoleId });
    expect(tab.section).toBe("properties");
    expect(state.programSourceBaseline.value.version).toBe("observed");
    state.dismissProgramPreview();
    await state.programAction({ ref, action: "drop" }, tab);
    expect(state.programIntent.value).toMatchObject({ action: "drop", ref, baseline: "observed", consoleId });
    expect(api.applyProgram).not.toHaveBeenCalled();
  });
});

it.each(["function", "procedure", "trigger"] as const)(
  "binds MySQL %s deletion to the version observed on a paged definition without importing partial text",
  async kind => {
    const { state } = fixture();
    state.session.value.dialect = "mysql";
    const ref = { database: "ledger", schema: "ledger", name: "summary", kind,
      ...(kind === "trigger" ? { table: "entries" } : {}) };
    const tab = state.openProgram({ ref, label: ref.name }, undefined, true);
    await Promise.resolve();
    const page = { status: "truncated", ref, text: "page one", version: "observed", source: "SHOW CREATE" };
    state.acceptProgramDefinition(tab, page);
    state.acceptProgramDefinition(tab, { ...page, ref: { ...ref, name: "other" }, version: "foreign" });
    expect(tab.source).toEqual({ baseline: null, draft: "" });
    await state.programAction({ ref, action: "drop" }, tab);
    expect(state.programIntent.value).toMatchObject({ action: "drop", ref, baseline: "observed", consoleId: tab.data.console.id });
  }
);

describe("native MySQL trigger consoles", () => {
  function triggerFixture() {
    const h = fixture();
    h.state.session.value.dialect = "mysql";
    const ref = { database: "ledger", schema: "ledger", table: "entries", kind: "trigger" as const, name: "audit_row" };
    const table = {
      database: ref.database,
      schema: ref.schema,
      name: ref.table,
      kind: "table" as const,
      can_create_trigger: true
    };
    h.state.catalogCapabilities.value.set(ref.database, {
      collections: { trigger: { actions: ["create", "sourceEditor"] } }
    });
    return { ...h, ref, table };
  }

  it("uses a fixed base table for a source draft; absent table privileges never open a legacy create dialog", async () => {
    const { state, api, ref, table } = triggerFixture();
    const intent = { action: "create", ref: { ...ref, name: "" } };
    await state.programAction({ action: "create", ref: { ...intent.ref, table: undefined } });
    expect(state.triggerTablePicker.value).toMatchObject({ database: "ledger", schema: "ledger" });
    const before = state.tabs.value.length;
    await state.programAction(intent, undefined, { ...table, can_create_trigger: false });
    expect(state.programIntent.value).toBeNull();
    expect(state.tabs.value).toHaveLength(before);
    const quoted = { ...table, name: "entries`2026" };
    state.openTriggerDraft(quoted);
    const tab = state.activeTab.value;
    expect(tab.createState).toBe("draft");
    expect(tab.object.ref).toEqual({ ...intent.ref, table: quoted.name });
    expect(tab.source.draft).toBe(
      "CREATE TRIGGER `ledger`.`new_trigger` BEFORE INSERT ON `ledger`.`entries``2026`\nFOR EACH ROW\nBEGIN\n\nEND;"
    );
    expect(api.applyProgram).not.toHaveBeenCalled();
  });

  it.each([true, false])("resolves the exact related table grant before showing create (%s)", async (authorized) => {
    const { state, api, table } = triggerFixture();
    const parent = { ...table, can_create_trigger: undefined };
    const tab = { sessionId: "session", section: "basic", object: parent };
    api.catalogRelations
      .mockResolvedValueOnce({
        items: [
          { ...table, schema: "other" },
          { ...table, kind: "view" }
        ],
        has_more: true,
        next_cursor: "page2"
      })
      .mockResolvedValueOnce({ items: [authorized ? table : parent] });
    state.objectSection(tab, "triggers");
    expect(parent.can_create_trigger).toBeUndefined();
    await vi.waitFor(() => expect(parent.can_create_trigger).toBe(authorized));
    expect(api.catalogRelations).toHaveBeenNthCalledWith(
      2,
      "session",
      { database: table.database, schema: table.schema, kind: "table", q: table.name, cursor: "page2" },
      expect.any(AbortSignal)
    );
    expect(api.applyProgram).not.toHaveBeenCalled();
  });

  it("applies creation once and binds the returned database, parent and name on the same console without an OID", async () => {
    const { state, api, ref, table } = triggerFixture();
    state.openTriggerDraft(table);
    await Promise.resolve();
    const tab = state.activeTab.value;
    const consoleId = tab.data.console.id;
    const sql = tab.source.draft.replace("new_trigger", ref.name);
    state.updateProgramDraft(tab, sql);
    await state.programAction({ ref: tab.object.ref, action: "create" }, tab);
    expect(state.programIntent.value).toMatchObject({ consoleId, action: "create" });
    expect(state.restoredProgram.value.definition).toBe(sql);
    const plan = {
      action: "create",
      plan_id: "create-1",
      ref,
      sql,
      requires_implicit_commit: true,
      transaction_revision: 3
    };
    expect(
      state.applyObjectPlan(
        tab.data,
        { ...plan, ref: { ...ref, table: "other" } },
        consoleId,
        state.restoredProgram.value
      )
    ).toBe(false);
    expect(api.applyProgram).not.toHaveBeenCalled();
    expect(state.applyObjectPlan(tab.data, plan, consoleId, state.restoredProgram.value)).toBe(true);
    expect(api.applyProgram).toHaveBeenCalledWith(consoleId, "create-1", expect.any(String), undefined, undefined, {
      confirmImplicit: true,
      revision: 3
    }, true);
    api.consoleObjectDetail.mockResolvedValueOnce({
      ref,
      actions: ["inspect", "sourceEditor", "definition"],
      properties: {}
    });
    state.finishProgramExecution(tab, {
      status: "succeeded",
      console_id: consoleId,
      object_plan: { ...plan, outcome: "committed" }
    });
    await vi.waitFor(() => expect(tab.createState).toBeUndefined());
    expect(api.consoleObjectDetail).toHaveBeenCalledWith(consoleId, { ref }, expect.any(AbortSignal));
    expect(tab.object.ref).toEqual(ref);
    expect(tab.object.oid).toBeUndefined();
    expect(tab.data.console.id).toBe(consoleId);
    expect(state.canInvokeDefinition(tab)).toBe(false);
  });

  it("keeps identically named triggers from different databases on separate consoles and offers neither edit nor invoke", async () => {
    const { state, api, ref } = triggerFixture();
    const other = { ...ref, database: "ledger_archive", schema: "ledger_archive" };
    state.catalogCapabilities.value.set(other.database, state.catalogCapabilities.value.get(ref.database));
    api.catalogObjectDetail.mockImplementation(async (_session, object) => ({
      ref: object.ref,
      actions: ["sourceEditor", "definition", "drop"]
    }));
    await state.openCatalogProgram({ ref, label: ref.name });
    const first = state.activeTab.value;
    await state.openCatalogProgram({ ref: other, label: other.name });
    const second = state.activeTab.value;
    expect(second.id).not.toBe(first.id);
    expect(state.objectTitle(first)).not.toBe(state.objectTitle(second));
    expect(second.data.console.id).not.toBe(first.data.console.id);
    await state.openCatalogProgram({ ref, label: ref.name });
    expect(state.activeTab.value).toBe(first);
    for (const action of ["edit", "invoke"]) {
      await state.programAction({ action, ref }, first);
      expect(state.programIntent.value).toBeNull();
    }
    await state.programAction({ action: "drop", ref }, first);
    expect(state.programIntent.value).toMatchObject({ action: "drop", ref, consoleId: first.data.console.id });
    expect(api.applyProgram).not.toHaveBeenCalled();
  });
});

describe("submission compatibility and connection identity", () => {
  it.each([false, true])("negotiates exclusive execution before submitting and never retries a 400 (new=%s)", async modern => {
    const { state, api, item } = fixture();
    await Vue.nextTick();
    if (modern) state.session.value.exclusive_execution = true;
    const independent = await state.newQuery();
    api.execute.mockRejectedValue(new ChenGoError("invalid_request", "invalid request", 400));
    for (const q of [independent, item.data]) {
      await state.submit(q, "select 1", 1);
      expect(q.pending).toBeNull();
      expect(q.runs[0].status).toBe("failed");
    }
    expect(api.execute.mock.calls.map(args => [args[0], args[9]])).toEqual([
      [independent.console.id, modern], [item.data.console!.id, modern]
    ]);
    expect(independent.console.id).not.toBe(item.data.console!.id);
  });

  it.each(["bound", "independent"])("a refused recovery cannot establish failure of a lost %s submission", async kind => {
    const { state, item, api } = fixture();
    await Vue.nextTick();
    const q = kind === "bound" ? item.data : await state.newQuery();
    api.execute.mockRejectedValueOnce(new TypeError("response lost"))
      .mockRejectedValueOnce(new ChenGoError("session_closed", "expired", 410));
    await state.submit(q, "update sample set counter = counter + 1", 1);
    const original = q.pending.id;
    expect(api.execute).toHaveBeenCalledTimes(1);
    await state.recoverSubmission(q);
    expect(api.execute.mock.calls.map(args => args[3])).toEqual([original, original]);
    expect(q.pending).toMatchObject({ id: original, submissionUnknown: true });
    expect(q.runs).toMatchObject([{ key: original, status: "unknown" }]);
    expect(q.error).toContain("Chen.GoV1SubmissionUnknown");
  });

  it.each(["gateway", "account", "asset", "organization", "dialect", "serverAccount"])(
    "rebinds managed drafts only to the same authenticated identity (%s)", async change => {
      const tab = { id: "pane", orgId: "org", assetId: "db", account: "reader", protocol: "postgresql" };
      const { state, api } = fixture(tab);
      const original = { ...state.session.value, asset: "sample", account: "reader" };
      api.authenticate.mockResolvedValueOnce(original);
      await state.replaceConnection("https://a.example", "first");
      const independent = state.activeTab.value;
      independent.sql = "select current_date";
      const owner = state.openProgram({ label: "f", ref: { database: "test", schema: "public", kind: "function", name: "f" } });
      await Vue.nextTick();
      owner.source.draft = "edited function";
      owner.data.sql = "select f()";
      const consoleId = owner.data.console.id;
      if (change === "account") tab.account = "another";
      if (change === "asset") tab.assetId = "another-db";
      if (change === "organization") tab.orgId = "another-org";
      api.authenticate.mockResolvedValueOnce({ ...original, id: "second",
        account: change === "serverAccount" ? "other" : tab.account,
        dialect: change === "dialect" ? "mysql" : "postgresql" });
      for (const q of [independent, owner.data]) q.console.transaction = { supported: true, manual: false, state: "idle", revision: 1 };
      api.transactionState.mockResolvedValue({ state: "idle" });
      const reconnect = state.replaceConnection("https://b.example", "next");
      await vi.waitFor(() => expect(state.closeDialog.value).not.toBeNull());
      if (["account", "organization", "asset"].includes(change))
        expect(state.closeDialog.value.messages).toContain("Chen.CloseLifecycle.ReconnectDiscard");
      state.finishClose(true);
      await reconnect;
      expect(state.session.value?.id).toBe("second");
      const tabs = state.tabs.value;
      if (change === "gateway") {
        expect(tabs[0].sql).toBe("select current_date");
        expect(tabs[1].source.draft).toBe("edited function");
        expect(tabs[1].data.sql).toBe("select f()");
        expect(tabs[1].data.console.id).not.toBe(consoleId);
      } else {
        expect(tabs).toHaveLength(1);
        expect(tabs[0].sql).toBe("");
        expect(tabs[0].history?.length || 0).toBe(0);
      }
      expect(api.execute).not.toHaveBeenCalled();
    });
});

describe("one close intent on the pinned object console", () => {
  async function loaded() {
    const h = fixture();
    await Vue.nextTick();
    await Promise.resolve();
    const c = h.item.data.console!;
    c.transaction!.supported = true;
    h.item.source.draft = "changed definition";
    h.item.data.sql = "select changed draft";
    const other = workspace.createQueryTab("independent", h.item.data.context, "select untouched");
    other.console = { ...c, id: "independent" };
    h.state.tabs.value.push(other);
    return { ...h, c, other };
  }
  async function reviewed(h: Awaited<ReturnType<typeof loaded>>) {
    const done = h.state.closeTab(h.item);
    await vi.waitFor(() => expect(h.state.closeDialog.value).not.toBeNull());
    const review = h.state.closeDialog.value;
    expect(review.messages).toEqual([
      "Chen.CloseLifecycle.Targets", "Chen.CloseLifecycle.Definition", "Chen.CloseLifecycle.Query",
      "Chen.CloseLifecycle.ActiveTransaction"
    ]);
    expect(review.confirm).toBe("Chen.CloseLifecycle.DiscardRollback");
    return { done };
  }
  async function lostRollback() {
    const h = await loaded();
    h.state.session.value.exclusive_execution = true;
    h.api.execute.mockRejectedValueOnce(new TypeError("lost first reply"));
    const { done } = await reviewed(h);
    h.state.finishClose(true);
    await done;
    const receipt = h.item.data.closeReceipt!;
    expect(receipt.outcome).toBe("unknown");
    expect(receipt.executionId).toBeUndefined();
    return { ...h, receipt };
  }

  it("keeps rollback events out of the editor even when the stream beats the initial receipt", async () => {
    const h = await loaded();
    const { state, item, c, api } = h;
    const q = item.data;
    const result = { id: "r", console_id: c.id, status: "succeeded" as const, audit_status: "recorded" as const,
      result_ids: [], statement_results: [], transaction: { ...c.transaction!, action: "rollback" as const,
        state: "idle" as const, revision: 4, outcome: "rolled_back" as const } };
    api.execute.mockImplementationOnce(async () => {
      workspace.acceptQueryExecution(q, result);
      return result;
    });
    const { done } = await reviewed(h);
    state.finishClose(true);
    await done;
    expect(q.execution).toBeNull();
    expect(api.closeConsole.mock.calls).toEqual([[c.id, 4]]);
    expect(api.execute).toHaveBeenCalledTimes(1);
  });

  it("waits for explicit warning and review decisions on the accepted rollback without replaying it", async () => {
    const h = await loaded();
    const { api, state, item, c } = h;
    const q = item.data;
    const tx = { ...c.transaction, action: "rollback" };
    const waiting = { id: "r", console_id: c.id, status: "waiting_review", transaction: tx };
    const warning = { ...waiting, confirmation: { id: "warn", kind: "warning", sql: "ROLLBACK" } };
    const review = { ...waiting, confirmation: { id: "request", kind: "review", sql: "ROLLBACK" } };
    api.execute.mockResolvedValueOnce(warning);
    const { done } = await reviewed(h);
    state.finishClose(true);
    await done;
    expect(q.closeReceipt?.outcome).toBe("unknown");
    expect(api.confirmExecution).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(api.execution).not.toHaveBeenCalled();
    expect(api.execute.mock.calls[0]?.slice(4, 7)).toEqual([false, false, false]);
    api.execution.mockResolvedValueOnce(warning).mockResolvedValueOnce(review).mockResolvedValueOnce({
      ...waiting, status: "succeeded", transaction: { ...tx, state: "idle", revision: 4, outcome: "rolled_back" }
    });
    const first = state.rollbackPolicies.get(q);
    expect(first).toEqual(warning);
    await Promise.all([state.respondToRollback(q, first, true), state.respondToRollback(q, first, true)]);
    expect(state.rollbackPolicies.has(q)).toBe(false);
    await state.verifyCloseReceipt(q);
    await state.respondToRollback(q, first, false);
    const second = state.rollbackPolicies.get(q);
    expect(second).toEqual(review);
    await state.respondToRollback(q, second, true);
    expect(api.confirmExecution.mock.calls).toEqual([["r", "warn", true], ["r", "request", true]]);
    expect(q.closeReceipt?.outcome).toBe("rolled_back");
    expect(api.closeConsole).not.toHaveBeenCalled();
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(item.source.draft).toBe("changed definition");
  });

  it.each(["warning", "review", "external", "stale"])("keeps the original transaction when canceling %s", async kind => {
    const { state, item, api, receipt, c } = await lostRollback();
    const q = item.data;
    const transaction = { ...c.transaction, action: "rollback" };
    const pending = { id: "r", console_id: c.id, status: "waiting_review", transaction,
      ...(kind === "external" ? { review: { state: "pending" } } :
        { confirmation: { id: "prompt", kind: kind === "stale" ? "warning" : kind, sql: "ROLLBACK" } }) };
    api.rollbackReceipt.mockResolvedValueOnce({ execution: pending });
    await state.verifyCloseReceipt(q);
    expect(api.confirmExecution).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
    const decision = state.rollbackPolicies.get(q);
    expect(decision).toEqual(pending);
    if (kind === "stale") c.transaction!.revision++;
    api.execution.mockResolvedValueOnce({ id: "r", console_id: c.id, status: "canceled", transaction });
    await state.respondToRollback(q, decision, false);
    expect(api.confirmExecution.mock.calls).toEqual(["warning", "review"].includes(kind) ? [["r", "prompt", false]] : []);
    expect(api.cancel.mock.calls).toEqual(kind === "external" ? [["r"]] : []);
    expect(receipt.outcome).toBe(kind === "stale" ? "unknown" : "failed");
    expect(q.console?.transaction?.state).toBe("active");
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(api.closeConsole).not.toHaveBeenCalled();
  });

  it("checks an unacknowledged rollback by request ID and follows its existing execution without posting again", async () => {
    const { state, item, c, receipt, api } = await lostRollback();
    api.rollbackReceipt.mockResolvedValueOnce({ execution: { id: "r", console_id: c.id, status: "running" } });
    await state.verifyCloseReceipt(item.data);
    expect(api.rollbackReceipt).toHaveBeenCalledWith(c.id, receipt.requestId, 3, expect.any(AbortSignal));
    expect(receipt).toMatchObject({ outcome: "unknown", executionId: "r" });
    api.execution.mockResolvedValueOnce({ id: "r", console_id: c.id, status: "succeeded",
      transaction: { ...c.transaction, action: "rollback", state: "idle", revision: 4, outcome: "rolled_back" } });
    await state.verifyCloseReceipt(item.data);
    expect(receipt.outcome).toBe("rolled_back");
    expect(item.data.console?.transaction?.revision).toBe(4);
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(api.closeConsole).not.toHaveBeenCalled();
    expect(item.source.draft).toBe("changed definition");
  });

  it("keeps ambiguous, foreign and stale lookups locked and never replays the rollback", async () => {
    const { state, item, c, receipt, api } = await lostRollback();
    api.rollbackReceipt.mockRejectedValueOnce(new ChenGoError("console_busy", "busy", 409))
      .mockResolvedValueOnce({ execution: { id: "foreign", console_id: "elsewhere", status: "succeeded" } })
      .mockResolvedValueOnce({ not_received: true });
    await state.verifyCloseReceipt(item.data);
    await state.verifyCloseReceipt(item.data);
    c.transaction!.revision++;
    await state.verifyCloseReceipt(item.data);
    await state.closeTab(item);
    expect(receipt).toMatchObject({ outcome: "unknown", notReceived: false });
    expect(receipt.executionId).toBeUndefined();
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(api.closeConsole).not.toHaveBeenCalled();
  });

  it("rejects a stale rollback revision even when the request lookup succeeds", async () => {
    const { state, item, c, receipt, api } = await lostRollback();
    api.rollbackReceipt.mockResolvedValueOnce({ execution: { id: "r", console_id: c.id, status: "succeeded",
      transaction: { ...c.transaction, action: "rollback", state: "idle", revision: 3, outcome: "rolled_back" } } });
    await state.verifyCloseReceipt(item.data);
    expect(receipt.outcome).toBe("unknown");
    expect(item.data.console?.transaction?.state).toBe("active");
    expect(api.execute).toHaveBeenCalledTimes(1);
    expect(api.closeConsole).not.toHaveBeenCalled();
  });

  it("requires fresh consent and the original ID and revision after a negative lookup", async () => {
    const h = await lostRollback();
    const { api, item, c, receipt, state } = h;
    api.rollbackReceipt.mockResolvedValue({ not_received: true });
    await state.verifyCloseReceipt(item.data);
    expect(receipt.notReceived).toBe(true);
    expect(api.execute).toHaveBeenCalledTimes(1);
    const cancel = await reviewed(h);
    state.finishClose(false);
    await cancel.done;
    expect(api.execute).toHaveBeenCalledTimes(1);
    api.execute.mockResolvedValueOnce({ id: "r", console_id: c.id, status: "succeeded",
      transaction: { ...c.transaction, action: "rollback", state: "idle", revision: 4, outcome: "rolled_back" } });
    const retry = await reviewed(h);
    state.finishClose(true);
    await retry.done;
    expect(api.execute).toHaveBeenCalledTimes(2);
    expect(api.execute.mock.calls[1]!.slice(0, 10)).toEqual(api.execute.mock.calls[0]!.slice(0, 10));
    expect(api.closeConsole.mock.calls).toEqual([[c.id, 4]]);
  });

  it.each([false, true])("restores a rolled-back PostgreSQL CREATE as an editable draft (delayed receipt=%s)", async delayed => {
    const { state, item, api, c } = await loaded();
    const create = "CREATE FUNCTION public.check_total() RETURNS int LANGUAGE SQL AS 'SELECT 1'";
    item.object.oid = 42;
    const text = create.replace("CREATE", "CREATE OR REPLACE");
    item.source = { draft: text, baseline: { ...item.object, text, source: "pg_get_functiondef", status: "complete", version: "v1" } };
    state.stagedPrograms.set(item, { consoleId: c.id, draftAtSubmit: create, submitted: create,
      planId: "create-plan", createdRef: item.object.ref });
    state.createdInTransaction.set(item, create);
    const original = { plan_id: "create-plan", action: "create" as const, ref: item.object.ref, outcome: "staged",
      steps: [{ status: "succeeded", durability: "pending" }] };
    item.data.execution = { id: "create", console_id: c.id, status: "succeeded", object_plan: original,
      result_ids: [], statement_results: [], audit_status: "recorded" };
    const result = { id: "r", console_id: c.id, status: "succeeded",
      transaction: { ...c.transaction, action: "rollback", state: "idle", revision: 4, outcome: "rolled_back" } };
    if (delayed) api.execute.mockRejectedValueOnce(new TypeError("reply lost"));
    else api.execute.mockResolvedValueOnce(result);
    const leave = state.confirmClose([item.data], { disconnect: true });
    await vi.waitFor(() => expect(state.closeDialog.value).not.toBeNull());
    state.finishClose(true);
    expect(await leave).toBe(!delayed);
    if (delayed) {
      expect(item.data.execution?.object_plan?.outcome).toBe("staged");
      api.rollbackReceipt.mockResolvedValue({ execution: result });
      await state.verifyCloseReceipt(item.data);
    }
    state.closeWorkspaceQuery(item.data);
    expect(state.stagedPrograms.has(item)).toBe(false);
    expect(item).toMatchObject({ createState: "draft", readError: "", section: "definition" });
    expect(item.object.oid).toBeUndefined();
    expect(item.object.ref.name).toBe("");
    expect(item.source).toEqual({ baseline: null, draft: create });
    expect(item.data.execution?.object_plan).toMatchObject({ outcome: "rolled_back",
      steps: [{ status: "succeeded", durability: "rolled_back" }] });
    expect(original.outcome).toBe("staged");
    expect(original.steps[0]!.durability).toBe("pending");
    expect(item.data.sql).toBe("select changed draft");
    expect(api.execute).toHaveBeenCalledTimes(1);
  });

  it("restores the earlier baseline after rollback while preserving later text, even if another pane fails", async () => {
    const { state, item, c, api } = await loaded();
    const old = { ...item.object, status: "complete", source: "pg_get_functiondef", text: "original", version: "v1" };
    state.stagedPrograms.set(item, { consoleId: c.id, planId: "edit", submitted: "saved", draftAtSubmit: "saved", rollbackBaseline: old });
    api.execute.mockResolvedValueOnce({ id: "r", console_id: c.id, status: "succeeded",
      transaction: { ...c.transaction, state: "idle", revision: 4, outcome: "rolled_back" } })
      .mockRejectedValueOnce(new TypeError("other connection unavailable"));
    const review = await state.reviewClose(state.queries.value, { includeSchema: true });
    expect(await review.finalize()).toBe(false);
    expect(item.source).toEqual({ baseline: old, draft: "changed definition" });
    expect(state.stagedPrograms.has(item)).toBe(false);
    expect(state.tabs.value).toHaveLength(2);
  });

  it.each(["grid", "execution", "transaction", "late receipt", "none"])("validates changes during grouped rollback (%s)", async change => {
    const { state, item, c, api, other } = await loaded();
    const query = item.data;
    query.edit.inserts.push({ id: "row", values: { 0: "reviewed" } });
    const rollback = (id: string) => ({ id: `rollback-${id}`, console_id: id, status: "succeeded",
      transaction: { ...c.transaction, action: "rollback", state: "idle", revision: 4, outcome: "rolled_back" } });
    let release!: () => void;
    api.execute.mockResolvedValueOnce(rollback(c.id))
      .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(rollback(other.console!.id)); }));
    const review = await state.reviewClose(state.queries.value, { includeSchema: true });
    const closing = review.finalize();
    await vi.waitFor(() => expect(api.execute).toHaveBeenCalledTimes(2));
    if (change === "grid") query.edit.inserts[0]!.values[0] = "newer";
    if (change === "transaction") query.console!.transaction!.revision++;
    if (change === "late receipt") other.console!.transaction!.revision = 5;
    if (change === "execution") query.execution = {
      id: "next", console_id: c.id, status: "running", result_ids: [], statement_results: [], audit_status: "pending"
    };
    release();
    expect(await closing).toBe(change === "none");
    expect(review.current()).toBe(change === "none");
    expect(query.closeActivity).toBeUndefined();
    expect(other.closeActivity).toBeUndefined();
    expect(query.edit.inserts[0]!.values[0]).toBe(change === "grid" ? "newer" : "reviewed");
  });

  it.each(["releasing", "waiting", "grid"])("protects edits during batch release (%s)", async target => {
    const { state, item, api } = await loaded();
    const other = state.tabs.value[1];
    api.transactionState.mockResolvedValue({ state: "idle" });
    let release!: () => void;
    api.closeConsole.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const batch = state.closeTabs([item, other]);
    await vi.waitFor(() => expect(state.closeDialog.value).not.toBeNull());
    state.finishClose(true);
    await vi.waitFor(() => expect(api.closeConsole).toHaveBeenCalledTimes(1));
    if (target === "waiting") other.sql = "select later";
    else if (target === "grid") other.edit.inserts.push({ id: "new", values: { 0: "new" } });
    else item.source.draft = "newer definition";
    release();
    await batch;
    if (target !== "releasing") {
      expect(state.tabs.value).toContain(other);
      if (target === "waiting") expect(other.sql).toBe("select later");
      else expect(other.edit.inserts[0]?.values[0]).toBe("new");
      expect(api.closeConsole).toHaveBeenCalledTimes(1);
    } else {
      expect(state.tabs.value).toContain(item);
      expect(item.source.draft).toBe("newer definition");
      expect(item.data.console?.state).toBe("closed");
      expect(item.data.busy).toBe(false);
    }
  });

  it("cancels the single summary, preserving both drafts, original transaction and independent query", async () => {
    const h = await loaded();
    const { done } = await reviewed(h);
    h.state.finishClose(false);
    await done;
    expect(h.item.source.draft).toBe("changed definition");
    expect(h.item.data.sql).toBe("select changed draft");
    expect(h.c.transaction!.state).toBe("active");
    expect(h.api.execute).not.toHaveBeenCalled();
    expect(h.api.closeConsole).not.toHaveBeenCalled();
    expect(h.state.tabs.value).toHaveLength(2);
  });
  it("rolls back exactly once, releases the idle revision once, and keeps the independent connection", async () => {
    const h = await loaded();
    h.api.execute.mockResolvedValue({ id: "r", console_id: h.c.id, status: "succeeded",
      transaction: { ...h.c.transaction, state: "idle", revision: 4, outcome: "rolled_back" } });
    const { done } = await reviewed(h);
    const repeated = h.state.closeTab(h.item);
    h.state.finishClose(true);
    h.state.finishClose(true);
    await Promise.all([done, repeated]);
    expect(h.api.execute).toHaveBeenCalledTimes(1);
    expect(h.api.execute.mock.calls[0]![0]).toBe(h.c.id);
    expect(h.api.closeConsole.mock.calls).toEqual([[h.c.id, 4]]);
    expect(h.state.tabs.value.map((tab: workspace.ChenWorkspaceTab) => tab.id)).toEqual([h.other.id]);
    expect(h.state.closeDialog.value).toBeNull();
  });
  it.each(["failed", "unknown"] as const)("retains the original text, target and console on %s", async outcome => {
    const h = await loaded();
    if (outcome === "failed") h.api.execute.mockResolvedValue({ id: "r", console_id: h.c.id, status: "failed",
      error: { code: "command_denied", message: "synthetic rejection" } });
    else h.api.execute.mockRejectedValue(new TypeError("synthetic missing reply"));
    const { done } = await reviewed(h);
    h.state.finishClose(true);
    await done;
    expect(h.api.execute).toHaveBeenCalledTimes(1);
    expect(h.api.closeConsole).not.toHaveBeenCalled();
    expect(h.state.tabs.value).toHaveLength(2);
    expect(h.item.data.closeReceipt).toMatchObject({ sessionId: "session", consoleId: h.c.id, revision: 3, outcome });
    expect(h.item.source.draft).toBe("changed definition");
    expect(h.item.data.sql).toBe("select changed draft");
    if (outcome === "unknown") {
      await h.state.closeTab(h.item);
      expect(h.state.closeDialog.value).toBeNull();
      expect(h.api.execute).toHaveBeenCalledTimes(1);
    }
  });
  it.each(["active", "failed"])("keeps a SQL transaction on its original connection when the live probe returns %s", async status => {
    const { state, api } = await loaded();
    const query = state.tabs.value[1];
    query.console.transaction = { supported: true, manual: false, state: "idle", revision: 1 };
    query.sql = "select unsaved";
    api.transactionState.mockResolvedValueOnce({ state: status });
    await state.closeTab(query);
    expect(api.transactionState).toHaveBeenCalledWith(query.console.id);
    expect(query.error).toBe("Chen.CloseLifecycle.FinishSqlTransaction");
    expect(state.toast.add).toHaveBeenCalledWith({ title: query.title, description: query.error, color: "warning" });
    expect(state.closeDialog.value).toBeNull();
    expect(state.tabs.value).toContain(query);
    expect(query.sql).toBe("select unsaved");
    expect(query.closeActivity).toBeUndefined();
    expect(query.closeReceipt).toBeUndefined();
    expect(api.execute).not.toHaveBeenCalled();
    expect(api.closeConsole).not.toHaveBeenCalled();
    api.transactionState.mockResolvedValueOnce({ state: "idle" });
    const review = await state.reviewClose([query]);
    expect(review.messages).toEqual(["Chen.GoV1CloseSqlDraft"]);
    expect(review.confirm).toBe("Chen.CloseLifecycle.DiscardClose");
  });

  it("blocks grouped close before rolling back another connection when SQL opened a transaction", async () => {
    const { state, api, item, c } = await loaded();
    const query = state.tabs.value[1];
    query.console.transaction = { supported: true, manual: false, state: "idle", revision: 1 };
    expect(await state.reviewClose(state.queries.value, { includeSchema: true })).toBe(false);
    expect(state.toast.add).toHaveBeenCalledWith({
      title: query.title, description: "Chen.CloseLifecycle.FinishSqlTransaction", color: "warning"
    });
    expect(item.source.draft).toBe("changed definition");
    expect(item.data.sql).toBe("select changed draft");
    expect(c.transaction).toMatchObject({ manual: true, state: "active", revision: 3 });
    expect(api.execute).not.toHaveBeenCalled();
    expect(api.closeConsole).not.toHaveBeenCalled();
    expect(state.tabs.value).toHaveLength(2);
  });

  it.each(["clickhouse", "postgresql"])("handles an automatic %s query at close", async dialect => {
    const { state, api, other } = await loaded();
    state.session.value.dialect = dialect;
    const q = state.tabs.value.find((tab: workspace.ChenWorkspaceTab) => tab.id === other.id);
    q.console.transaction = { supported: dialect !== "clickhouse", manual: false, state: "idle", revision: 1 };
    q.execution = { id: "read", console_id: q.console.id, status: "succeeded" };
    api.transactionState.mockResolvedValue({ state: "unknown" });
    await state.closeTab(q);
    if (dialect === "clickhouse") {
      expect(api.transactionState).not.toHaveBeenCalled();
      expect(api.closeConsole).toHaveBeenCalledWith(q.console.id, undefined);
      expect(state.tabs.value).not.toContain(q);
    } else {
      expect(api.transactionState).toHaveBeenCalledWith(q.console.id);
      expect(api.closeConsole).not.toHaveBeenCalled();
      expect(state.tabs.value).toContain(q);
    }
    expect(api.execute).not.toHaveBeenCalled();
  });

  it.each(["console.updated", "reset", "missing"])("reclaims only confirmed loss on %s and preserves the receipt", async event => {
    const { item, api, c, state } = await loaded();
    const q = item.data;
    const lost = { ...c, state: "lost", transaction: { ...c.transaction, state: "unknown", revision: 4 } };
    q.closeReceipt = { sessionId: "session", consoleId: c.id, requestId: "rollback", revision: 3, outcome: "pending" };
    state.acceptEvent(event === "console.updated" ? { type: event, sequence: 1, data: lost } : {
      type: "reset", sequence: 1, data: { session: state.session.value, consoles: event === "missing" ? [] : [lost] }
    });
    q.closeReceipt.outcome = "unknown";
    q.closeReceipt.executionId = "old-execution";
    const reconnecting = state.reconnect(q);
    await vi.waitFor(() => expect(state.closeDialog.value).not.toBeNull());
    state.finishClose(true);
    await reconnecting;
    expect(api.closeConsole.mock.calls.map(call => call[0])).toEqual(event === "missing" ? [] : [c.id]);
    expect(item.data.console?.id).not.toBe(c.id);
    expect(item.data.closeReceipt).toBeUndefined();
    expect(item.data.history).toHaveLength(1);
    expect(item.data.history?.[0]).toMatchObject({ consoleId: c.id, uncertain: true,
      rollback: { requestId: "rollback", executionId: "old-execution", outcome: "unknown" } });
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("retains the original lost owner when cleanup fails, then retries the same release", async () => {
    const { item, api, c, state } = await loaded();
    const q = item.data;
    state.acceptEvent({ type: "console.updated", sequence: 1, data: { ...c, state: "lost" } });
    api.closeConsole.mockRejectedValueOnce(new Error("lost response"));
    for (const attempt of [1, 2]) {
      const reconnecting = state.reconnect(q);
      await vi.waitFor(() => expect(state.closeDialog.value).not.toBeNull());
      state.finishClose(true);
      await reconnecting;
      expect(api.closeConsole).toHaveBeenCalledTimes(attempt);
      expect(api.openConsole).toHaveBeenCalledTimes(attempt);
      if (attempt === 1) expect(item.data).toBe(q);
    }
    expect(item.data.history).toHaveLength(1);
    expect(item.data.console?.id).not.toBe(c.id);
  });

  it("restores a background program connection on selection without running its SQL", async () => {
    const { item, other, api, state } = await loaded();
    state.activeId.value = other.id;
    state.replaceQueryOwner(item.data, "session");
    expect(item.data.console).toBeNull();
    state.selectTab(item);
    state.selectTab(item);
    await Vue.nextTick();
    expect(item.data.console?.state).toBe("ready");
    expect(api.openConsole).toHaveBeenCalledTimes(2);
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("browses the original table on a new console without replaying SQL", async () => {
    const { state, api, other } = await loaded();
    const q = state.tabs.value.find((tab: workspace.ChenWorkspaceTab) => tab.id === other.id);
    q.kind = "preview";
    q.browseObject = { kind: "table", database: "test", schema: "public", name: "totals" };
    q.console.transaction = { supported: true, manual: false, state: "idle", revision: 2 };
    state.tabs.value[1] = { id: "table", kind: "object", sessionId: "session", object: q.browseObject, section: "data", data: q };
    api.transactionState.mockResolvedValue({ state: "idle" });
    api.browse.mockRejectedValueOnce(new Error("simulated read error"));
    // Nothing to lose on a clean per-tab reconnect: no workspace-replacement warning, no dialog.
    await state.reconnect(q);
    expect(state.closeDialog.value).toBeNull();
    expect(api.browse).toHaveBeenCalledTimes(1);
    expect(api.browse.mock.calls[0]?.slice(0, 3)).toEqual([state.tabs.value[1].data.console.id, "public", "totals"]);
    expect(api.execute).not.toHaveBeenCalled();
  });

  it("keeps the old SQL and result after loss, attaches no old handles and rejects a late submission", async () => {
    const h = await loaded();
    const original = h.item.data;
    let reply!: (value: unknown) => void;
    h.api.execute.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    original.rows = { id: "old-grid", columns: [{ name: "value", data_type: "int" }], rows: [[7]],
      offset: 0, total_rows: 1, truncated: false };
    original.resultSql = "select seven";
    const pending = h.state.submit(original, "select slow", 1);
    h.state.loseConsole(original);
    const reconnecting = h.state.reconnect(original);
    await vi.waitFor(() => expect(h.state.closeDialog.value).not.toBeNull());
    h.state.finishClose(true);
    await reconnecting;
    expect(h.item.data.console!.id).not.toBe(h.c.id);
    expect(h.item.data.sql).toBe("select changed draft");
    expect(h.item.data.history?.[0]).toMatchObject({ consoleId: h.c.id, uncertain: true, rows: [[7]] });
    expect(h.item.data.rows).toBeNull();
    expect(h.item.source.draft).toBe("changed definition");
    reply({ console_id: h.c.id, id: "late", status: "succeeded" });
    await pending;
    expect(h.item.data.execution).toBeNull();
    expect(h.api.execute).toHaveBeenCalledTimes(1);
    expect(h.api.closeConsole).not.toHaveBeenCalled();
  });
});

describe("confirmed DROP on its original object owner", () => {
  it("makes only the committed object read-only and releases its original console once", async () => {
    const { state, item, api } = fixture();
    await Vue.nextTick();
    const c = item.data.console!;
    c.transaction = { supported: true, manual: false, state: "idle", revision: 4 };
    const receipt = { console_id: c.id, id: "drop", status: "succeeded",
      object_plan: { action: "drop", ref: item.object.ref, outcome: "committed" } };
    state.finishProgramExecution(item, { ...receipt, console_id: "another" });
    expect(item.dropState).toBeUndefined();
    state.finishProgramExecution(item, receipt);
    state.finishProgramExecution(item, receipt);
    await Vue.nextTick();
    expect(item.dropState).toBe("removed");
    expect(api.closeConsole.mock.calls).toEqual([[c.id, 4]]);
    expect(item.data.console?.state).toBe("closed");
    await state.ensureProgramConsole(item);
    expect(api.openConsole).toHaveBeenCalledTimes(1);
  });
  it("keeps an uncommitted drop on the same console and restores the page after a rollback", async () => {
    const { state, item, api } = fixture();
    await Vue.nextTick();
    const c = item.data.console!;
    state.finishProgramExecution(item, { console_id: c.id, status: "succeeded",
      object_plan: { action: "drop", ref: item.object.ref, outcome: "staged" } });
    expect(item.dropState).toBe("staged");
    state.finishProgramExecution(item,{console_id:c.id,status:"succeeded",transaction:{outcome:"rolled_back"}});
    expect(item.dropState).toBeUndefined();
    expect(api.closeConsole).not.toHaveBeenCalled();
  });
});

describe("object rename receipts for PostgreSQL", () => {
  async function renameFixture(trigger = false) {
    const { state, item, api } = fixture();
    await Vue.nextTick();
    const c = item.data.console!;
    item.object.oid = 42;
    if (trigger) item.object.ref = { ...item.object.ref, kind: "trigger", table: "invoice" };
    else item.object.ref.input_types = [{ schema: "pg_catalog", name: "int4" }];
    const read = () => state.acceptProgramDefinition(item, {
      ref: item.object.ref, oid: 42, status: "complete", text: `definition of ${item.object.ref.name}`,
      version: `version of ${item.object.ref.name}`
    });
    read();
    const submit = async (name: string, outcome = "staged") => {
      const ref = item.object.ref;
      await state.programAction({ ref, action: "rename" }, item);
      const plan = { ref, action: "rename", plan_id: `rename-${name}`, sql: "ALTER ..." };
      expect(state.applyObjectPlan(item.data, { ...plan, renameTo: name }, c.id)).toBe(true);
      state.dismissProgramPreview();
      expect(api.applyProgram.mock.calls.at(-1)?.slice(0, 2)).toEqual([c.id, plan.plan_id]);
      item.data.busy = false;
      item.data.pending = null;
      return { status: "succeeded", console_id: c.id, object_plan: { ...plan, outcome } };
    };
    const finish = (outcome: string) =>
      state.finishProgramExecution(item, { status: "succeeded", console_id: c.id, transaction: { outcome } });
    return { state, item, c, read, submit, finish };
  }

  it("restores the first identity after two staged renames and keeps a later unsaved edit", async () => {
    const { state, item, c, read, submit, finish } = await renameFixture();
    const original = item.object;
    const baseline = item.source.baseline;
    const title = item.title;
    state.finishProgramExecution(item, await submit("second"));
    read();
    expect(item.title).toBe("second(int4)");
    const last = await submit("third");
    state.updateProgramDraft(item, "new work");
    state.finishProgramExecution(item, last);
    read();
    expect(item.object.ref.name).toBe("third");
    expect(item.source.baseline?.ref.name).toBe("third");
    expect(item.source.draft).toBe("new work");
    expect(item.data.title).toBe("third(int4)");
    finish("rolled_back");
    expect(item.object).toBe(original);
    expect(item.title).toBe(title);
    expect(item.data.title).toBe(title);
    expect(item.source).toEqual({ baseline, draft: "new work" });
    expect(workspace.programDirty(item)).toBe(true);
    expect(item.data.console).toBe(c);
  });

  it("keeps a committed rename across a later rollback and discards a clean staged name", async () => {
    const { state, item, read, submit, finish } = await renameFixture();
    state.finishProgramExecution(item, await submit("saved"));
    read();
    finish("committed");
    state.finishProgramExecution(item, await submit("temporary"));
    read();
    finish("rolled_back");
    expect(item.object).toMatchObject({ oid: 42, ref: { name: "saved" } });
    expect(item.source.draft).toBe("definition of saved");
    expect(workspace.programDirty(item)).toBe(false);
  });

  it("keeps the confirmed OID when rollback precedes the renamed definition read", async () => {
    const { state, item, submit, finish } = await renameFixture();
    delete item.object.oid;
    state.finishProgramExecution(item, await submit("temporary"));
    const lateRead = { ref: item.object.ref, oid: 42, status: "complete", text: "late definition", version: "v2" };
    expect(item.object.oid).toBe(42);
    finish("rolled_back");
    state.acceptProgramDefinition(item, lateRead);
    expect(item.object).toMatchObject({ oid: 42, ref: { name: "check_total" } });
    expect(item.source.draft).toBe("definition of check_total");
    expect(workspace.programDirty(item)).toBe(false);
  });

  it("rebinds the trigger on its parent table only after a matching successful receipt", async () => {
    const { state, item, submit } = await renameFixture(true);
    delete item.object.oid;
    const receipt = await submit("new_trigger", "committed");
    state.finishProgramExecution(item, { ...receipt, console_id: "another" });
    state.finishProgramExecution(item, { ...receipt, object_plan: { ...receipt.object_plan, plan_id: "another" } });
    state.finishProgramExecution(item, { ...receipt, status: "unknown" });
    expect(item.object.ref.name).toBe("check_total");
    state.finishProgramExecution(item, receipt);
    expect(item.object).toMatchObject({ oid: 42, ref: { name: "new_trigger", table: "invoice" } });
    expect(item.title).toBe("invoice · new_trigger");
    expect(item.data.title).toBe(item.title);
  });
});

describe("committed object changes with a failed audit", () => {
  it.each(["create", "edit", "rename", "drop"] as const)(
    "refreshes %s once even when the final audit receipt arrives separately",
    async (action) => {
      const { state, item, api } = fixture();
      const ref = item.object.ref;
      const tab: workspace.ProgramWorkspaceTab = action === "create"
        ? state.openProgram({ ref: { ...ref, name: "" }, label: "new" }, "submitted")
        : item;
      await Vue.nextTick();
      if (action !== "create") tab.object.oid = 42;
      const query = tab.data;
      const c = query.console!;
      c.transaction = { supported: true, manual: false, state: "idle", revision: 4 };
      if (action === "edit") {
        state.acceptProgramDefinition(tab, { ref, oid: 42, status: "complete", text: "old", version: "v1" });
        state.updateProgramDraft(tab, "submitted");
      }
      const saved = { ref, oid: 42, status: "complete", text: "canonical", version: "v2" };
      const read = vi.fn().mockResolvedValue(saved);
      Object.assign(api, { consoleObjectDefinition: read });
      api.consoleObjectDetail.mockResolvedValue({ ref, oid: 42, actions: ["definition"] });
      const plan = { ref, action, plan_id: "ddl", sql: "DDL", renameTo: "renamed" };
      const receipt = {
        id: "ddl-run", console_id: c.id, status: "failed", audit_status: "failed", revision: 2,
        error: { code: "script_partial_failure", message: "audit storage unavailable" },
        result_ids: [], statement_results: [],
        object_plan: { ref, action, plan_id: plan.plan_id, outcome: "committed", steps: [] }
      };
      api.applyProgram.mockResolvedValueOnce({ ...receipt, revision: 1, audit_status: "pending" });
      api.execution.mockResolvedValueOnce(receipt);
      await state.programAction({ ref: tab.object.ref, action }, tab);
      expect(state.applyObjectPlan(query, plan, c.id, state.restoredProgram.value)).toBe(true);
      state.dismissProgramPreview();
      await vi.waitFor(() => expect(query.busy).toBe(false));
      expect(query.error).toBe("");
      expect(query.execution).toMatchObject(receipt);
      expect(state.logs.value.at(-1)).toMatchObject({ level: "error", message: expect.stringContaining("Chen.GoV1Audit_failed") });
      expect(state.programRevision.value).toBe(1);
      expect(workspace.recoverableObjectDraft(query)).toBeUndefined();
      if (action === "create" || action === "edit") {
        expect(tab.createState).toBeUndefined();
        expect(tab.object).toMatchObject({ ref, oid: 42 });
        expect(tab.source).toEqual({ baseline: saved, draft: "canonical" });
        expect(read).toHaveBeenCalledOnce();
        await state.restoreProgram(query);
        expect(state.programIntent.value).toBeNull();
        await state.programAction({ ref: tab.object.ref, action: "edit" }, tab);
        expect(state.applyObjectPlan(query, plan, c.id, state.restoredProgram.value)).toBe(false);
      } else if (action === "rename") {
        expect(tab.object).toMatchObject({ ref: { name: "renamed" }, oid: 42 });
      } else {
        expect(tab.dropState).toBe("removed");
        expect(api.closeConsole).toHaveBeenCalledOnce();
      }
      expect(api.applyProgram).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ["failed", "failed"], ["failed", "partial"], ["failed", "staged"], ["failed", "rolled_back"],
    ["failed", "unknown"], ["unknown", "committed"]
  ])("does not infer a committed drop from status %s and outcome %s", async (status, outcome) => {
    const { state, item, api } = fixture();
    await Vue.nextTick();
    state.acceptExecution(item.data, {
      id: "other", console_id: item.data.console!.id, status, audit_status: "failed",
      error: { code: "script_partial_failure", message: "audit storage unavailable" },
      result_ids: [], statement_results: [],
      object_plan: { action: "drop", plan_id: "drop", ref: item.object.ref, outcome, steps: [] }
    });
    expect(state.programRevision.value).toBe(0);
    expect(item.dropState).toBeUndefined();
    expect(api.closeConsole).not.toHaveBeenCalled();
  });
});
