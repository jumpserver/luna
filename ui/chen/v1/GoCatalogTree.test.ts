import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as errorMessages from "~/chen/utils/errorMessages";
import * as sqlDialect from "~/chen/utils/sqlDialect";
import * as catalogIdentity from "./catalogIdentity";
import * as workspace from "./workspace";
import source from "./GoCatalogTree.vue?raw";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupCatalogTree(api: Record<string, any>) {
  const { descriptor } = parse(source);
  // Expose internal bindings via return by compiling with inlineTemplate: false
  const script = compileScript(descriptor, { id: "go-catalog-tree-test", inlineTemplate: false });
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });

  let mountedHook: (() => void) | undefined;
  let beforeUnmountHook: (() => void) | undefined;
  const scrollIntoView = vi.fn();
  const focus = vi.fn();
  const treeEl = {
    scrollTop: 0,
    querySelector: vi.fn(() => ({ scrollIntoView })),
    querySelectorAll: vi.fn(() => [{ focus }])
  };

  const vueWrapper = {
    ...Vue,
    useTemplateRef: (name: string) => {
      if (name === "searchButton") return Vue.ref({ $el: { focus } });
      if (name === "searchInput") return Vue.ref({ focus });
      return Vue.ref(null);
    },
    onMounted: (fn: () => void) => {
      mountedHook = fn;
    },
    onBeforeUnmount: (fn: () => void) => {
      beforeUnmountHook = fn;
    }
  };

  const origUseToast = (globalThis as any).useToast;
  const origUseTemplateRef = (globalThis as any).useTemplateRef;
  (globalThis as any).useToast = () => ({ add: vi.fn() });
  (globalThis as any).useTemplateRef = vueWrapper.useTemplateRef;

  const component = new Function(
    "require",
    "useRuntimeConfig",
    `const exports = {};\n${outputText}\nreturn exports.default;`
  )(
    (name: string) => {
      if (name === "vue") return vueWrapper;
      if (name === "vue-i18n") return { useI18n: () => ({ t: (k: string) => k }) };
      if (name === "~/chen/composables/useChenWorkspacePreferences")
        return { useChenWorkspacePreferences: () => ({ tabTitleFormat: "table", sqlKeywordCase: "upper" }) };
      if (name === "~/chen/utils/errorMessages") return errorMessages;
      if (name === "~/chen/utils/sqlDialect") return sqlDialect;
      if (name === "~/utils/clipboard") return { writeClipboardText: vi.fn() };
      if (name === "./catalogIdentity") return catalogIdentity;
      if (name === "./workspace") return workspace;
      return {};
    },
    () => ({ app: { baseURL: "/luna/" } })
  );

  const props = Vue.reactive({
    api,
    sessionId: "s1",
    dialect: "postgresql",
    database: "db1",
    schema: "public",
    asset: "pg-main",
    ready: true,
    canPaste: true,
    canCopy: true,
    canInsert: true
  });

  const scope = Vue.effectScope();
  let state: any;
  scope.run(() => {
    state = component.setup(props, {
      expose: () => {},
      emit: () => {},
      attrs: {},
      slots: {}
    });
    state.tree.value = treeEl;
  });
  mountedHook?.();

  return {
    props,
    state,
    scrollIntoView,
    treeEl,
    unmount: () => {
      beforeUnmountHook?.();
      scope.stop();
      if (origUseToast === undefined) delete (globalThis as any).useToast;
      else (globalThis as any).useToast = origUseToast;
      if (origUseTemplateRef === undefined) delete (globalThis as any).useTemplateRef;
      else (globalThis as any).useTemplateRef = origUseTemplateRef;
    }
  };
}

