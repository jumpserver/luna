import type { AssetItem } from "~/types";
import {
  createFavoriteFolder,
  deleteFavoriteFolder,
  favoriteAssetsToFolder,
  favoriteAssetToFolder,
  getFavoriteAssets,
  getFavoriteFolderChoices,
  getFavoriteFolders,
  getFavoriteTreeChildren,
  unfavoriteAssets,
  updateFavoriteFolder
} from "~/composables/useApiRequest";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { hasItemName, isItemNameTooLong, ITEM_NAME_MAX_LENGTH, uniqueItemName } from "~/utils/itemName";

export interface FavoriteFolder {
  id: string;
  name: string;
  parent: string | null;
  children: FavoriteFolder[];
  assets: AssetItem[];
  assetCount?: number;
  open: boolean;
  loaded?: boolean;
  loading?: boolean;
  nextOffset?: number;
}

export const FAVORITE_FOLDER_NAME_MAX_LENGTH = ITEM_NAME_MAX_LENGTH;

const rawList = (value: any): any[] =>
  Array.isArray(value)
    ? value
    : Array.isArray(value?.results)
      ? value.results
      : Array.isArray(value?.children)
        ? value.children
        : [];

const assetFromRaw = (raw: any): AssetItem | null => {
  const source = raw?.asset_info || raw?.asset || raw;
  const data = source?.meta?.data || source;
  const id = data?.id || source?.id || (typeof raw?.asset === "string" ? raw.asset : "");
  if (!id) return null;

  return {
    id: String(id),
    name: String(data?.name || source?.name || id),
    address: String(data?.address || ""),
    org_id: data?.org_id,
    icon_url: typeof data?.icon_url === "string" ? data.icon_url : undefined,
    platform: String(data?.platform?.name || data?.platform || data?.platform_type || ""),
    zone: String(data?.zone?.name || data?.zone || ""),
    category: String(data?.category?.value || data?.category || ""),
    type: String(data?.platform_type || data?.type?.value || data?.type || ""),
    isActive: data?.is_active !== false && source?.chkDisabled !== true,
    comment: String(data?.comment || source?.title || ""),
    permedProtocols: data?.permedProtocols || data?.permed_protocols || [],
    permedAccounts: data?.permedAccounts || data?.permed_accounts || [],
    isFavorite: true
  };
};

export const sortFavoriteFoldersByName = (folders: FavoriteFolder[]): FavoriteFolder[] => {
  for (const folder of folders) sortFavoriteFoldersByName(folder.children);
  return folders.sort((left, right) => left.name.localeCompare(right.name));
};

export const restoreFavoriteFolderOpenState = (
  folders: FavoriteFolder[],
  openFolderIds: ReadonlySet<string>
): FavoriteFolder[] => {
  for (const folder of folders) {
    if (openFolderIds.has(folder.id)) folder.open = true;
    restoreFavoriteFolderOpenState(folder.children, openFolderIds);
  }
  return folders;
};

const normalizeFolders = (value: unknown): FavoriteFolder[] => {
  const rawFolders = rawList(value);
  const folders = rawFolders
    .map((raw: any) => {
      return {
        id: String(raw.id || raw.key || ""),
        name: String(raw.name || raw.title || ""),
        parent: raw.parent == null ? null : String(raw.parent?.id || raw.parent),
        children: normalizeFolders(raw.children || raw.folders || []),
        assets: [],
        assetCount: raw.assets_amount ?? 0,
        open: Boolean(raw.open)
      } satisfies FavoriteFolder;
    })
    .filter((folder) => folder.id);

  // The endpoint may return either nested folders or a flat parent-linked list.
  const nestedIds = new Set(folders.flatMap((folder) => folder.children.map((child) => child.id)));
  const topLevel = folders.filter((folder) => !nestedIds.has(folder.id));
  const byId = new Map(topLevel.map((folder) => [folder.id, folder]));
  const roots: FavoriteFolder[] = [];
  for (const folder of topLevel) {
    const parent = folder.parent ? byId.get(folder.parent) : undefined;
    if (parent && parent !== folder) parent.children.push(folder);
    else roots.push(folder);
  }
  return sortFavoriteFoldersByName(roots);
};

const flattenFolders = (folders: FavoriteFolder[]): FavoriteFolder[] =>
  folders.flatMap((folder) => [folder, ...flattenFolders(folder.children)]);

