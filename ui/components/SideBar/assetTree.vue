<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { WorkspaceUiAssetCandidate } from "~/composables/useWorkspaceUiAutomation";
import type { AssetItem, AssetTreeKind, AssetTreeNode, AssetTreeSearchTarget } from "~/types";
import { useElementSize, useResizeObserver } from "@vueuse/core";
import {
  applyAssetRename,
  assetTreeAssetId,
  assetTreeCheckStates,
  authorizationTreeMetricId,
  canCheckAssetTreeNode,
  collectAssetTreeBranch,
  fetchFavoriteTreeChildren,
  hasAssetName,
  isAssetTreeBranch as isBranchNode,
  registerAssetNameLookup,
  TREE_SEARCH_LIMIT,
  unwrapTypeTreeRoot,
  useAssetTree,
  useAssetTreeSearch
} from "~/composables/useAssetTree";
import { workspaceTourArmed, workspaceTourCompleted } from "~/composables/useWorkspaceTour";
import { toWorkspaceUiAssetCandidate } from "~/composables/useWorkspaceUiAutomation";
import { useUserInfoStore } from "~/store/modules/userInfo";
import {
  authorizationTreeHasLoadedNodes,
  buildWorkspaceTourDemoTree,
  isWorkspaceTourDemoNode,
  shouldShowWorkspaceTourDemoTree
} from "~/utils/workspaceTour";

const props = defineProps<{
  search: string;
  searchTarget?: AssetTreeSearchTarget;
  searchFavorites?: boolean;
  open?: boolean;
  hideHeader?: boolean;
}>();

const emit = defineEmits<{
  select: [asset: AssetItem];
  contextmenu: [asset: AssetItem, event: MouseEvent];
  toggle: [];
  openMultiple: [assets: AssetItem[]];
  favoriteMultiple: [assets: AssetItem[], folderId: string | null];
}>();

type PanelKind = Exclude<AssetTreeKind, "search">;
type BatchAction = "open" | "favorite";

const RECENT_NODE_ID = "__recent_connections__";
const BATCH_CONNECTION_LIMIT = 20;

const { t } = useI18n();
const toast = useToast();
const { addErrorToast } = useErrorToast();
const userInfoStore = useUserInfoStore();
const { currentAccountId, currentSite, currentUser, loggedIn, orgId } = storeToRefs(userInfoStore);
const sessionReady = useClientSessionReady(() => currentAccountId.value);
const assetAccessReady = computed(() => loggedIn.value && sessionReady.value);
const { assetTreeOrder, uiFontSize } = useSettingManager();
const treeContext = computed(() =>
  JSON.stringify([currentAccountId.value, currentSite.value, orgId.value, assetTreeOrder.value])
);
const { fetchAuthorizationTreeMetrics, fetchAuthorizationTreePage, fetchTree, fetchTypeTreePage, treeNodeToAsset } =
  useAssetTree(assetTreeOrder);
const {
  clearRecentConnections,
  recentConnections,
  load: loadRecentConnections,
  renameRecentConnection
} = useRecentConnections();
const workspaceUiAutomationHost = useWorkspaceUiAutomationHost();
const {
  currentCommand: workspaceUiCommand,
  focusedAsset: workspaceFocusedAsset,
  rejectCommand: rejectWorkspaceUiCommand,
  reportFocusedAsset: reportWorkspaceFocusedAsset,
  reportSearchResults: reportWorkspaceSearchResults,
  searchQuery: workspaceSearchQuery
} = workspaceUiAutomationHost;
const activeTreeKind = ref<PanelKind>("authorization");
const recentNodeOpen = ref(false);
const authorizationNodes = ref<AssetTreeNode[]>([]);
const typeNodes = ref<AssetTreeNode[]>([]);
registerAssetNameLookup(
  (name, excludeId) =>
    hasAssetName(authorizationNodes.value, name, excludeId) || hasAssetName(typeNodes.value, name, excludeId)
);
const rootState = reactive<Record<PanelKind, "idle" | "loading" | "loaded" | "failed">>({
  authorization: "idle",
  type: "idle"
});
const loading = computed(() => rootState[activeTreeKind.value] === "loading");
const authorizationLoaded = computed(() => rootState.authorization === "loaded");
const tourDemoNodes = ref<AssetTreeNode[]>([]);
const batchMode = ref(false);
const batchAction = ref<BatchAction>("open");
const batchFavoriteMenuOpen = ref(false);
const checkedAssets = shallowRef(new Map<string, AssetItem>());
const batchCheckPending = ref(false);
let batchSelectionEpoch = 0;
const pendingNodePages = new WeakMap<AssetTreeNode, { epoch: number; promise: Promise<void> }>();
const nodeMenuVisible = ref(false);
const nodeMenuPosition = ref({ x: 0, y: 0 });
const nodeMenuTarget = ref<{ node: AssetTreeNode; kind: PanelKind } | null>(null);
const treeScrollRef = useTemplateRef<HTMLElement>("treeScroll");
let treeRequestEpoch = 0;
let loadedTreeContext = "";
let countQueue: Set<AssetTreeNode> | undefined;
const isTreeRequestCurrent = (epoch: number) =>
  epoch === treeRequestEpoch && assetAccessReady.value && loadedTreeContext === treeContext.value;
