import ts from "typescript";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiModule from "./api";
import type { GoProgramDetail, GoProgramPlan } from "./api";
import * as identity from "./catalogIdentity";
import * as actions from "./programActions";
import * as invocation from "./programInvocation";
import source from "./GoProgramInvokePanel.vue?raw";

const compiled = compileScript(parse(source).descriptor, { id: "invoke-confirmation", inlineTemplate: false });
const { outputText } = ts.transpileModule(compiled.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const component = new Function("require", `const exports={};\n${outputText}\nreturn exports.default;`)(
  (name: string) => {
    if (name === "vue") return { ...Vue, onBeforeUnmount: () => {} };
    if (name === "vue-i18n") return { useI18n: () => ({ t: (key: string) => key }) };
    if (name === "./programInvocation") return invocation;
    if (name === "./programActions") return actions;
    if (name === "./catalogIdentity") return identity;
    if (name === "./api") return apiModule;
    if (name === "~/chen/utils/errorMessages") return { chenErrorText: (cause: Error) => cause.message };
    throw new Error(name);
  }
);
const scopes: Vue.EffectScope[] = [];
afterEach(() => scopes.splice(0).forEach((scope) => scope.stop()));
const detail: GoProgramDetail = { ref: { database: "db", schema: "db", kind: "function", name: "score" },
  parameters: [{ mode: "IN", name: "n", position: 1, data_type: "INT" }], actions: ["invoke"], properties: {} };
function form(effect: GoProgramPlan["invoke_effect"], implicit = false) {
  const draft = invocation.newInvokeDraft(detail, "mysql");
  draft.arguments[0]!.value = "7";
  const plan: GoProgramPlan = { action: "invoke", ref: detail.ref, sql: "SELECT ...", steps: [{ sql: "SELECT ..." }], manual: true,
    transaction_revision: 4, invoke_effect: effect, plan_id: "one", requires_implicit_commit: implicit, expires_at: new Date(Date.now() + 30_000).toISOString() };
  const previewProgram = vi.fn(async () => plan);
  const props = Vue.reactive({ api: { previewProgram }, consoleId: "bound", dialect: "mysql", revision: 4, detail,
    sourceText: "definition", draft, allowed: true, disabled: false, canPaste: true });
  const emit = vi.fn();
  const scope = Vue.effectScope();
  scopes.push(scope);
  const state = scope.run(() => component.setup(props, { emit, expose: vi.fn() }));
  return { props, previewProgram, state, emit };
}
describe("routine execution controls", () => {
  it("previews locally, validates missing numeric input and directly submits only the server-verified safe plan", async () => {
    const { props, previewProgram, state, emit } = form("verified_calculation");
    state.showSQL.value = true;
    expect(state.logicalSQL.value).toContain("(7)");
    props.draft.arguments[0]!.value = "";
    const input = { focus: vi.fn(), select: vi.fn() };
    state.rememberField(0, { inputRef: input });
    await state.prepare();
    expect(input.focus).toHaveBeenCalledOnce();
    expect(previewProgram).not.toHaveBeenCalled();
    props.draft.arguments[0]!.value = "8";
    expect(state.logicalSQL.value).toContain("(8)");
    await state.prepare();
    expect(previewProgram).toHaveBeenCalledOnce();
    const invokes = emit.mock.calls.filter(([event]) => event === "invoke");
    expect(invokes).toHaveLength(1);
    expect(invokes[0]![2].arguments).toEqual([{ mode: "value", value: "8" }]);
    expect(invokes[0]![4]).toBe(false);
  });
  it("requires a fresh confirmation for unknown effects and revokes consent when parameters or transactions change", async () => {
    const { state, props, emit } = form("unknown", true);
    await state.prepare();
    expect(state.preview.value.plan_id).toBe("one");
    state.confirm();
    expect(emit).not.toHaveBeenCalled();
    state.confirmImplicit.value = true;
    props.draft.arguments[0]!.value = "8";
    expect(state.preview.value).toBeNull();
    expect(state.confirmImplicit.value).toBe(false);
    await state.prepare();
    state.invalidate();
    expect(emit).not.toHaveBeenCalled();
    await state.prepare();
    state.confirmImplicit.value = true;
    state.confirm();
    expect(emit.mock.calls.filter(([event]) => event === "invoke")).toHaveLength(1);
    expect(emit.mock.calls[0]![4]).toBe(true);
    props.revision = 5;
    await state.prepare();
    expect(state.error.value).toBe("Chen.ProgramExpired");
    expect(state.preview.value).toBeNull();
  });
});
