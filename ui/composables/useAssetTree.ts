import type { Ref } from "vue";
import type {
  AssetItem,
  AssetTreeKind,
  AssetTreeNextPage,
  AssetTreeNode,
  AssetTreeOrder,
  AssetTreeSearchTarget,
  AssetTreeSearchView,
  PermedAccount,
  PermedProtocol
} from "~/types";
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { hasItemName } from "~/utils/itemName";
import { isWorkspaceTourDemoNode } from "~/utils/workspaceTour";

interface TreeQuery {
  parent_key?: string;
  type?: string;
  category?: string;
  search?: string;
}

interface AssetTreePage {
  nodes: AssetTreeNode[];
  nextPage: AssetTreeNextPage | null;
}

export interface AssetTreeSearchResult {
  query: string;
  open?: () => void;
}

const AUTHORIZATION_NODE_PAGE_SIZE = 100;
const AUTHORIZATION_ASSET_PAGE_SIZE = 100;
const TYPE_TREE_ASSET_PAGE_SIZE = 100;
export const TREE_SEARCH_LIMIT = 200;
export const BATCH_CONNECTION_LIMIT = 20;
export type AssetTreeBatchMode = "open" | "favorite";

const treeNodeType = (node: Pick<AssetTreeNode, "isParent" | "meta">) =>
  node.meta?.type === "node" || node.isParent ? "node" : "asset";

export const isAssetTreeBranch = (node: AssetTreeNode) =>
  treeNodeType(node) === "node" || Boolean(node.children?.length);

export const assetTreeAssetId = (node: AssetTreeNode) => String(node.meta?.data?.id || node.key || node.id);

export const canCheckAssetTreeNode = (node: AssetTreeNode) =>
  !node.chkDisabled && node.meta?.data?.is_active !== false && !isWorkspaceTourDemoNode(node.id);

// The type tree API includes the totals in the category and type labels.
const typeTreeCount = (node: AssetTreeNode) => node.assetCount ?? Number(/\((\d+)\)\s*$/.exec(node.name)?.[1] ?? 0);

export function exceedsBatchConnectionLimit(node: AssetTreeNode) {
  if (node.assetCount != null) return node.assetCount > BATCH_CONNECTION_LIMIT;
  if (node.meta?.type !== "category" && node.meta?.type !== "type") return false;
  return typeTreeCount(node) > BATCH_CONNECTION_LIMIT;
}

export async function collectAssetTreeBranch(
  root: AssetTreeNode,
  loadPage: (node: AssetTreeNode) => Promise<void>,
  isCurrent: () => boolean,
  selectedForConnection?: ReadonlyMap<string, AssetItem>
) {
  const assets = new Map<string, AssetTreeNode>();
  // A node's total includes inactive assets. Only selectable assets count
  // towards the combined selection, and repeated mounts count once.
  const branchIds = selectedForConnection && new Set<string>();
  const connectionIds = selectedForConnection && new Set(selectedForConnection.keys());
  async function visit(node: AssetTreeNode): Promise<boolean> {
    if (!isCurrent()) return false;
    if (!isAssetTreeBranch(node)) {
      const id = assetTreeAssetId(node);
      if (branchIds && branchIds.add(id).size > BATCH_CONNECTION_LIMIT) return false;
      if (!canCheckAssetTreeNode(node)) return true;
      if (connectionIds && connectionIds.add(id).size > BATCH_CONNECTION_LIMIT) return false;
      assets.set(id, node);
      return true;
    }
    if (!canCheckAssetTreeNode(node)) return true;
    if (connectionIds && exceedsBatchConnectionLimit(node)) return false;
    if (!node.loaded) await loadPage(node);
    let index = 0;
    do {
      const children = node.children || [];
      while (index < children.length) {
        if (!(await visit(children[index++]!))) return false;
      }
      if (node.loaded && !node.nextPage) return true;
      if (isCurrent()) await loadPage(node);
    } while (isCurrent());
    return false;
  }
  return (await visit(root)) && isCurrent() ? assets : null;
}

export type AssetTreeCheckState = boolean | "indeterminate";

