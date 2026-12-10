import ts from "typescript";
import { expect, it, vi } from "vitest";
import { computed, ref } from "vue";
import source from "./sftpPanel.vue?raw";

type SearchNode = {
  id: string;
  name: string;
  isParent: false;
  meta: { data: { id: string; name: string; address: string } };
};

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

function loadPanel(overrides: Record<string, unknown> = {}) {
  const loggedIn = ref(true);
  const currentAccountId = ref("account-1");
  const currentUser = ref({ userId: "user-1", site: "root" });
  const rightPanelOpen = ref(true);
  const rightPanelTab = ref("sftp");
  const activePaneId = ref("");
  const activeTab = ref();
  const tabs = ref([]);
  const userInfoStore = {
    getConnectionPreferenceForAsset: vi.fn(),
    getConnectionInfoForAsset: vi.fn()
  };
  const scope = {
    exports: {},
    require: (id: string) => {
      if (id.includes("sftpSessionCache")) {
        return {
          compactSftpCacheIdentity: (item: { paneId: string }) => item.paneId,
          nextSftpSessionCache: () => []
        };
      }
      if (id === "#koko") {
        return { KokoFileManagerSessionSurface: { name: "KokoFileManagerSessionSurface", render: () => null } };
      }
      if (id.includes("useFileAiSessions")) {
        return {
          createKokoCompactFileAiOwnerId: (id: string) => `owner:${id}`,
          createKokoCompactFileAiTargetId: (...args: string[]) => `target:${args.join(":")}`,
          disposeKokoFileAiOwner: vi.fn()
        };
      }
      if (id.includes("sftpSessionInline")) {
        return { default: { name: "SftpSessionInline", render: () => null } };
      }
      if (id.includes("useConnectMethods")) {
        return { SFTP_FILE_MANAGER_VALUE: "sftp-file-manager" };
      }
      if (id.includes("userInfo")) {
        return { useUserInfoStore: () => userInfoStore };
      }
      return {};
    },
    ref,
    computed,
    watch: vi.fn(),
    onUnmounted: vi.fn(),
    storeToRefs: () => ({ loggedIn, currentAccountId, currentUser }),
    useI18n: () => ({ t: (key: string) => key }),
    useErrorToast: () => ({ addErrorToast: vi.fn() }),
    useWorkspaceTabs: () => ({ activePaneId, activeTab, tabs }),
    useRightPanel: () => ({ open: rightPanelOpen, activeTab: rightPanelTab }),
    useWorkspaceSessionDetails: () => ({ getSessionDetails: () => undefined }),
    useAssetTree: () => ({ fetchTree: vi.fn(), treeNodeToAsset: (node: SearchNode) => node.meta.data }),
    useAssetAction: () => ({ displayUser: () => "root", handleAssetConnection: vi.fn() }),
    isDesktopRuntime: () => false,
    useDebounceFn: (fn: unknown) => fn,
    ...overrides
  };
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1] as string;
  const { outputText } = ts.transpileModule(script, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });
  const panel = new Function(
    ...Object.keys(scope),
    `${outputText}; return { search, searchAssets, searchNodes, searchLoading, rightPanelOpen, rightPanelTab };`
  )(...Object.values(scope));
  return { panel, rightPanelOpen, rightPanelTab };
}

it("keeps the newest SFTP search results when responses arrive out of order", async () => {
  const web = Promise.withResolvers<SearchNode[]>();
  const db = Promise.withResolvers<SearchNode[]>();
  const fetchTree = vi.fn((_kind: string, _parent: unknown, query: string) =>
    query === "web" ? web.promise : db.promise
  );
  const { panel } = loadPanel({
    useAssetTree: () => ({ fetchTree, treeNodeToAsset: (node: SearchNode) => node.meta.data })
  });

  const webSearch = panel.searchAssets("web");
  const dbSearch = panel.searchAssets("db");
  expect(panel.searchLoading.value).toBe(true);

  db.resolve(searchNodes("db-1"));
  await dbSearch;
  expect(panel.searchNodes.value.map((node: SearchNode) => node.id)).toEqual(["db-1"]);
  expect(panel.searchLoading.value).toBe(false);

  web.resolve(searchNodes("web-1"));
  await webSearch;
  expect(panel.searchNodes.value.map((node: SearchNode) => node.id)).toEqual(["db-1"]);
  expect(panel.searchLoading.value).toBe(false);
});

it("ignores an in-flight SFTP search after the keyword is cleared", async () => {
  const web = Promise.withResolvers<SearchNode[]>();
  const fetchTree = vi.fn(() => web.promise);
  const { panel } = loadPanel({
    useAssetTree: () => ({ fetchTree, treeNodeToAsset: (node: SearchNode) => node.meta.data })
  });

  const pending = panel.searchAssets("web");
  expect(panel.searchLoading.value).toBe(true);

  panel.search.value = "";
  await panel.searchAssets("");
  expect(panel.searchNodes.value).toEqual([]);
  expect(panel.searchLoading.value).toBe(false);

  web.resolve(searchNodes("web-1"));
  await pending;
  expect(panel.searchNodes.value).toEqual([]);
  expect(panel.searchLoading.value).toBe(false);
});