let lastErrorSignature = "";
let lastErrorAt = 0;
let autoPageLoadFrame: number | null = null;

const showTourDemoTree = computed(() =>
  shouldShowWorkspaceTourDemoTree({
    authorizationLoaded: authorizationLoaded.value,
    hasLoadedNodes: authorizationTreeHasLoadedNodes(authorizationNodes.value),
    tourCompleted: workspaceTourCompleted.value,
    tourArmed: workspaceTourArmed.value
  })
);

const activeTree = computed(() => {
  if (activeTreeKind.value === "authorization") {
    return {
      label: t("Menu.AuthorizedTree"),
      nodes: [buildRecentConnectionsNode(), ...tourDemoNodes.value, ...authorizationNodes.value]
    };
  }

  return { label: t("Menu.TypeTree"), nodes: typeNodes.value };
});

// Recent connections is always prepended, so the tree is never "empty" while
// Default and other first-level nodes are still in flight. Keep the spinner
// until that first paint can include them.
const showTreeLoading = computed(() => {
  if (activeTreeKind.value === "authorization") return loading.value;
  return loading.value && typeNodes.value.length === 0;
});

watch(
  showTourDemoTree,
  (show) => {
    if (show) {
      if (tourDemoNodes.value.length === 0) tourDemoNodes.value = buildWorkspaceTourDemoTree((key) => t(key));
      return;
    }
    tourDemoNodes.value = [];
  },
  { immediate: true }
);

const isRecentRootNode = (node: AssetTreeNode) => node.id === RECENT_NODE_ID;

const assetItemToTreeNode = (asset: AssetItem, level: number): AssetTreeNode => ({
  id: `recent-${asset.id}`,
  key: asset.id,
  name: asset.name,
  title: asset.address,
  level,
  meta: {
    data: {
      id: asset.id,
      name: asset.name,
      address: asset.address,
      org_id: asset.org_id,
      platform: asset.platform,
      icon_url: asset.icon_url,
      zone: asset.zone,
      category: asset.category,
      type: asset.type,
      is_active: asset.isActive !== false,
      comment: asset.comment,
      permedProtocols: asset.permedProtocols,
      permedAccounts: asset.permedAccounts
    }
  }
});

function buildRecentConnectionsNode(): AssetTreeNode {
  return {
    id: RECENT_NODE_ID,
    key: RECENT_NODE_ID,
    name: t("Menu.RecentConnections"),
    isParent: true,
    open: recentNodeOpen.value,
    loaded: true,
    level: 0,
    children: recentConnections.value.map((asset) => assetItemToTreeNode(asset, 1)),
    meta: { type: "recent-connections" }
  };
}

const treeSwitchLabel = computed(() =>
  activeTreeKind.value === "authorization" ? t("Tree.SwitchToType") : t("Tree.SwitchToAuthorization")
);
const checkedCount = computed(() => checkedAssets.value.size);
const branchCheckStates = computed(() =>
  batchMode.value ? assetTreeCheckStates(activeTree.value.nodes, checkedAssets.value) : undefined
);
const { folders: favoriteFolders, rootAssets: favoriteRootAssets, load: loadFavoriteFolders } = useFavoriteFolders();
const favoriteRootAssetCount = computed(() =>
  getFavoriteRootAssetCount(favoriteFolders.value, favoriteRootAssets.value)
);
const batchFavoriteFolderMenuItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t("Favorite.All"),
    type: "label",
    favoriteFolderTree: true,
    favoriteFolders: favoriteFolders.value,
    favoriteRootAssetCount: favoriteRootAssetCount.value,
    class: "w-max min-w-full p-0",
    ui: {
      itemWrapper: "w-full min-w-max overflow-visible",
      itemLabel: "w-full overflow-visible"
    }
  }
]);
const startBatchMode = (action: BatchAction) => {
  batchAction.value = action;
  batchMode.value = true;
  batchFavoriteMenuOpen.value = false;
  resetBatchSelection();
};

function resetBatchSelection() {
  batchSelectionEpoch += 1;
  batchCheckPending.value = false;
  checkedAssets.value = new Map();
}

function closeBatchMode() {
  batchMode.value = false;
  batchFavoriteMenuOpen.value = false;
  resetBatchSelection();
}
const batchMenuItems = computed(() => [
  [
    {
      label: t("Tree.OpenMultiple"),
      icon: "i-lucide-list-checks",
      onSelect: () => startBatchMode("open")
    },
    {
      label: t("Tree.FavoriteMultiple"),
      icon: "i-lucide-star",
      onSelect: () => startBatchMode("favorite")
    }
  ]
]);

const removeFavoriteNodes = (nodes: AssetTreeNode[]): AssetTreeNode[] =>
  nodes
    .filter((node) => node.id.toLowerCase() !== "favorite" && node.key?.toLowerCase() !== "favorite")
    .map((node) => ({
      ...node,
      children: node.children?.length ? removeFavoriteNodes(node.children) : node.children
    }));

const reportError = (error: unknown) => {
  if (!assetAccessReady.value) return;

  const title = t("Asset.GetAssetFailed");
  const description = error instanceof Error ? error.message : String(error);
  const signature = `${title}::${description}`;
  const now = Date.now();

  if (signature === lastErrorSignature && now - lastErrorAt < 1500) {
    return;
  }

  lastErrorSignature = signature;
  lastErrorAt = now;

  addErrorToast({
    title,
    description,
    icon: "i-lucide-circle-alert"
  });
};

