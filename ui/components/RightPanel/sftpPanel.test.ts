import type { EffectScope } from "vue";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computed, effectScope, nextTick, onScopeDispose, reactive, ref, toRefs, watch } from "vue";
import { useAssetTree, useAssetTreeSearch } from "~/composables/useAssetTree";
import { isSavedConnectionAvailable } from "~/utils/connection";
import source from "./sftpPanel.vue?raw";

const userInfoStore = reactive({
  loggedIn: true,
  orgId: "org-1",
  currentSite: "root",
  currentAccountId: "account-1",
  currentUser: { userId: "user-1", site: "root" } as { userId: string; site: string } | null,
  getConnectionPreferenceForAsset: vi.fn(),
  getConnectionInfoForAsset: vi.fn()
});

vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: () => userInfoStore }));

function assetPage(id: string, next: string | null = null) {
  return {
    results: [{ id, name: id, address: `${id}.example.com`, is_active: true }],
    next
  };
}

describe("sFTP right-panel asset search", () => {
  let scope: EffectScope;
  const getAuthorizedAssets = vi.fn();
  const getAssetDetailRequest = vi.fn();
  const openSetupSession = vi.fn();
  const handleAssetConnection = vi.fn();
  const addErrorToast = vi.fn();

  function loadPanel() {
    const rightPanelOpen = ref(true);
    const rightPanelTab = ref("sftp");
    const activePaneId = ref("");
    const activeTab = ref();
    const tabs = ref([]);
    const scopeVars = {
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
            createKokoCompactFileAiOwnerId: (paneId: string) => `owner:${paneId}`,
            createKokoCompactFileAiTargetId: (...args: string[]) => `target:${args.join(":")}`,
            disposeKokoFileAiOwner: vi.fn()
          };
        }
        if (id.includes("sftpSessionInline")) {
          return { default: { name: "SftpSessionInline", render: () => null } };
        }
        if (id.includes("useApiRequest")) return { getAssetDetailRequest };
        if (id.includes("utils/connection")) return { isSavedConnectionAvailable };
        if (id.includes("useAssetTree")) {
          return { useAssetTree, useAssetTreeSearch };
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
      watch,
      onUnmounted: onScopeDispose,
      storeToRefs: toRefs,
      useI18n: () => ({ t: (key: string) => key }),
      useErrorToast: () => ({ addErrorToast }),
      useWorkspaceTabs: () => ({ activePaneId, activeTab, tabs, openSetupSession }),
      useRightPanel: () => ({ open: rightPanelOpen, activeTab: rightPanelTab }),
      useWorkspaceSessionDetails: () => ({ getSessionDetails: () => undefined }),
      useAssetAction: () => ({ displayUser: () => "root", handleAssetConnection }),
      isDesktopRuntime: () => false
    };
    const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1] as string;
    const { outputText } = ts.transpileModule(script, {
      compilerOptions: { module: ts.ModuleKind.CommonJS }
    });
    const panel = scope.run(() =>
      new Function(
        ...Object.keys(scopeVars),
        `${outputText}; return { search, searchNodes, searchLoading, searchPayload, selectedAsset, openSearchSftp };`
      )(...Object.values(scopeVars))
    );
    return { panel, rightPanelOpen, rightPanelTab };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal("getAuthorizedAssets", getAuthorizedAssets);
    Object.assign(userInfoStore, {
      loggedIn: true,
      orgId: "org-1",
      currentSite: "root",
      currentAccountId: "account-1",
      currentUser: { userId: "user-1", site: "root" }
    });
    getAuthorizedAssets.mockResolvedValue(assetPage("default-1"));
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns to setup when a searched asset has an SSH account but no SFTP grant", async () => {
    const { panel } = loadPanel();
    panel.selectedAsset.value = { id: "asset", permedAccounts: [{ name: "root" }] };
    getAssetDetailRequest.mockResolvedValueOnce({ permed_accounts: [], permed_protocols: [{ name: "sftp" }] });
    await panel.openSearchSftp();
    expect(getAssetDetailRequest).toHaveBeenCalledWith("asset", "org-1", "sftp");
    expect(openSetupSession).toHaveBeenCalledWith(expect.objectContaining({ permedAccounts: [] }), {
      protocol: "sftp"
    });
    expect(handleAssetConnection).not.toHaveBeenCalled();
  });

  it("keeps the newest results and ignores stale resolves or failures arriving in either order", async () => {
    const web = Promise.withResolvers<unknown>();
    const db = Promise.withResolvers<unknown>();
    const cache = Promise.withResolvers<unknown>();
    getAuthorizedAssets
      .mockReturnValueOnce(web.promise)
      .mockReturnValueOnce(db.promise)
      .mockReturnValueOnce(cache.promise);
    const { panel } = loadPanel();

    panel.search.value = "web";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);

    panel.search.value = "db";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(panel.searchLoading.value).toBe(true);

    // Older request settles before the newer one: must not clear loading or populate stale results.
    web.resolve(assetPage("web-1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(panel.searchNodes.value).toEqual([]);
    expect(panel.searchLoading.value).toBe(true);

    panel.search.value = "cache";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);

    // Newer request finishes first; stale rejection afterward must not overwrite results or toast.
    cache.resolve(assetPage("cache-1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(panel.searchNodes.value.map((node: { id: string }) => node.id)).toEqual(["cache-1"]);
    expect(panel.searchLoading.value).toBe(false);

    db.reject(new Error("stale failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(panel.searchNodes.value.map((node: { id: string }) => node.id)).toEqual(["cache-1"]);
    expect(panel.searchLoading.value).toBe(false);
    expect(addErrorToast).not.toHaveBeenCalled();
  });

  it("immediately cancels loading, pagination, and errors when the keyword is cleared", async () => {
    const pending = Promise.withResolvers<unknown>();
    getAuthorizedAssets.mockReturnValueOnce(pending.promise);
    const { panel } = loadPanel();

    panel.search.value = "web";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(panel.searchLoading.value).toBe(true);

    panel.search.value = "";
    await nextTick();
    expect(panel.searchNodes.value).toEqual([]);
    expect(panel.searchLoading.value).toBe(false);

    pending.resolve(assetPage("web-1", "/next"));
    await vi.advanceTimersByTimeAsync(0);
    expect(getAuthorizedAssets).toHaveBeenCalledOnce();
    expect(panel.searchNodes.value).toEqual([]);
    expect(panel.searchLoading.value).toBe(false);
    expect(addErrorToast).not.toHaveBeenCalled();
  });

  it("cancels pending debounce and in-flight searches when hidden, and resumes when reopened", async () => {
    const pending = Promise.withResolvers<unknown>();
    getAuthorizedAssets.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(assetPage("web-fresh"));
    const { panel, rightPanelOpen, rightPanelTab } = loadPanel();

    // Hide during debounce: request must never fire while hidden.
    panel.search.value = "web";
    await nextTick();
    await vi.advanceTimersByTimeAsync(100);
    rightPanelOpen.value = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(getAuthorizedAssets).not.toHaveBeenCalled();
    expect(panel.searchLoading.value).toBe(false);

    // Reopen: search starts automatically.
    rightPanelOpen.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(getAuthorizedAssets).toHaveBeenCalledOnce();
    expect(panel.searchLoading.value).toBe(true);

    // Switch tab while in-flight: stale failure is ignored and returning retries the search.
    rightPanelTab.value = "session";
    await nextTick();
    expect(panel.searchLoading.value).toBe(false);

    pending.reject(new Error("hidden failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(addErrorToast).not.toHaveBeenCalled();

    rightPanelTab.value = "sftp";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(getAuthorizedAssets).toHaveBeenCalledTimes(2);
    expect(panel.searchNodes.value.map((node: { id: string }) => node.id)).toEqual(["web-fresh"]);
    expect(panel.searchLoading.value).toBe(false);
  });

  it("invalidates in-flight searches on org switch, account switch, logout, and unmount", async () => {
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    const third = Promise.withResolvers<unknown>();
    const fourth = Promise.withResolvers<unknown>();
    getAuthorizedAssets
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
      .mockReturnValueOnce(fourth.promise);
    const { panel } = loadPanel();

    // Org switch cancels stale request and re-queries under the new org.
    panel.search.value = "web";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    userInfoStore.orgId = "org-2";
    await nextTick();
    first.reject(new Error("old org failed"));
    await vi.advanceTimersByTimeAsync(250);
    expect(addErrorToast).not.toHaveBeenCalled();
    expect(getAuthorizedAssets).toHaveBeenCalledTimes(2);

    // Account switch clears search and does not start another request.
    userInfoStore.currentAccountId = "account-2";
    await nextTick();
    second.resolve(assetPage("old-account-asset"));
    await vi.advanceTimersByTimeAsync(250);
    expect(panel.search.value).toBe("");
    expect(panel.searchNodes.value).toEqual([]);
    expect(panel.searchLoading.value).toBe(false);
    expect(getAuthorizedAssets).toHaveBeenCalledTimes(2);

    // Logout clears search and discards the in-flight response.
    panel.search.value = "cache";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(getAuthorizedAssets).toHaveBeenCalledTimes(3);
    userInfoStore.loggedIn = false;
    await nextTick();
    third.resolve(assetPage("logged-out-asset"));
    await vi.advanceTimersByTimeAsync(250);
    expect(panel.search.value).toBe("");
    expect(panel.searchNodes.value).toEqual([]);
    expect(panel.searchLoading.value).toBe(false);

    // Unmount discards in-flight request without reporting errors or fetching next pages.
    userInfoStore.loggedIn = true;
    await nextTick();
    panel.search.value = "db";
    await nextTick();
    await vi.advanceTimersByTimeAsync(250);
    expect(getAuthorizedAssets).toHaveBeenCalledTimes(4);
    scope.stop();
    fourth.reject(new Error("after unmount"));
    await vi.advanceTimersByTimeAsync(0);
    expect(addErrorToast).not.toHaveBeenCalled();
  });
});