export function assetTreeCheckStates(nodes: AssetTreeNode[], checked: ReadonlyMap<string, AssetItem>) {
  const states = new Map<AssetTreeNode, AssetTreeCheckState>();
  function visit(node: AssetTreeNode): AssetTreeCheckState | undefined {
    if (!canCheckAssetTreeNode(node)) return;
    if (!isAssetTreeBranch(node)) return checked.has(assetTreeAssetId(node));
    let some = false;
    let all = Boolean(node.loaded && !node.nextPage);
    for (const child of node.children || []) {
      const state = visit(child);
      if (state === undefined) continue;
      some ||= state !== false;
      all &&= state === true;
    }
    const state = some ? (all ? true : "indeterminate") : false;
    states.set(node, state);
    // An empty, fully loaded branch has no effect on its parent's checkbox.
    if (!some && all) return;
    return state;
  }
  nodes.forEach(visit);
  return states;
}

export const authorizationTreeMetricId = (node: AssetTreeNode) => String(node.meta?.data?.id ?? node.key ?? node.id);

const normalizeChoice = (value: unknown) => {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "value" in value) {
    return String((value as { value?: unknown }).value || "");
  }
  return "";
};

const resetTreeLevels = (nodes: AssetTreeNode[], level = 0) => {
  for (const node of nodes) {
    node.level = level;
    if (node.children?.length) resetTreeLevels(node.children, level + 1);
  }
  return nodes;
};

// Preserve the API order and show a multi-mounted asset only once.
const flatAssetHits = (rows: AssetTreeNode[]) => {
  const hits = new Map<string, AssetTreeNode>();
  for (const node of rows) {
    if (isAssetTreeBranch(node) || node.meta?.data?.matched === false) continue;
    const id = assetTreeAssetId(node);
    if (!hits.has(id)) hits.set(id, { ...node, id, pId: null, level: 0 });
  }
  return [...hits.values()];
};

const normalizeTreeNodes = (value: unknown, baseLevel = 0, target?: AssetTreeSearchTarget): AssetTreeNode[] => {
  const rawNodes = Array.isArray(value) ? value : Array.isArray((value as any)?.results) ? (value as any).results : [];
  const nodes = rawNodes.map((raw: any) => ({
    ...raw,
    id: String(raw.id ?? raw.key ?? ""),
    pId: raw.pId == null ? null : String(raw.pId),
    name: String(raw.name || raw.title || ""),
    isParent: treeNodeType(raw) === "node",
    open: Boolean(raw.open && (target || Array.isArray(raw.children))),
    level: Number.isFinite(raw.level) ? raw.level : baseLevel,
    loaded: Array.isArray(raw.children),
    children: Array.isArray(raw.children) ? normalizeTreeNodes(raw.children, baseLevel + 1) : []
  })) as AssetTreeNode[];
  if (target === "asset") return flatAssetHits(nodes);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const roots: AssetTreeNode[] = [];

  for (const node of nodes) {
    const parent = node.pId ? byId.get(node.pId) : undefined;
    if (parent && parent !== node) {
      parent.children ||= [];
      parent.children.push(node);
      parent.isParent = true;
      parent.loaded = true;
      node.level = (parent.level || baseLevel) + 1;
    } else {
      roots.push(node);
    }
  }

  // Search returns flat paths in display order. A child can precede its parent.
  return target ? resetTreeLevels(roots) : roots;
};

export const unwrapTypeTreeRoot = (nodes: AssetTreeNode[], level = 0) => {
  const root = nodes.find((node) => node.id.toUpperCase() === "ROOT");
  const categories = root ? root.children || [] : nodes;
  // The root response already includes every type. Only opening a type should fetch assets.
  for (const category of categories) {
    if (category.meta?.type !== "category" && !category.children?.length) continue;
    category.loaded = true;
    category.open = true;
  }
  return resetTreeLevels(categories, level);
};

export function buildTypeTreeRoot(nodes: AssetTreeNode[], name: string): AssetTreeNode {
  const categories = unwrapTypeTreeRoot(nodes, 1);
  return {
    id: "ROOT",
    name,
    isParent: true,
    open: true,
    loaded: true,
    level: 0,
    children: categories,
    assetCount: categories.reduce((sum, category) => sum + typeTreeCount(category), 0)
  };
}

export function applyAssetRename(nodes: AssetTreeNode[], assetId: string, name: string) {
  for (const node of nodes) {
    const isBranch = Boolean(node.isParent || node.children?.length);
    if (!isBranch && String(node.meta?.data?.id || node.key || node.id) === assetId) {
      node.name = name;
      if (node.meta?.data) node.meta.data.name = name;
    }
    if (node.children?.length) applyAssetRename(node.children, assetId, name);
  }
}