const loadAuthorizationNodeCounts = async (nodes: AssetTreeNode[]) => {
  if (!assetAccessReady.value) return;
  const requestEpoch = treeRequestEpoch;
  const batch = countQueue ?? new Set<AssetTreeNode>();
  const visit = (items: AssetTreeNode[]) => {
    for (const node of items) {
      if ((node.meta?.type === "node" || node.isParent) && node.assetCount == null) batch.add(node);
      if (node.children?.length) visit(node.children);
    }
  };
  visit(nodes);
  if (!batch.size || countQueue === batch) return;

  // The parent roll-up also caches its descendants. Combine clicks received
  // during that scan without holding up any node or asset page.
  countQueue = batch;
  while (batch.size && isTreeRequestCurrent(requestEpoch)) {
    const pending = [...batch];
    try {
      const counts = await fetchAuthorizationTreeMetrics(pending);
      if (isTreeRequestCurrent(requestEpoch)) {
        for (const node of pending) node.assetCount = counts.get(authorizationTreeMetricId(node)) ?? null;
      }
    } catch (error) {
      if (isTreeRequestCurrent(requestEpoch)) console.warn("Failed to load authorization tree metrics", error);
    } finally {
      for (const node of pending) batch.delete(node);
    }
  }
  if (countQueue === batch) countQueue = undefined;
};

const loadRoot = async (kind: PanelKind, requestEpoch: number) => {
  if (!isTreeRequestCurrent(requestEpoch) || rootState[kind] === "loading") return;
  if (rootState[kind] === "loaded") {
    // A lock can interrupt counts after the tree has already been displayed.
    if (kind === "authorization") void loadAuthorizationNodeCounts(authorizationNodes.value);
    return;
  }
  rootState[kind] = "loading";
  if (kind === "authorization") loadRecentConnections();
  try {
    const rootPage = kind === "authorization" ? await fetchAuthorizationTreePage() : null;
    const nodes = rootPage?.nodes || (await fetchTree(kind));
    if (!isTreeRequestCurrent(requestEpoch)) return;
    if (kind === "authorization") {
      authorizationNodes.value = removeFavoriteNodes(nodes);
      const roots = authorizationNodes.value;

      // A concrete organization opens only its organization root. Global
      // organization and special branches such as Ungrouped stay collapsed.
      if (!currentUser.value?.org?.is_root) {
        await Promise.all(
          roots
            .filter((node) => node.meta?.data?.is_root === true)
            .map(async (node) => {
              if (!node.open) await toggleNode(node, kind, { deferCounts: true });
            })
        );
      }
      // Count the root and its first page together so both requests don't
      // scan the same subtree concurrently on a cold cache.
      if (isTreeRequestCurrent(requestEpoch)) void loadAuthorizationNodeCounts(roots);
    } else {
      typeNodes.value = unwrapTypeTreeRoot(nodes);
    }
    if (isTreeRequestCurrent(requestEpoch)) rootState[kind] = "loaded";
  } catch (error) {
    if (isTreeRequestCurrent(requestEpoch)) {
      rootState[kind] = "failed";
      reportError(error);
    }
  }
};

function resetRootRequests(resetAll: boolean) {
  treeRequestEpoch += 1;
  countQueue = undefined;
  for (const kind of ["authorization", "type"] as const) {
    if (resetAll || rootState[kind] === "loading") rootState[kind] = "idle";
  }
}

const refresh = async () => {
  if (!assetAccessReady.value) return;
  resetRootRequests(true);
  resetBatchSelection();
  await loadRoot(activeTreeKind.value, treeRequestEpoch);
};

const reloadRoot = (kind: PanelKind) => {
  if (!assetAccessReady.value) return;
  resetRootRequests(false);
  rootState[kind] = "idle";
  void loadRoot(kind, treeRequestEpoch);
};

const switchTreeKind = () => {
  activeTreeKind.value = activeTreeKind.value === "authorization" ? "type" : "authorization";
  closeBatchMode();
  if (!props.search.trim()) void loadRoot(activeTreeKind.value, treeRequestEpoch);
  scheduleAutoPageLoad();
};

async function toggleNode(node: AssetTreeNode, kind: PanelKind, options?: { deferCounts?: boolean }) {
  if (!assetAccessReady.value) return;
  const requestEpoch = treeRequestEpoch;
  if (isWorkspaceTourDemoNode(node.id)) {
    node.open = !node.open;
    return;
  }

  if (isRecentRootNode(node)) {
    recentNodeOpen.value = !recentNodeOpen.value;
    if (recentNodeOpen.value) loadRecentConnections();
    return;
  }

  if (node.open) {
    node.open = false;
    scheduleAutoPageLoad();
    return;
  }

  if (!node.loaded) {
    try {
      await loadNodePage(node, kind);
    } catch (error) {
      if (isTreeRequestCurrent(requestEpoch)) reportError(error);
      return;
    }
  }

  if (!isTreeRequestCurrent(requestEpoch)) return;
  node.open = true;
  if (kind === "authorization" && !options?.deferCounts && !props.search.trim())
    void loadAuthorizationNodeCounts(node.children || []);
  await nextTick();
  scheduleAutoPageLoad();
}