export const favoriteFolderSiblings = (folders: FavoriteFolder[], parentId: string | null): FavoriteFolder[] =>
  parentId ? (flattenFolders(folders).find((folder) => folder.id === parentId)?.children ?? []) : folders;

export const FAVORITE_FOLDER_DUPLICATE_NAME = "duplicate-favorite-folder-name";

export const hasFavoriteFolderName = (
  folders: FavoriteFolder[],
  name: string,
  parentId: string | null,
  excludeId?: string
) => hasItemName(favoriteFolderSiblings(folders, parentId), name, excludeId);

export const isFavoriteFolderDuplicateNameError = (error: unknown) =>
  error instanceof Error && error.message === FAVORITE_FOLDER_DUPLICATE_NAME;

export const flattenFavoriteFolderTree = (
  folders: FavoriteFolder[],
  depth = 1
): Array<{ folder: FavoriteFolder; depth: number }> =>
  folders.flatMap((folder) => [{ folder, depth }, ...flattenFavoriteFolderTree(folder.children, depth + 1)]);

export const flattenVisibleFavoriteFolderTree = (
  folders: FavoriteFolder[],
  expandedFolderIds: ReadonlySet<string>,
  depth = 1
): Array<{ folder: FavoriteFolder; depth: number }> =>
  folders.flatMap((folder) => [
    { folder, depth },
    ...(expandedFolderIds.has(folder.id)
      ? flattenVisibleFavoriteFolderTree(folder.children, expandedFolderIds, depth + 1)
      : [])
  ]);

export const findFavoriteAssetFolderId = (
  assetId: string,
  folders: FavoriteFolder[],
  rootAssets: AssetItem[]
): string | null | undefined => {
  if (rootAssets.some((asset) => asset.id === assetId)) return null;

  for (const folder of folders) {
    if (folder.assets.some((asset) => asset.id === assetId)) return folder.id;
    const childFolderId = findFavoriteAssetFolderId(assetId, folder.children, []);
    if (childFolderId !== undefined) return childFolderId;
  }

  return undefined;
};

export const isFavoriteFolderNameTooLong = isItemNameTooLong;

export const updateFavoriteFolderAssetCount = (folder: FavoriteFolder): number => {
  folder.assetCount =
    folder.assets.length + folder.children.reduce((total, child) => total + updateFavoriteFolderAssetCount(child), 0);
  return folder.assetCount;
};

export const getFavoriteRootAssetCount = (folders: FavoriteFolder[], rootAssets: AssetItem[]): number =>
  rootAssets.length + folders.reduce((total, folder) => total + (folder.assetCount || 0), 0);

const newRoot = (): FavoriteFolder => ({
  id: "favorite-root",
  name: "",
  parent: null,
  children: [],
  assets: [],
  open: true,
  loaded: false,
  loading: false,
  assetCount: undefined,
  nextOffset: undefined
});

// Only the assistant's explicit list command needs a full snapshot. It must not
// replace a partially loaded sidebar tree or change the panel's loading state.
async function loadFavoriteList() {
  const [folderData, assetData] = await Promise.all([getFavoriteFolders(), getFavoriteAssets()]);
  const root = newRoot();
  root.children = normalizeFolders(folderData);
  const byId = new Map(flattenFolders(root.children).map((folder) => [folder.id, folder]));
  for (const raw of rawList(assetData)) {
    const asset = assetFromRaw(raw);
    if (asset) (byId.get(raw.folder?.id ?? raw.folder) ?? root).assets.push(asset);
  }
  return root;
}