describe("database search in GoCatalogTree", () => {
  it("groups table commands without leaving empty groups on other nodes", () => {
    const h = setupCatalogTree({ catalogDatabases: () => new Promise(() => {}) });
    try {
      const table = h.state.entry({ database: "db1", schema: "public", name: "t", kind: "table" });
      const groups = h.state.menu(table);
      expect(groups.map((group: unknown[]) => group.length)).toEqual([3, 4, 3, 1]);
      expect(groups[0][2].label).toBe("Chen.GoV1InsertName");
      expect(groups[2][0].label).toBe("Chen.GoV1GenerateSelect");
      expect(h.state.menu(h.state.root.value).every((group: unknown[]) => group.length)).toBe(true);
    } finally {
      h.unmount();
    }
  });

  it("resumes loading remaining database pages when search starts during initial root load", async () => {
    const page1 = deferred<any>();
    const page2 = deferred<any>();
    const catalogDatabases = vi.fn().mockReturnValueOnce(page1.promise).mockReturnValueOnce(page2.promise);
    const catalogSchemas = vi.fn(async () => ({ items: [], has_more: false }));
    const catalogObjects = vi.fn(async () => ({ items: [], has_more: false }));

    const h = setupCatalogTree({ catalogDatabases, catalogSchemas, catalogObjects });
    try {
      expect(h.state.root.value.loading).toBe(true);
      await h.state.toggleSearch();
      h.state.search.value = "analytics";
      await Vue.nextTick();

      page1.resolve({
        database: "db1",
        schema: "public",
        items: [{ name: "db1" }],
        next_cursor: "c2",
        has_more: true
      });
      await Vue.nextTick();
      await Promise.resolve();
      await Promise.resolve();

      expect(catalogDatabases).toHaveBeenCalledTimes(2);
      expect(catalogDatabases).toHaveBeenLastCalledWith("s1", "c2", expect.any(AbortSignal));

      page2.resolve({
        database: "db1",
        schema: "public",
        items: [{ name: "analytics_prod" }],
        has_more: false
      });
      await Vue.nextTick();
      await Promise.resolve();

      expect(h.state.databaseMatches.value.map((n: any) => n.label)).toEqual(["analytics_prod"]);
    } finally {
      h.unmount();
    }
  });

  it("opens database on Enter during search and expands a collapsed root connection node", async () => {
    const catalogDatabases = vi.fn(async () => ({
      database: "db1",
      schema: "public",
      items: [{ name: "db1" }, { name: "orders" }],
      has_more: false
    }));
    const catalogSchemas = vi.fn(async () => ({ items: [{ name: "public" }], has_more: false }));
    const catalogObjects = vi.fn(async () => ({ items: [], has_more: false }));

    const h = setupCatalogTree({ catalogDatabases, catalogSchemas, catalogObjects });
    try {
      await Vue.nextTick();
      await Promise.resolve();

      // Collapse the root connection node before opening search.
      h.state.root.value.expanded = false;
      await h.state.toggleSearch();
      h.state.search.value = "orders";
      await Vue.nextTick();

      const match = h.state.databaseMatches.value[0];
      expect(match?.label).toBe("orders");

      await h.state.keydown({ key: "Enter", shiftKey: false, preventDefault: vi.fn() } as any, match);
      await Vue.nextTick();
      await Vue.nextTick();
      await Promise.resolve();

      expect(h.state.searchOpen.value).toBe(false);
      expect(h.state.root.value.expanded).toBe(true);
      expect(match.expanded).toBe(true);
      expect(h.state.selected.value).toBe(match.id);
      expect(h.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    } finally {
      h.unmount();
    }
  });

  it("aborts database pagination cleanly on unmount without requesting another page", async () => {
    const page2 = deferred<any>();
    const catalogDatabases = vi
      .fn()
      .mockResolvedValueOnce({
        database: "db1",
        schema: "public",
        items: [{ name: "db1" }],
        next_cursor: "c2",
        has_more: true
      })
      .mockImplementationOnce((_sid, _cursor, signal: AbortSignal) => {
        signal.addEventListener("abort", () => page2.reject(new DOMException("Aborted", "AbortError")));
        return page2.promise;
      });
    const catalogSchemas = vi.fn(async () => ({ items: [], has_more: false }));
    const catalogObjects = vi.fn(async () => ({ items: [], has_more: false }));

    const h = setupCatalogTree({ catalogDatabases, catalogSchemas, catalogObjects });
    await Vue.nextTick();
    await Promise.resolve();

    await h.state.toggleSearch();
    h.state.search.value = "prod";
    await Vue.nextTick();
    await Promise.resolve();

    expect(catalogDatabases).toHaveBeenCalledTimes(2);
    h.unmount();
    await Promise.resolve();
    await Promise.resolve();
    expect(catalogDatabases).toHaveBeenCalledTimes(2);
  });
});