function updateNodePagination(node: AssetTreeNode, nextPage: AssetTreeNode["nextPage"], appendedCount: number) {
  node.nextPage = nextPage;
  if (!nextPage) {
    node.nextPageTriggerIndex = undefined;
    return;
  }

  const total = node.children?.length || 0;
  node.nextPageTriggerIndex = Math.max(1, total - Math.floor(appendedCount / 2));
}

function loadNodePage(node: AssetTreeNode, kind: PanelKind): Promise<void> {
  if (!assetAccessReady.value) return Promise.resolve();
  const requestEpoch = treeRequestEpoch;
  const pending = pendingNodePages.get(node);
  if (pending?.epoch === requestEpoch) return pending.promise;
  const isCurrent = () => isTreeRequestCurrent(requestEpoch);

  const nextPage = node.nextPage || undefined;
  node.loading = !node.loaded;
  node.loadingMore = Boolean(nextPage);
  const request = (async () => {
    try {
      const page = props.searchFavorites
        ? { nodes: await fetchFavoriteTreeChildren(node), nextPage: null }
        : kind === "authorization"
          ? await fetchAuthorizationTreePage(node, nextPage, { isCurrent, deferAssets: true })
          : await fetchTypeTreePage(node, nextPage, { isCurrent });
      if (!isCurrent()) return;
      if (
        nextPage &&
        page.nextPage?.phase === nextPage.phase &&
        page.nextPage.nodeCursor === nextPage.nodeCursor &&
        page.nextPage.assetOffset === nextPage.assetOffset
      ) {
        throw new Error("Asset tree pagination did not advance");
      }
      const existing = nextPage ? node.children || [] : [];
      const knownIds = new Set(existing.map((child) => child.id));
      const pageNodes = kind === "authorization" ? removeFavoriteNodes(page.nodes) : page.nodes;
      const appended = pageNodes.filter((child) => !knownIds.has(child.id));
      node.children = [...existing, ...appended];
      node.loaded = true;
      updateNodePagination(node, page.nextPage, appended.length);
      if (kind === "authorization" && node.open && !props.search.trim()) {
        void loadAuthorizationNodeCounts(node.children.slice(existing.length));
      }
    } finally {
      if (pendingNodePages.get(node)?.epoch === requestEpoch) {
        node.loading = false;
        node.loadingMore = false;
        pendingNodePages.delete(node);
      }
    }
  })();
  pendingNodePages.set(node, { epoch: requestEpoch, promise: request });
  return request;
}

async function loadMoreNode(node: AssetTreeNode, kind: PanelKind) {
  if (!assetAccessReady.value || !node.nextPage || node.loadingMore) return;
  const requestEpoch = treeRequestEpoch;
  try {
    await loadNodePage(node, kind);
    await nextTick();
    scheduleAutoPageLoad();
  } catch (error) {
    if (isTreeRequestCurrent(requestEpoch)) reportError(error);
  }
}

const collectExpandedTreeRows = (nodes: AssetTreeNode[]) => {
  const rows: AssetTreeNode[] = [];
  const visit = (items: AssetTreeNode[]) => {
    for (const node of items) {
      rows.push(node);
      if (node.open && node.children?.length) visit(node.children);
    }
  };
  visit(nodes);
  return rows;
};

const findAssetNode = (nodes: AssetTreeNode[], assetId: string): AssetTreeNode | null => {
  for (const node of nodes) {
    if (!isBranchNode(node) && assetTreeAssetId(node) === assetId) return node;
    const child = findAssetNode(node.children || [], assetId);
    if (child) return child;
  }
  return null;
};

const collectAssetCandidates = (nodes: AssetTreeNode[]) => {
  const candidates = new Map<string, WorkspaceUiAssetCandidate>();

  const visit = (items: AssetTreeNode[]) => {
    for (const node of items) {
      if (!isBranchNode(node) && !node.chkDisabled && !isWorkspaceTourDemoNode(node.id)) {
        if (candidates.has(assetTreeAssetId(node))) continue;
        const candidate = toWorkspaceUiAssetCandidate(treeNodeToAsset(node));
        if (candidate.id) candidates.set(candidate.id, candidate);
      }
      if (node.children?.length) visit(node.children);
    }
  };

  visit(nodes);
  return [...candidates.values()];
};

const collapseNode = (node: AssetTreeNode) => {
  if (isRecentRootNode(node)) {
    recentNodeOpen.value = false;
    return;
  }

  node.open = false;
  scheduleAutoPageLoad();
};

const collapseNodeRecursive = (node: AssetTreeNode) => {
  if (isRecentRootNode(node)) {
    recentNodeOpen.value = false;
    return;
  }

  node.open = false;
  for (const child of node.children || []) {
    collapseNodeRecursive(child);
  }
};

const nodeHasClosedBranch = (node: AssetTreeNode): boolean => {
  if (isRecentRootNode(node)) return !recentNodeOpen.value;
  if (!isBranchNode(node)) return false;
  if (!node.open || !node.loaded) return true;
  return (node.children || []).some((child) => nodeHasClosedBranch(child));
};

const expandNodeRecursive = async (node: AssetTreeNode, kind: PanelKind) => {
  if (isWorkspaceTourDemoNode(node.id)) {
    node.open = true;
    return;
  }

  if (isRecentRootNode(node)) {
    recentNodeOpen.value = true;
    loadRecentConnections();
    return;
  }

  if (!isBranchNode(node)) return;

  if (!node.open || !node.loaded) {
    await toggleNode(node, kind);
  }

  for (const child of node.children || []) {
    await expandNodeRecursive(child, kind);
  }
};