const collectAssetLeaves = (nodes: AssetTreeNode[]): Array<{ id: string; name: string }> => {
  const items: Array<{ id: string; name: string }> = [];
  const walk = (tree: AssetTreeNode[]) => {
    for (const node of tree) {
      const isBranch = Boolean(node.isParent || node.children?.length);
      if (!isBranch) items.push({ id: String(node.meta?.data?.id || node.key || node.id), name: node.name });
      if (node.children?.length) walk(node.children);
    }
  };
  walk(nodes);
  return items;
};

export function hasAssetName(nodes: AssetTreeNode[], name: string, excludeId?: string): boolean {
  return hasItemName(collectAssetLeaves(nodes), name, excludeId);
}

type AssetNameLookup = (name: string, excludeId?: string) => boolean;
const assetNameLookups = new Set<AssetNameLookup>();

export function registerAssetNameLookup(lookup: AssetNameLookup) {
  assetNameLookups.add(lookup);
  onBeforeUnmount(() => assetNameLookups.delete(lookup));
}

export function isAssetNameTaken(name: string, excludeId?: string) {
  for (const lookup of assetNameLookups) {
    if (lookup(name, excludeId)) return true;
  }
  return false;
}

export const useAssetTree = (orderBy?: Ref<AssetTreeOrder>) => {
  const userInfoStore = useUserInfoStore();

  const buildQuery = (kind: AssetTreeKind, parent?: AssetTreeNode, search?: string): TreeQuery => {
    if (kind === "search") return { search: search || "" };
    if (!parent) return {};

    if (kind === "type") {
      const data = parent.meta?.data || {};
      return {
        type: parent.type || normalizeChoice(data.type),
        category: parent.category || normalizeChoice(data.category)
      };
    }

    return { parent_key: parent.key || parent.id };
  };

  const requestAuthorizationPage = async (
    parent?: AssetTreeNode,
    nextPage: AssetTreeNextPage = { phase: "nodes" },
    options?: { orgId?: string; deferAssets?: boolean }
  ): Promise<AssetTreePage & { assetsIncluded?: boolean }> => {
    const parentKey = parent?.key || parent?.id;
    const query =
      nextPage.phase === "assets"
        ? {
            ...(parentKey ? { parent_key: parentKey } : {}),
            include_nodes: false,
            include_assets: true,
            asset_page_size: AUTHORIZATION_ASSET_PAGE_SIZE,
            asset_order_by: orderBy?.value,
            ...(nextPage.assetOffset ? { asset_offset: nextPage.assetOffset } : {})
          }
        : {
            ...(parentKey ? { parent_key: parentKey } : {}),
            node_page_size: AUTHORIZATION_NODE_PAGE_SIZE,
            ...(nextPage.nodeCursor ? { node_cursor: nextPage.nodeCursor } : {}),
            ...(parentKey && !nextPage.nodeCursor && options?.deferAssets
              ? { leaf_asset_page_size: AUTHORIZATION_ASSET_PAGE_SIZE, asset_order_by: orderBy?.value }
              : {})
          };
    const response: any = await getAssetTree("authorization", query, options?.orgId);
    const nodes = normalizeTreeNodes(response, parent ? (parent.level || 0) + 1 : 0);
    const nodePagination = response?.node_pagination;
    const assetPagination = response?.asset_pagination;

    if (nextPage.phase === "nodes" && nodePagination?.has_more && nodePagination.next) {
      const cursor = new URL(nodePagination.next, "http://localhost").searchParams.get("node_cursor");
      return {
        nodes,
        nextPage: cursor ? { phase: "nodes", nodeCursor: cursor } : null
      };
    }
    // A leaf can return its first page of assets with the node probe.
    // Even an empty asset page is final when the server supplies pagination.
    if (assetPagination) {
      return {
        nodes,
        assetsIncluded: true,
        nextPage: assetPagination.has_more ? { phase: "assets", assetOffset: assetPagination.next_offset } : null
      };
    }
    return { nodes, nextPage: null };
  };

  const fetchAuthorizationTreePage = async (
    parent?: AssetTreeNode,
    nextPage?: AssetTreeNextPage,
    options?: { orgId?: string; isCurrent?: () => boolean; deferAssets?: boolean; onLoadAssets?: () => void }
  ): Promise<AssetTreePage> => {
    if (nextPage?.phase === "assets") options?.onLoadAssets?.();
    const nodePage = await requestAuthorizationPage(parent, nextPage || { phase: "nodes" }, options);
    if (
      nodePage.assetsIncluded ||
      nodePage.nextPage ||
      !parent ||
      nextPage?.phase === "assets" ||
      options?.isCurrent?.() === false
    )
      return nodePage;

    // The sidebar can page into assets as the last child nodes approach the
    // viewport. Leaves and single-page consumers still need the first assets now.
    if (options?.deferAssets && nodePage.nodes.length) {
      return { nodes: nodePage.nodes, nextPage: { phase: "assets", assetOffset: 0 } };
    }
    options?.onLoadAssets?.();
    const assetPage = await requestAuthorizationPage(parent, { phase: "assets" }, options);
    return {
      nodes: [...nodePage.nodes, ...assetPage.nodes],
      nextPage: assetPage.nextPage
    };
  };

  const fetchTypeTreePage = async (
    parent: AssetTreeNode,
    nextPage?: AssetTreeNextPage,
    options?: { orgId?: string; isCurrent?: () => boolean }
  ): Promise<AssetTreePage> => {
    const query = {
      ...buildQuery("type", parent),
      asset_page_size: TYPE_TREE_ASSET_PAGE_SIZE,
      asset_order_by: orderBy?.value,
      ...(nextPage?.assetOffset ? { asset_offset: nextPage.assetOffset } : {})
    };
    const response: any = await getAssetTree("type", query, options?.orgId);
    const nodes = normalizeTreeNodes(response, (parent.level || 0) + 1);
    const assetPagination = response?.asset_pagination;
    return {
      nodes,
      nextPage: assetPagination?.has_more ? { phase: "assets", assetOffset: assetPagination.next_offset } : null
    };
  };

  const fetchAuthorizationTreeMetrics = async (
    nodes: AssetTreeNode[],
    options?: { orgId?: string; favorites?: boolean }
  ): Promise<Map<string, number>> => {
    const resources = Array.from(
      new Map(
        nodes
          .filter((node) => treeNodeType(node) === "node")
          .map((node) => {
            const id = authorizationTreeMetricId(node);
            return [id, { type: "node" as const, id }];
          })
      ).values()
    );
    if (!resources.length) return new Map();

    const response = options?.favorites
      ? await getUserAssetTreeMetrics(resources, options.orgId, "favorite")
      : await getUserAssetTreeMetrics(resources, options?.orgId);
    return new Map(
      (response?.results || [])
        .filter((item) => item.type === "node" && Number.isFinite(Number(item.count)))
        .map((item) => [String(item.id), Number(item.count)])
    );
  };

  const fetchTree = async (
    kind: AssetTreeKind,
    parent?: AssetTreeNode,
    search?: string,
    options?: { orgId?: string; isCurrent?: () => boolean }
  ) => {
    if (kind === "search") {
      const assets: Record<string, unknown>[] = [];
      // ponytail: Keep the tree search's 999-result ceiling; use paged UI if it needs to grow.
      do {
        const page = await getAuthorizedAssets(
          {
            search: search || "",
            order: orderBy?.value ?? "name",
            limit: 999 - assets.length,
            offset: assets.length,
            fields: "id,name,address,comment,org_id,is_active,platform,category,type,nodes,icon_url"
          },
          options?.orgId
        );
        if (options?.isCurrent && !options.isCurrent()) return [];
        assets.push(...page.results);
        if (!page.next || !page.results.length) break;
      } while (assets.length < 999);

      return normalizeTreeNodes(
        assets.map((asset) => ({
          id: asset.id,
          name: asset.name,
          isParent: false,
          chkDisabled: asset.is_active === false,
          meta: { type: "asset", data: asset }
        }))
      );
    }
    if (kind === "authorization") {
      return (await fetchAuthorizationTreePage(parent, undefined, options)).nodes;
    }
    if (kind === "type" && parent) {
      return (await fetchTypeTreePage(parent, undefined, options)).nodes;
    }
    const query = buildQuery(kind, parent, search);
    const data = await getAssetTree(kind, query, options?.orgId);

    return normalizeTreeNodes(data, parent ? (parent.level || 0) + 1 : 0);
  };

  const treeNodeToAsset = (node: AssetTreeNode): AssetItem => {
    const data = node.meta?.data || {};
    const id = assetTreeAssetId(node);
    const protocols = (data.permedProtocols || data.permed_protocols || []) as PermedProtocol[];
    const accounts = (data.permedAccounts || data.permed_accounts || []) as PermedAccount[];

    return {
      id,
      name: String(data.name || node.name),
      address: String(data.address || ""),
      icon_url: data.icon_url,
      org_id: typeof data.org_id === "string" ? data.org_id : undefined,
      platform: String(
        (typeof data.platform === "object" ? data.platform?.name : data.platform) || data.platform_type || ""
      ),
      zone: String((typeof data.zone === "object" ? data.zone?.name : data.zone) || ""),
      category: normalizeChoice(data.category),
      type: String(data.platform_type || normalizeChoice(data.type)),
      isActive: data.is_active !== false && !node.chkDisabled,
      comment: String(data.comment || node.title || ""),
      permedProtocols: protocols,
      permedAccounts: accounts,
      savedConnection: userInfoStore.getConnectionInfoForAsset(id) || undefined
    };
  };

  return {
    fetchAuthorizationTreePage,
    fetchAuthorizationTreeMetrics,
    fetchTypeTreePage,
    fetchTree,
    treeNodeToAsset
  };
};

