import { useDebounceFn } from "@vueuse/core";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { computed, nextTick, ref, watch } from "vue";
import { useListboxNavigation } from "~/composables/useListboxNavigation";
import { useSearchEnter } from "~/composables/useSearchEnter";
import layout from "../../layouts/default.vue?raw";
import source from "./addSessionPopover.vue?raw";

interface SearchNode {
  id: string;
  name: string;
  isParent: false;
  meta: { data: { id: string; name: string; address: string } };
}

function searchNodes(id: string): SearchNode[] {
  return [
    {
      id,
      name: id,
      isParent: false,
      meta: { data: { id, name: id, address: `${id}.example.com` } }
    }
  ];
}

function loadPicker(overrides: Record<string, unknown> = {}) {
  const handlers = new Map<string, () => void>();
  const bus = {
    on: (name: string, handler: () => void) => handlers.set(name, handler),
    emit: (name: string) => handlers.get(name)?.()
  };
  const openLocalShell = vi.fn();
  const focusMode = ref(true);
  const activeWorkspaceMode = ref("tools");
  const exitFocusMode = vi.fn(async () => {
    focusMode.value = false;
  });
  const navigateTo = vi.fn(async () => {
    activeWorkspaceMode.value = "assets";
  });
  const closeSettings = vi.fn();
  const setSidebarCollapsed = vi.fn();
  const scope = {
    exports: {},
    require: () => ({ useUserInfoStore: () => ({}) }),
    ref,
    computed,
    watch,
    nextTick,
    focusMode,
    activeWorkspaceMode,
    exitFocusMode,
    navigateTo,
    closeSettings,
    setSidebarCollapsed,
    useEventBus: () => bus,
    useAssetTree: () => ({}),
    useRecentConnections: () => ({ recentConnections: ref([]) }),
    useAssetIcon: () => () => ({ src: "", fallback: "" }),
    useSavedSessionGroups: () => ({ savedGroups: ref([]) }),
    useWorkspaceTabs: () => ({ openLocalShell }),
    useWorkspaceRestore: () => ({ recentClosedTabs: ref([]), reopenClosedTab: vi.fn() }),
    useI18n: () => ({ t: (key: string) => key }),
    useToast: () => ({}),
    useAppShortcuts: () => ({}),
    isDesktopRuntime: () => true,
    useDebounceFn: (fn: unknown) => fn,
    useSearchEnter,
    useListboxNavigation,
    ...overrides
  };
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1];
  const functions = ["openNewSession", "openAssetWorkspace"].map(
    (name) => layout.match(new RegExp(`^async function ${name}\\([^]*?^}`, "m"))![0]
  );
  const { outputText } = ts.transpileModule(`${script}\n${functions.join("\n")}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });
  const picker = new Function(
    ...Object.keys(scope),
    `${outputText}; return { open, openNewSession, selectLocalShell, search, results, loading, runSearch, openFirstResult, onSearchKeydown, navigation };`
  )(...Object.values(scope));
  return { picker, scope, openLocalShell };
}

it("opens the existing picker after leaving focus/tools, and starts a shell only after selection", async () => {
  const { picker, scope, openLocalShell } = loadPicker();
  expect(picker.open.value).toBe(false);
  await picker.openNewSession();
  expect(scope.exitFocusMode).toHaveBeenCalledOnce();
  expect(scope.closeSettings).toHaveBeenCalledOnce();
  expect(scope.navigateTo).toHaveBeenCalledWith("/");
  expect(scope.setSidebarCollapsed).toHaveBeenCalledWith(false);
  expect(picker.open.value).toBe(true);
  expect(openLocalShell).not.toHaveBeenCalled();
  picker.selectLocalShell();
  expect(picker.open.value).toBe(false);
  expect(openLocalShell).toHaveBeenCalledExactlyOnceWith("AddSession.LocalShell");
});

it("keeps the newest search results when responses arrive out of order", async () => {
  const web = Promise.withResolvers<SearchNode[]>();
  const db = Promise.withResolvers<SearchNode[]>();
  const fetchTree = vi.fn((_kind: string, _parent: unknown, query: string) =>
    query === "web" ? web.promise : db.promise
  );
  const { picker } = loadPicker({
    useAssetTree: () => ({ fetchTree, treeNodeToAsset: (node: SearchNode) => node.meta.data })
  });

  const webSearch = picker.runSearch("web");
  const dbSearch = picker.runSearch("db");
  expect(picker.loading.value).toBe(true);

  db.resolve(searchNodes("db-1"));
  await dbSearch;
  expect(picker.results.value.map((asset: { id: string }) => asset.id)).toEqual(["db-1"]);
  expect(picker.loading.value).toBe(false);

  web.resolve(searchNodes("web-1"));
  await webSearch;
  expect(picker.results.value.map((asset: { id: string }) => asset.id)).toEqual(["db-1"]);
  expect(picker.loading.value).toBe(false);
});

it("ignores an in-flight search after the query is cleared", async () => {
  const web = Promise.withResolvers<SearchNode[]>();
  const fetchTree = vi.fn(() => web.promise);
  const { picker } = loadPicker({
    useAssetTree: () => ({ fetchTree, treeNodeToAsset: (node: SearchNode) => node.meta.data })
  });

  picker.search.value = "web";
  await nextTick();
  expect(fetchTree).toHaveBeenCalledOnce();
  expect(picker.loading.value).toBe(true);

  picker.search.value = "";
  await nextTick();
  expect(picker.results.value).toEqual([]);

  web.resolve(searchNodes("web-1"));
  await vi.waitFor(() => {
    expect(picker.results.value).toEqual([]);
    expect(picker.loading.value).toBe(false);
  });
});

// An open picker whose searches stay pending until the test resolves them by query; connections go to `bus.emit`.
function loadSearchingPicker(overrides: Record<string, unknown> = {}) {
  const searches = new Map<string, PromiseWithResolvers<SearchNode[]>>();
  const fetchTree = vi.fn((_kind: string, _parent: unknown, query: string) => {
    const search = Promise.withResolvers<SearchNode[]>();
    searches.set(query, search);
    return search.promise;
  });
  const bus = { on: vi.fn(), emit: vi.fn() };
  const { picker } = loadPicker({
    require: () => ({ useUserInfoStore: () => ({ getConnectionInfoForAsset: () => null }) }),
    useEventBus: () => bus,
    useAssetTree: () => ({ fetchTree, treeNodeToAsset: (node: SearchNode) => node.meta.data }),
    ...overrides
  });
  picker.open.value = true;
  return { picker, searches, bus };
}

it("connects to the first result of the typed text when Enter is pressed during its search", async () => {
  const { picker, searches, bus } = loadSearchingPicker();

  picker.search.value = "web";
  await nextTick();
  searches.get("web")!.resolve(searchNodes("web-1"));
  await vi.waitFor(() => expect(picker.results.value.map((asset: { id: string }) => asset.id)).toEqual(["web-1"]));

  picker.search.value = "web-2";
  await nextTick();
  const enter = { isComposing: false, repeat: false, preventDefault: vi.fn() };
  picker.openFirstResult(enter);
  expect(enter.preventDefault).toHaveBeenCalled();
  expect(bus.emit).not.toHaveBeenCalled();

  searches.get("web-2")!.resolve(searchNodes("web-2"));
  await vi.waitFor(() =>
    expect(bus.emit).toHaveBeenCalledExactlyOnceWith("workspaceConnectAsset", expect.objectContaining({ id: "web-2" }))
  );
  expect(picker.open.value).toBe(false);
});

const key = (name: string, init: Partial<KeyboardEvent> = {}) =>
  ({ key: name, isComposing: false, repeat: false, preventDefault: vi.fn(), ...init }) as unknown as KeyboardEvent;

it("opens the item chosen with the arrow keys through its own handler", async () => {
  const recentConnections = ref([
    { id: "web-1", name: "web-1" },
    { id: "db-1", name: "db-1" }
  ]);
  const savedGroups = ref([{ id: "g1", title: "Prod", tabs: [{}] }]);
  const openSavedGroup = vi.fn(async () => []);
  const bus = { on: vi.fn(), emit: vi.fn() };
  const { picker, openLocalShell } = loadPicker({
    require: () => ({ useUserInfoStore: () => ({ getConnectionInfoForAsset: () => null }) }),
    useEventBus: () => bus,
    useRecentConnections: () => ({ recentConnections }),
    useSavedSessionGroups: () => ({ savedGroups, openSavedGroup })
  });
  picker.open.value = true;

  const down = key("ArrowDown");
  picker.onSearchKeydown(down);
  expect(down.preventDefault).toHaveBeenCalled();
  expect(picker.navigation.activeKey.value).toBe("group:g1");

  picker.onSearchKeydown(key("ArrowDown"));
  expect(picker.navigation.activeKey.value).toBe("local");
  picker.onSearchKeydown(key("ArrowDown"));
  picker.onSearchKeydown(key("ArrowDown"));
  expect(picker.navigation.activeKey.value).toBe("asset:db-1");
  picker.onSearchKeydown(key("ArrowDown"));
  expect(picker.navigation.activeKey.value).toBe("group:g1");
  picker.onSearchKeydown(key("ArrowUp"));
  expect(picker.navigation.activeKey.value).toBe("asset:db-1");

  picker.onSearchKeydown(key("Enter", { isComposing: true }));
  picker.onSearchKeydown(key("Enter", { repeat: true }));
  expect(bus.emit).not.toHaveBeenCalled();

  const enter = key("Enter");
  picker.onSearchKeydown(enter);
  expect(enter.preventDefault).toHaveBeenCalled();
  expect(bus.emit).toHaveBeenCalledExactlyOnceWith("workspaceConnectAsset", expect.objectContaining({ id: "db-1" }));
  expect(picker.open.value).toBe(false);
  expect(openSavedGroup).not.toHaveBeenCalled();
  expect(openLocalShell).not.toHaveBeenCalled();
});

it("never opens a result of the previous text while the next search is debounced or loading", async () => {
  vi.useFakeTimers();
  try {
    const { picker, searches, bus } = loadSearchingPicker({ useDebounceFn });

    picker.search.value = "web";
    await vi.advanceTimersByTimeAsync(250);
    searches.get("web")!.resolve([...searchNodes("web-1"), ...searchNodes("web-2")]);
    await vi.waitFor(() => expect(picker.results.value).toHaveLength(2));
    picker.onSearchKeydown(key("ArrowDown"));
    picker.onSearchKeydown(key("ArrowDown"));
    expect(picker.navigation.activeKey.value).toBe("asset:web-2");

    picker.search.value = "db";
    await nextTick();
    expect(searches.has("db")).toBe(false);
    expect(picker.loading.value).toBe(false);
    expect(picker.navigation.activeKey.value).toBeNull();
    picker.onSearchKeydown(key("ArrowDown"));
    expect(picker.navigation.activeKey.value).toBeNull();

    picker.onSearchKeydown(key("Enter"));
    await vi.advanceTimersByTimeAsync(250);
    expect(picker.loading.value).toBe(true);
    expect(bus.emit).not.toHaveBeenCalled();

    searches.get("db")!.resolve(searchNodes("db-1"));
    await vi.waitFor(() =>
      expect(bus.emit).toHaveBeenCalledExactlyOnceWith("workspaceConnectAsset", expect.objectContaining({ id: "db-1" }))
    );
  } finally {
    vi.useRealTimers();
  }
});