const selectNode = (node: AssetTreeNode) => {
  if (node.chkDisabled || isWorkspaceTourDemoNode(node.id)) return;
  const asset = treeNodeToAsset(node);
  const selectionOnly = reportWorkspaceFocusedAsset(asset, { source: "user" });
  if (!selectionOnly) emit("select", asset);
};

const toggleCheckedNode = async (node: AssetTreeNode) => {
  if (!batchMode.value || batchCheckPending.value || !canCheckAssetTreeNode(node)) return;
  const kind = activeTreeKind.value;
  const epoch = batchSelectionEpoch;
  const isCurrent = () => epoch === batchSelectionEpoch && assetAccessReady.value;
  const isBranch = isBranchNode(node);
  batchCheckPending.value = isBranch;
  try {
    const assets = isBranch
      ? await collectAssetTreeBranch(node, (branch) => loadNodePage(branch, kind), isCurrent)
      : new Map([[assetTreeAssetId(node), node]]);
    if (!assets || !isCurrent()) return;

    const selected = checkedAssets.value;
    const uncheck = [...assets.keys()].every((id) => selected.has(id));
    const next = new Map(selected);
    for (const [id, assetNode] of assets) {
      if (uncheck) next.delete(id);
      else if (!next.has(id)) next.set(id, treeNodeToAsset(assetNode));
    }
    checkedAssets.value = next;
  } catch (error) {
    if (isCurrent()) reportError(error);
  } finally {
    if (isCurrent()) batchCheckPending.value = false;
  }
};

const submitCheckedAssets = () => {
  if (batchCheckPending.value || checkedCount.value === 0 || batchAction.value === "favorite") return;
  const excess = checkedCount.value - BATCH_CONNECTION_LIMIT;
  if (excess > 0) {
    toast.add({
      title: t("Tree.BatchConnectionLimit", { limit: BATCH_CONNECTION_LIMIT, excess }),
      color: "warning",
      icon: "i-lucide-circle-alert"
    });
    return;
  }

  emit("openMultiple", [...checkedAssets.value.values()]);
  closeBatchMode();
};

const updateBatchFavoriteMenuOpen = (open: boolean) => {
  batchFavoriteMenuOpen.value = open;
  if (open) void loadFavoriteFolders();
};

const submitCheckedFavoriteAssets = (folderId: string | null) => {
  if (batchCheckPending.value || checkedCount.value === 0) return;
  const assets = [...checkedAssets.value.values()];

  emit("favoriteMultiple", assets, folderId);
  closeBatchMode();
};

const openContextMenu = (node: AssetTreeNode, event: MouseEvent) => {
  if (node.chkDisabled || isWorkspaceTourDemoNode(node.id)) return;

  if (isBranchNode(node)) {
    if (props.search.trim()) return;
    event.preventDefault();
    event.stopPropagation();
    nodeMenuTarget.value = { node, kind: activeTreeKind.value };
    nodeMenuPosition.value = { x: event.clientX, y: event.clientY };
    nodeMenuVisible.value = true;
    return;
  }

  emit("contextmenu", treeNodeToAsset(node), event);
};

const closeNodeMenu = () => {
  nodeMenuVisible.value = false;
  nodeMenuTarget.value = null;
};

const nodeMenuItems = computed<DropdownMenuItem[]>(() => {
  const target = nodeMenuTarget.value;
  if (!target) return [];

  const { node, kind } = target;
  const canExpand = !node.open;
  const canCollapse = !!node.open;
  const canExpandAll = nodeHasClosedBranch(node);
  const canCollapseAll = canCollapse;

  return [
    ...(canExpand
      ? [
          {
            label: t("Tree.Expand"),
            icon: "i-lucide-chevron-right",
            onSelect: async () => {
              closeNodeMenu();
              await toggleNode(node, kind);
            }
          } satisfies DropdownMenuItem
        ]
      : []),
    ...(canCollapse
      ? [
          {
            label: t("Tree.Collapse"),
            icon: "i-lucide-chevron-down",
            onSelect: () => {
              closeNodeMenu();
              collapseNode(node);
            }
          } satisfies DropdownMenuItem
        ]
      : []),
    ...(canExpandAll
      ? [
          {
            label: t("Tree.ExpandAll"),
            icon: "i-lucide-chevrons-down",
            onSelect: async () => {
              closeNodeMenu();
              await expandNodeRecursive(node, kind);
            }
          } satisfies DropdownMenuItem
        ]
      : []),
    ...(canCollapseAll
      ? [
          {
            label: t("Tree.CollapseAll"),
            icon: "i-lucide-chevrons-up",
            onSelect: () => {
              closeNodeMenu();
              collapseNodeRecursive(node);
              scheduleAutoPageLoad();
            }
          } satisfies DropdownMenuItem
        ]
      : [])
  ];
});