export function useBatchFavorites(checkedAssets: Ref<Map<string, AssetItem>>) {
  const { t } = useI18n();
  const toast = useToast();
  const { addErrorToast } = useErrorToast();
  const events = useEventBus();
  // undefined means no confirmed destination for this selection. null is the root.
  const savedFolderId = ref<string | null>();
  const pendingFolderId = ref<string | null>();
  const resetDestination = () => {
    savedFolderId.value = undefined;
  };
  watch(checkedAssets, resetDestination);
  events.on("favoritesReconciled", resetDestination);

  const toggle = async (folderId: string | null) => {
    const selection = checkedAssets.value;
    if (pendingFolderId.value !== undefined || !selection.size) return;
    const assetIds = [...selection.keys()];
    const remove = savedFolderId.value === folderId;
    pendingFolderId.value = folderId;
    try {
      if (remove) await unfavoriteAssets(assetIds);
      else await favoriteAssetsToFolder(assetIds, folderId);
      if (selection === checkedAssets.value) savedFolderId.value = remove ? undefined : folderId;
      events.emit("favoriteChanged", { assetId: assetIds[0]!, favorite: !remove });
      toast.add({
        title: remove ? t("ContextMenu.UnfavoriteSuccess") : t("Tree.MultiFavoriteSuccess", { count: assetIds.length }),
        color: "success",
        icon: remove ? "i-lucide-star-off" : "i-lucide-star",
        duration: 2500
      });
    } catch (error) {
      addErrorToast({
        title: remove ? t("ContextMenu.UnfavoriteFailed") : t("Tree.MultiFavoriteFailed"),
        error,
        icon: "i-lucide-circle-alert",
        duration: 4000
      });
    } finally {
      pendingFolderId.value = undefined;
    }
  };
  return { savedFolderId, pendingFolderId, toggle };
}