export async function fetchFavoriteTreeChildren(
  parent: AssetTreeNode,
  nextPage?: AssetTreeNextPage
): Promise<AssetTreePage> {
  const id = parent.meta?.data?.id;
  if (!id) return { nodes: [], nextPage: null };
  const page = await getFavoriteTreeChildren(id, nextPage?.assetOffset, true);
  const pagination = page.asset_pagination;
  return {
    nodes: normalizeTreeNodes(page, (parent.level ?? 0) + 1),
    nextPage:
      pagination?.has_more && pagination.next_offset != null
        ? { phase: "assets", assetOffset: pagination.next_offset }
        : null
  };
}

export const useAssetTreeSearch = (
  search: () => string,
  callbacks: {
    onResults?: (query: string, nodes: AssetTreeNode[]) => void;
    onError: (query: string, error: unknown) => void;
  },
  options?: {
    enabled?: () => boolean;
    orderBy?: Ref<AssetTreeOrder>;
    target?: () => AssetTreeSearchTarget | undefined;
    view?: () => AssetTreeSearchView;
  }
) => {
  const userInfoStore = useUserInfoStore();
  const sessionReady = useClientSessionReady(() => userInfoStore.currentAccountId);
  const { fetchTree } = useAssetTree(options?.orderBy);
  const nodes = ref<AssetTreeNode[]>([]);
  const loading = shallowRef(false);
  const completedQuery = shallowRef("");

  watch(
    [
      () => search().trim(),
      () => userInfoStore.loggedIn,
      () => userInfoStore.orgId,
      () => userInfoStore.currentSite,
      () => userInfoStore.currentAccountId,
      () => sessionReady.value,
      () => options?.enabled?.() ?? true,
      () => options?.orderBy?.value,
      () => options?.target?.(),
      () => options?.view?.() ?? "authorization"
    ],
    (
      [query, loggedIn, orgId, site, accountId, sessionEnabled, searchEnabled, order, target, view],
      previous,
      onCleanup
    ) => {
      const contextChanged =
        previous?.[0] !== query ||
        previous?.[1] !== loggedIn ||
        previous?.[2] !== orgId ||
        previous?.[3] !== site ||
        previous?.[4] !== accountId ||
        previous?.[7] !== order ||
        previous?.[8] !== target ||
        previous?.[9] !== view;
      if (contextChanged) {
        nodes.value = [];
        completedQuery.value = "";
      }
      const enabled = sessionEnabled && searchEnabled;
      const canSearch = Boolean(query && loggedIn && enabled);
      loading.value = canSearch && completedQuery.value !== query;
      if (!loading.value) {
        return;
      }

      let active = true;
      const timer = setTimeout(
        async () => {
          try {
            let results: AssetTreeNode[];
            if (target) {
              const page = await searchGrantedTree(view, target, query, order ?? "name", TREE_SEARCH_LIMIT);
              if (!active) return;
              results = normalizeTreeNodes(page, 0, target);
            } else {
              results = await fetchTree("search", undefined, query, { isCurrent: () => active });
            }
            if (!active) {
              return;
            }
            nodes.value = results;
            completedQuery.value = query;
            callbacks.onResults?.(query, results);
          } catch (error) {
            if (active) {
              callbacks.onError(query, error);
            }
          } finally {
            if (active) {
              loading.value = false;
            }
          }
        },
        target ? 0 : 250
      ); // The sidebar already debounces before updating both trees.

      onCleanup(() => {
        active = false;
        clearTimeout(timer);
      });
    },
    { immediate: true }
  );

  return { nodes, loading, completedQuery };
};