const {
  nodes: searchNodes,
  loading: searchLoading,
  completedQuery: completedSearchQuery
} = useAssetTreeSearch(
  () => props.search,
  {
    onResults(query, nodes) {
      if (props.searchFavorites) return;
      reportWorkspaceSearchResults(query, collectAssetCandidates(nodes));
      respondToWorkspaceUiCommand();
    },
    onError(query, error) {
      reportError(error);
      if (props.searchFavorites) return;
      const command = workspaceUiCommand.value;
      if (command?.status === "pending" && command.type === "set-search" && command.query === query) {
        rejectWorkspaceUiCommand(command.id, "search_failed", error instanceof Error ? error.message : String(error));
      }
    }
  },
  {
    orderBy: assetTreeOrder,
    target: () => props.searchTarget,
    favorites: props.searchFavorites,
    enabled: () => props.open !== false
  }
);

// Keep all search candidates available to workspace commands, but mount only
// the visible rows and a small buffer. Match --app-tree-row-height in tokens.css.
const searchRows = computed(() => collectExpandedTreeRows(searchNodes.value));
const searchPatterns = computed(() => {
  const keyword = props.search.trim();
  // Node names match the full phrase. Asset search also supports multiple terms.
  const pattern = (terms: string[]) => {
    const literals = terms
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return literals.length ? new RegExp(`(${literals.join("|")})`, "iu") : undefined;
  };
  return { node: pattern([keyword]), asset: pattern(keyword.split(/[\s,|]+/)) };
});
const { height: searchHeight } = useElementSize(treeScrollRef);
const searchScrollTop = ref(0);
const searchRowHeight = computed(() => uiFontSize.value * 2);
const searchOverscan = 5;
const searchStart = computed(() =>
  Math.max(0, Math.floor(searchScrollTop.value / searchRowHeight.value) - searchOverscan)
);
const visibleSearchNodes = computed(() => {
  const count = Math.ceil(searchHeight.value / searchRowHeight.value) + 2 * searchOverscan + 1;
  return searchRows.value.slice(searchStart.value, searchStart.value + count);
});

const hasSearchPages = computed(() => searchRows.value.some((node) => node.open && node.nextPage));

const maybeLoadNextTreePage = (scrollElement: HTMLElement) => {
  if (!assetAccessReady.value || !scrollElement.clientHeight) return;
  const rows = props.search.trim() ? searchRows.value : collectExpandedTreeRows(activeTree.value.nodes);
  if (!rows.length) return;

  const rowIndexes = new Map(rows.map((node, index) => [node, index]));
  const measuredRow = scrollElement.querySelector<HTMLElement>(".app-tree-row");
  const rowHeight = measuredRow?.getBoundingClientRect().height || 26;
  const lastVisibleIndex = Math.ceil((scrollElement.scrollTop + scrollElement.clientHeight) / rowHeight);
  const candidate = rows
    .filter((node) => node.open && node.nextPage && !node.loadingMore)
    .map((node) => {
      const children = node.children || [];
      const triggerIndex = Math.min(node.nextPageTriggerIndex || children.length, children.length);
      const triggerNode = children[triggerIndex - 1];
      return { node, rowIndex: rowIndexes.get(triggerNode || node) ?? Number.POSITIVE_INFINITY };
    })
    .filter(({ rowIndex }) => rowIndex <= lastVisibleIndex)
    .sort((left, right) => left.rowIndex - right.rowIndex)[0];

  if (candidate) void loadMoreNode(candidate.node, activeTreeKind.value);
};

function scheduleAutoPageLoad() {
  if (!treeScrollRef.value || typeof window === "undefined" || autoPageLoadFrame != null) return;
  autoPageLoadFrame = window.requestAnimationFrame(() => {
    autoPageLoadFrame = null;
    if (treeScrollRef.value) maybeLoadNextTreePage(treeScrollRef.value);
  });
}

useResizeObserver(treeScrollRef, scheduleAutoPageLoad);

function onSearchScroll() {
  searchScrollTop.value = treeScrollRef.value?.scrollTop ?? 0;
  if (hasSearchPages.value) scheduleAutoPageLoad();
}

