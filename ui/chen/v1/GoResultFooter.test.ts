import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import source from "./GoResultFooter.vue?raw";
import * as workspace from "./workspace";

const script = compileScript(parse(source).descriptor, { id: "result-footer" });
const { outputText } = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
});
const component = new Function("require", `const exports = {};\n${outputText}\nreturn exports.default;`)(
  (name: string) => {
    if (name === "vue") return Vue;
    if (name === "vue-i18n") return { useI18n: () => ({ t: (key: string, params: unknown) => ({ key, params }) }) };
    if (name === "./workspace") return workspace;
    return {};
  }
);
const scopes: Vue.EffectScope[] = [];
afterEach(() => scopes.splice(0).forEach((scope) => scope.stop()));

function footer(mode: "cache" | "database" | "table") {
  const page = { supported: true, offset: 0, page_size: 50, max_offset: 1000, max_page_size: 100, has_more: true };
  const query = Vue.reactive({
    ...workspace.createQueryTab("test", { database: "db", schema: "" }),
    console: { state: "ready" },
    browseObject: mode === "table" ? { name: "test" } : undefined,
    rows: {
      id: "one",
      rows: [[1]],
      offset: 0,
      total_rows: 100,
      truncated: true,
      next_offset: 50,
      browse: mode === "table" ? page : undefined,
      query_page: mode === "table" ? undefined : { ...page, mode }
    }
  });
  const emit = vi.fn();
  const scope = Vue.effectScope();
  scopes.push(scope);
  const state = scope.run(() => component.setup({ query, session: { state: "ready" } }, { emit, expose: vi.fn() }));
  return { query, state, emit };
}

it("pages a truncated cache locally, including the empty result state", () => {
  const { query, state, emit } = footer("cache");
  expect(state.summary.value.params.total).toBe("100+");
  state.navigate(state.next.value);
  expect(emit).toHaveBeenCalledWith("rows", "one", 50);
  query.rows.rows = [];
  expect(state.summary.value.key).toBe("Chen.GoV1EmptyRows");
});

it.each(["table", "database"] as const)("waits for the %s count and unlock before navigating", async (mode) => {
  const { query, state, emit } = footer(mode);
  const event = mode === "table" ? "browse" : "queryPage";
  expect(state.total.value).toBeUndefined();
  state.goToLastPage();
  expect(emit).toHaveBeenCalledWith(event, expect.objectContaining({ action: "count", source_result_id: "one" }));
  query.busy = true;
  Object.assign(query, {
    [mode === "table" ? "browseCount" : "queryCount"]: { source_result_id: "one", total: "125" }
  });
  await Vue.nextTick();
  expect(emit).toHaveBeenCalledTimes(1);
  query.busy = false;
  await Vue.nextTick();
  expect(emit).toHaveBeenLastCalledWith(event, expect.objectContaining({ offset: 100, source_result_id: "one" }));
});

it("prevents navigation and size changes while edited results await a confirmed refresh", () => {
  const { query, state, emit } = footer("database");
  query.edit.refreshRequired = true;
  state.navigate(50);
  state.goToLastPage();
  state.changeSize(100);
  expect(emit).not.toHaveBeenCalled();
});

it("drops a pending last-page jump when the result changes", async () => {
  const { query, state, emit } = footer("database");
  state.goToLastPage();
  query.rows.id = "two";
  Object.assign(query, { queryCount: { source_result_id: "two", total: "190" } });
  await Vue.nextTick();
  expect(emit).toHaveBeenCalledTimes(1);
});