export const useFavoriteFolders = (view: "tree" | "menu" | "all" = "tree", assetId?: () => string | undefined) => {
  const { loggedIn, currentAccountId, currentSite } = storeToRefs(useUserInfoStore());
  const sessionReady = useClientSessionReady(() => currentAccountId.value);
  const readyContext = computed(() =>
    loggedIn.value && sessionReady.value ? JSON.stringify([currentSite.value, currentAccountId.value]) : ""
  );
  const root = view === "tree" ? useState("favorite-sidebar-root", newRoot) : ref(newRoot());
  const folders = toRef(root.value, "children");
  const rootAssets = toRef(root.value, "assets");
  const currentFolderId = ref<string | null>();
  const loading = computed(() => !!root.value.loading);
  let generation = 0;
  let expandedIds = new Set<string>();
  let pending = new WeakMap<FavoriteFolder, Promise<void>>();

  watch(
    readyContext,
    () => {
      generation++;
      pending = new WeakMap();
      expandedIds.clear();
      Object.assign(root.value, newRoot());
      currentFolderId.value = undefined;
    },
    { flush: "sync" }
  );

  const loadPage = async (folder: FavoriteFolder, offset: number, isCurrent: () => boolean) => {
    const isRoot = folder === root.value;
    if (view === "all") {
      const snapshot = await loadFavoriteList();
      if (isCurrent()) Object.assign(folder, snapshot, { loaded: true });
      return;
    }

    const page =
      view === "menu"
        ? await getFavoriteFolderChoices(assetId?.())
        : await getFavoriteTreeChildren(isRoot ? undefined : folder.id, offset);
    if (!isCurrent()) return;
    const nextOffset = page.asset_pagination?.next_offset;
    if (page.asset_pagination?.has_more && (nextOffset == null || nextOffset <= offset)) {
      throw new Error("Favorite asset pagination did not advance");
    }
    if (!offset) {
      const children = [];
      for (const row of page.results) {
        if (row.id === "favorite-root") {
          folder.assetCount = row.assets_amount;
        } else if (row.meta.type === "node") {
          children.push({
            id: row.meta.data.id ?? row.id.replace(/^favorite-folder:/, ""),
            name: row.name,
            parent: row.pId?.startsWith("favorite-folder:")
              ? row.pId.slice("favorite-folder:".length)
              : isRoot
                ? null
                : folder.id,
            assets_amount: row.assets_amount
          });
        }
      }
      if (isRoot)
        expandedIds = new Set(
          flattenFolders(folder.children)
            .filter((child) => child.open)
            .map((child) => child.id)
        );
      folder.children = restoreFavoriteFolderOpenState(normalizeFolders(children), expandedIds);
      folder.assets = [];
      if (view === "menu") currentFolderId.value = page.current_folder_id;
    }
    const seen = new Set(folder.assets.map((asset) => asset.id));
    for (const row of page.results) {
      if (row.meta.type !== "asset") continue;
      const asset = assetFromRaw(row);
      if (asset && !seen.has(asset.id)) {
        folder.assets.push(asset);
        seen.add(asset.id);
      }
    }
    folder.nextOffset = page.asset_pagination?.has_more ? (nextOffset ?? undefined) : undefined;
    folder.loaded = true;
  };

  const loadFolder = (folder: FavoriteFolder, offset = 0) => {
    const active = pending.get(folder);
    if (active) return active;
    if (!readyContext.value) return Promise.resolve();
    folder.loading = true;
    const request = loadPage(folder, offset, isCurrent)
      .catch((error) => {
        if (isCurrent()) throw error;
      })
      .finally(() => {
        if (pending.get(folder) === request) {
          pending.delete(folder);
          folder.loading = false;
        }
      });
    function isCurrent() {
      return pending.get(folder) === request && !!readyContext.value;
    }
    pending.set(folder, request);
    return request;
  };

  const load = (refresh = false) => {
    // Supersede only the root request. If the refresh fails, the visible
    // children must still be able to finish their own requests.
    if (refresh) pending.delete(root.value);
    return loadFolder(root.value);
  };

  const folderChanged = () => {
    if (view === "menu") useEventBus().emit("favoriteFoldersChanged", undefined);
  };

  const createFolder = async (name: string, parent: string | null = null) => {
    if (isFavoriteFolderNameTooLong(name)) throw new Error("Favorite folder name is too long");
    const version = generation;
    const owner = parent ? flattenFolders(folders.value).find((item) => item.id === parent) : root.value;
    if (!owner || !readyContext.value) return null;
    if (view === "tree" && (!owner.loaded || owner.loading)) await loadFolder(owner);
    if (view === "menu" && (!root.value.loaded || loading.value)) await load();
    if (version !== generation || !readyContext.value) return null;
    const uniqueName = uniqueItemName(owner.children, name);
    const created = await createFavoriteFolder({ name: uniqueName, parent });
    const id = String((created as { id?: unknown } | null)?.id || "");
    if (!id || version !== generation) return null;
    const child: FavoriteFolder = {
      id,
      name: uniqueName,
      parent,
      children: [],
      assets: [],
      open: false,
      assetCount: 0
    };
    owner.children.unshift(child);
    folderChanged();
    return child;
  };

  const renameFolder = async (id: string, name: string) => {
    if (isFavoriteFolderNameTooLong(name)) throw new Error("Favorite folder name is too long");
    const folder = flattenFolders(folders.value).find((item) => item.id === id);
    if (!folder) return;
    if (hasFavoriteFolderName(folders.value, name, folder.parent, id)) {
      throw new Error(FAVORITE_FOLDER_DUPLICATE_NAME);
    }
    await updateFavoriteFolder(id, { name, parent: folder.parent });
    folder.name = name;
    favoriteFolderSiblings(folders.value, folder.parent).sort((a, b) => a.name.localeCompare(b.name));
    folderChanged();
  };

  const removeFolder = async (id: string) => {
    const folder = flattenFolders(folders.value).find((item) => item.id === id);
    if (!folder) return;
    const siblings = favoriteFolderSiblings(folders.value, folder.parent);
    await deleteFavoriteFolder(id);
    const index = siblings.indexOf(folder);
    if (index !== -1) siblings.splice(index, 1);
    folderChanged();
  };

  const favoriteToFolder = async (assetId: string, folderId: string | null) => {
    await favoriteAssetToFolder(assetId, folderId);
    useEventBus().emit("favoriteChanged", { assetId, favorite: true });
  };

  const renameFavoriteAsset = (assetId: string, name: string) => {
    const visit = (folder: FavoriteFolder) => {
      for (const asset of folder.assets) {
        if (asset.id === assetId) asset.name = name;
      }
      for (const child of folder.children) visit(child);
    };
    for (const folder of folders.value) visit(folder);
    for (const asset of rootAssets.value) {
      if (asset.id === assetId) asset.name = name;
    }
  };

  return {
    root,
    folders,
    rootAssets,
    currentFolderId,
    loading,
    readyContext,
    load,
    loadFolder,
    createFolder,
    renameFolder,
    removeFolder,
    favoriteToFolder,
    renameFavoriteAsset
  };
};

export const useFlatFavoriteMenu = () => {
  const { t } = useI18n();
  const { addErrorToast } = useErrorToast();
  const { folders, load, favoriteToFolder } = useFavoriteFolders("menu");
  const flatFavoriteFolders = computed(() => flattenFolders(folders.value));
  const loadFavoriteFolders = async () => {
    try {
      await load();
    } catch (error) {
      addErrorToast({ title: t("Common.OperationFailed"), error });
    }
  };
  return { flatFavoriteFolders, loadFavoriteFolders, favoriteToFolder };
};