watch(
  [searchNodes, () => workspaceFocusedAsset.value?.id],
  ([nodes, id], [previousNodes]) => {
    const viewport = treeScrollRef.value;
    if (!viewport || !props.search.trim()) return;
    if (nodes !== previousNodes) viewport.scrollTop = searchScrollTop.value = 0;
    // User selections can have multiple visible mounts in either panel.
    if (!id || props.searchFavorites || workspaceUiAutomationHost.focusedAssetSource.value !== "automation") return;
    const index = searchRows.value.findIndex((node) => !isBranchNode(node) && assetTreeAssetId(node) === id);
    if (index < 0) return;
    const top = index * searchRowHeight.value;
    const bottom = top + searchRowHeight.value;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (bottom > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = bottom - viewport.clientHeight;
    searchScrollTop.value = viewport.scrollTop;
  },
  { flush: "post" }
);

function respondToWorkspaceUiCommand() {
  if (props.searchFavorites || (!props.search.trim() && workspaceSearchQuery.value)) return;
  const command = workspaceUiCommand.value;
  if (!assetAccessReady.value || !command || command.status !== "pending") return;

  const query = props.search.trim();
  if (command.type === "set-search") {
    if (!query || query !== command.query || completedSearchQuery.value !== query) return;
    reportWorkspaceSearchResults(query, collectAssetCandidates(searchNodes.value));
    return;
  }

  if (command.type !== "focus-asset" || !command.assetId) return;
  const nodes = query ? searchNodes.value : activeTree.value.nodes;
  const node = findAssetNode(nodes, command.assetId);
  if (node) {
    reportWorkspaceFocusedAsset(treeNodeToAsset(node), {
      commandId: command.id,
      source: "automation"
    });
    return;
  }

  if (query && completedSearchQuery.value === query && query === workspaceSearchQuery.value) {
    rejectWorkspaceUiCommand(command.id, "asset_not_found", `Asset ${command.assetId} is not in the current search`);
  }
}

watch(
  [loggedIn, treeContext, () => Boolean(props.search.trim()), assetAccessReady],
  ([isLoggedIn, context, searching, ready], previous) => {
    const contextChanged = previous?.[0] !== isLoggedIn || previous?.[1] !== context || previous?.[2] !== searching;
    resetRootRequests(contextChanged);
    loadedTreeContext = context;
    if (contextChanged) {
      closeBatchMode();
      closeNodeMenu();
      authorizationNodes.value = [];
      typeNodes.value = [];
      tourDemoNodes.value = [];
    } else if (!ready) {
      batchSelectionEpoch += 1;
      batchCheckPending.value = false;
    }
    // Keep loaded trees and expansion state through a lock. Only unfinished
    // roots (including a newly selected locked account) load after unlocking.
    if (ready && !searching) {
      void loadRoot(activeTreeKind.value, treeRequestEpoch);
      scheduleAutoPageLoad();
    }
  },
  { immediate: true }
);

watch(workspaceUiCommand, respondToWorkspaceUiCommand, { immediate: true });

onBeforeUnmount(() => {
  treeRequestEpoch += 1;
  batchSelectionEpoch += 1;
  if (autoPageLoadFrame != null) window.cancelAnimationFrame(autoPageLoadFrame);
});

useEventBus().on("assetRenamed", ({ assetId, name }) => {
  applyAssetRename(authorizationNodes.value, assetId, name);
  applyAssetRename(typeNodes.value, assetId, name);
  applyAssetRename(searchNodes.value, assetId, name);
  renameRecentConnection(assetId, name);
  const checked = checkedAssets.value.get(assetId);
  if (checked) checkedAssets.value.set(assetId, { ...checked, name });
});

defineExpose({
  exceedsSearchLimit: computed(() =>
    authorizationNodes.value.some((node) => (node.assetCount ?? 0) > TREE_SEARCH_LIMIT)
  ),
  refresh,
  loading,
  switchTreeKind,
  activeTreeKind,
  treeSwitchLabel,
  batchMenuItems
});
</script>

<template>
  <div
    class="app-tree flex min-h-8 flex-col"
    :class="open === false && !hideHeader ? 'h-8 shrink-0' : 'min-h-0 flex-1'"
    role="tree"
    :aria-label="t('Menu.Resource')"
    :data-workspace-tour="search.trim() ? undefined : 'assets'"
  >
    <div
      v-if="!loggedIn"
      class="grid min-h-0 flex-1 place-items-center px-2.5 text-(length:--app-ui-font-sm) text-gray-500 dark:text-gray-400"
    >
      {{ t("Common.LoginFirst") }}
    </div>

    <template v-else>
      <section class="app-tree-panel group min-h-0 flex-1" :class="hideHeader || open !== false ? 'is-open' : ''">
        <div
          v-if="!hideHeader || batchMode"
          class="flex h-8 w-full shrink-0 items-center gap-1 px-2.5 text-sm font-medium text-[var(--app-fg)]"
        >
          <button
            v-if="!hideHeader"
            type="button"
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
            :aria-expanded="open !== false"
            @click="emit('toggle')"
          >
            <UIcon
              name="i-lucide-chevron-right"
              class="sidebar-icon transition-transform duration-200 ease-out motion-reduce:transition-none"
              :class="open === false ? '' : 'rotate-90'"
            />
            <span class="min-w-0 flex-1 truncate">
              {{ search.trim() && !searchTarget ? t("AddSession.SearchResults") : activeTree.label }}
            </span>
          </button>
          <div v-else class="min-w-0 flex-1" />
          <div
            v-if="batchMode"
            class="flex items-center gap-1 text-(length:--app-ui-font-xs) text-gray-500 dark:text-gray-400"
          >
            <UIcon v-if="batchCheckPending" name="i-lucide-loader-circle" class="sidebar-icon animate-spin" />
            <span class="hidden sm:inline" aria-live="polite">
              {{ t("Tree.SelectedCount", { count: checkedCount }) }}
            </span>
            <UDropdownMenu
              v-if="batchAction === 'favorite'"
              :open="batchFavoriteMenuOpen"
              :items="batchFavoriteFolderMenuItems"
              size="sm"
              :content="{ align: 'start', side: 'right', sideOffset: 6 }"
              :ui="{ content: 'favorite-folder-submenu w-72 max-h-[70vh] p-0' }"
              @update:open="updateBatchFavoriteMenuOpen"
            >
              <UButton
                color="primary"
                variant="soft"
                size="xs"
                icon="i-lucide-star"
                :disabled="checkedCount === 0 || batchCheckPending"
                class="h-6 rounded-sm px-2"
                :ui="{ leadingIcon: 'sidebar-icon' }"
                :label="t('Tree.FavoriteSelected')"
              />
              <template #item-label="{ item }">
                <SideBarFavoriteFolderMenuTree
                  v-if="item.favoriteFolderTree"
                  :folders="item.favoriteFolders"
                  :root-asset-count="item.favoriteRootAssetCount"
                  @select="submitCheckedFavoriteAssets"
                />
                <template v-else>{{ item.label }}</template>
              </template>
            </UDropdownMenu>
            <UButton
              v-else
              color="primary"
              variant="soft"
              size="xs"
              icon="i-lucide-play"
              :disabled="checkedCount === 0 || batchCheckPending"
              class="h-6 rounded-sm px-2"
              :ui="{ leadingIcon: 'sidebar-icon' }"
              :label="t('Tree.OpenSelected')"
              @click="submitCheckedAssets"
            />
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-x"
              class="sidebar-icon-button size-6 justify-center p-0"
              :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
              :aria-label="t('Common.Cancel')"
              @click="closeBatchMode"
            />
          </div>
          <div
            v-else-if="!search.trim()"
            class="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <UTooltip :text="treeSwitchLabel" :delay-duration="150">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                :icon="activeTreeKind === 'authorization' ? 'i-lucide-shapes' : 'i-lucide-folder-tree'"
                class="sidebar-icon-button size-6 justify-center p-0"
                :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
                :aria-label="treeSwitchLabel"
                @click="switchTreeKind"
              />
            </UTooltip>
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-refresh-cw"
              :loading="loading"
              class="sidebar-icon-button size-6 justify-center p-0"
              :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
              :aria-label="t('ToolTips.Refresh')"
              @click="reloadRoot(activeTreeKind)"
            />
            <UDropdownMenu
              :items="batchMenuItems"
              :content="{ align: 'end', side: 'bottom', sideOffset: 6 }"
              :ui="{ content: 'w-36 p-1' }"
            >
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-ellipsis"
                class="sidebar-icon-button size-6 justify-center p-0"
                :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
                :aria-label="t('Tree.BatchActions')"
              />
            </UDropdownMenu>
          </div>
        </div>

        <div class="app-tree-panel__body">
          <div
            ref="treeScroll"
            class="sidebar-tree-scroll h-full overflow-x-auto overflow-y-auto py-0"
            :class="{ '[overflow-anchor:none]': search.trim() }"
            @scroll.passive="search.trim() ? onSearchScroll() : scheduleAutoPageLoad()"
          >
            <template v-if="search.trim()">
              <div v-if="searchLoading" class="grid h-20 place-items-center">
                <UIcon name="i-lucide-loader-circle" class="sidebar-icon animate-spin" />
              </div>
              <UEmpty
                v-else-if="!searchRows.length"
                icon="mingcute:inbox-line"
                size="sm"
                variant="naked"
                :title="t('Common.NoData')"
              />
              <div
                v-else
                :style="{
                  height: `${searchRows.length * searchRowHeight}px`,
                  paddingTop: `${searchStart * searchRowHeight}px`
                }"
              >
                <SideBarAssetTreeNode
                  v-for="(node, index) in visibleSearchNodes"
                  :key="`${node.pId}-${node.id}`"
                  :node="node"
                  :aria-posinset="searchStart + index + 1"
                  :aria-setsize="searchRows.length"
                  tree-kind="authorization"
                  :focused-asset-id="workspaceFocusedAsset?.id"
                  :search-pattern="isBranchNode(node) ? searchPatterns.node : searchPatterns.asset"
                  search-mode
                  @select="selectNode"
                  @toggle="toggleNode"
                  @contextmenu="openContextMenu"
                />
              </div>
            </template>
            <Transition v-else appear name="tree-appear" mode="out-in">
              <div v-if="showTreeLoading" key="tree-loading" class="grid h-20 place-items-center">
                <UIcon name="i-lucide-loader-circle" class="sidebar-icon animate-spin" />
              </div>
              <div v-else-if="activeTree.nodes.length === 0" key="tree-empty">
                <UEmpty icon="mingcute:inbox-line" size="sm" variant="naked" :title="t('Common.NoData')" />
              </div>
              <div v-else :key="`tree-${activeTreeKind}`">
                <SideBarAssetTreeNode
                  v-for="node in activeTree.nodes"
                  :key="`${activeTreeKind}-${node.id}`"
                  :node="node"
                  :tree-kind="activeTreeKind"
                  :focused-asset-id="workspaceFocusedAsset?.id"
                  :batch-mode="batchMode"
                  :checked-assets="checkedAssets"
                  :branch-check-states="branchCheckStates"
                  :batch-check-pending="batchCheckPending"
                  @select="selectNode"
                  @toggle="toggleNode"
                  @contextmenu="openContextMenu"
                  @check="toggleCheckedNode"
                  @clear-recent="clearRecentConnections"
                />
              </div>
            </Transition>
          </div>
        </div>
      </section>
    </template>
  </div>

  <UDropdownMenu
    :open="nodeMenuVisible"
    :items="nodeMenuItems"
    size="sm"
    :content="{ align: 'start', side: 'bottom' }"
    @update:open="nodeMenuVisible = $event"
  >
    <div
      class="fixed pointer-events-none"
      :style="{
        left: `${nodeMenuPosition.x}px`,
        top: `${nodeMenuPosition.y}px`,
        width: '1px',
        height: '1px'
      }"
    />
  </UDropdownMenu>
</template>
