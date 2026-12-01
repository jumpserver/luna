import type { AssetItem } from "~/types";
import {
  createFavoriteFolder,
  deleteFavoriteFolder,
  favoriteAssetToFolder,
  getFavoriteAssets,
  getFavoriteFolders,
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
        assetCount: 0,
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

const folderIdFromRaw = (raw: any): string | null => {
  const value = raw?.folder;
  if (!value) return null;
  return String(value?.id || value);
};

export const useFavoriteFolders = () => {
  const userInfoStore = useUserInfoStore();
  const { loggedIn, currentAccountId, currentSite } = storeToRefs(userInfoStore);
  const sessionReady = useClientSessionReady(() => currentAccountId.value);
  const canLoad = computed(() => loggedIn.value && sessionReady.value);
  const context = computed(() => (loggedIn.value ? JSON.stringify([currentSite.value, currentAccountId.value]) : ""));
  const folders = useState<FavoriteFolder[]>("favorite-folders", () => []);
  const rootAssets = useState<AssetItem[]>("favorite-root-assets", () => []);
  const loading = useState<boolean>("favorite-folders-loading", () => false);
  const stateVersion = useState<number>("favorite-folders-state-version", () => 0);
  const activeRequestId = useState<number>("favorite-folders-active-request-id", () => 0);
  const nextRequestId = useState<number>("favorite-folders-next-request-id", () => 0);
  const pendingReload = useState<boolean>("favorite-folders-pending-reload", () => false);
  const loaded = useState("favorite-folders-loaded", () => false);
  const loadedContext = useState("favorite-folders-context", () => "");

  const load = async () => {
    if (!canLoad.value) return;
    if (loading.value) {
      pendingReload.value = true;
      return;
    }
    loading.value = true;
    const requestId = nextRequestId.value + 1;
    const requestVersion = stateVersion.value;
    const requestAccountId = currentAccountId.value;
    nextRequestId.value = requestId;
    activeRequestId.value = requestId;
    try {
      const [folderData, assetData] = await Promise.all([getFavoriteFolders(), getFavoriteAssets().catch(() => [])]);
      if (requestVersion !== stateVersion.value || requestAccountId !== currentAccountId.value || !canLoad.value)
        return;
      const openFolderIds = new Set(
        flattenFolders(folders.value)
          .filter((folder) => folder.open)
          .map((folder) => folder.id)
      );
      const normalizedFolders = restoreFavoriteFolderOpenState(normalizeFolders(folderData), openFolderIds);
      const folderMap = new Map(flattenFolders(normalizedFolders).map((folder) => [folder.id, folder]));
      const nextRootAssets: AssetItem[] = [];

      for (const raw of rawList(assetData)) {
        const asset = assetFromRaw(raw);
        if (!asset) continue;

        const folderId = folderIdFromRaw(raw);
        const folder = folderId ? folderMap.get(folderId) : undefined;
        if (folder) folder.assets.push(asset);
        else nextRootAssets.push(asset);
      }

      for (const folder of normalizedFolders) updateFavoriteFolderAssetCount(folder);

      folders.value = normalizedFolders;
      rootAssets.value = nextRootAssets;
      loaded.value = true;
    } catch (error) {
      if (requestVersion === stateVersion.value && requestAccountId === currentAccountId.value && canLoad.value)
        throw error;
    } finally {
      if (activeRequestId.value === requestId) {
        activeRequestId.value = 0;
        loading.value = false;
        if (pendingReload.value && canLoad.value) {
          pendingReload.value = false;
          void loadAutomatically();
        }
      }
    }
  };

  function loadAutomatically() {
    return load().catch((error) => console.warn("Failed to load favorite folders", error));
  }

  const createFolder = async (name: string, parent: string | null = null) => {
    if (isFavoriteFolderNameTooLong(name)) throw new Error("Favorite folder name is too long");
    const created = await createFavoriteFolder({
      name: uniqueItemName(favoriteFolderSiblings(folders.value, parent), name),
      parent
    });
    await load();
    const createdId = String((created as { id?: unknown } | null)?.id || "");
    const createdFolder = createdId ? flattenFolders(folders.value).find((folder) => folder.id === createdId) : null;
    if (!createdFolder) return null;

    const siblings = favoriteFolderSiblings(folders.value, parent);
    const createdIndex = siblings.findIndex((folder) => folder.id === createdId);
    if (createdIndex > 0) {
      siblings.splice(createdIndex, 1);
      siblings.unshift(createdFolder);
    }
    return createdFolder;
  };

  const renameFolder = async (id: string, name: string) => {
    if (isFavoriteFolderNameTooLong(name)) throw new Error("Favorite folder name is too long");
    const folder = flattenFolders(folders.value).find((item) => item.id === id);
    if (folder && hasFavoriteFolderName(folders.value, name, folder.parent, id)) {
      throw new Error(FAVORITE_FOLDER_DUPLICATE_NAME);
    }
    await updateFavoriteFolder(id, { name, parent: folder?.parent ?? null });
    await load();
  };

  const removeFolder = async (id: string) => {
    await deleteFavoriteFolder(id);
    await load();
  };

  const favoriteToFolder = async (assetId: string, folderId: string | null) => {
    await favoriteAssetToFolder(assetId, folderId);
    await load();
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

  watch(
    [context, canLoad],
    ([nextContext, ready]) => {
      // Multiple consumers share one snapshot and one request per account context.
      if (loadedContext.value !== nextContext) {
        loadedContext.value = nextContext;
        stateVersion.value += 1;
        activeRequestId.value = 0;
        loading.value = false;
        pendingReload.value = false;
        loaded.value = false;
        folders.value = [];
        rootAssets.value = [];
      }
      if (!ready) {
        if (loading.value) {
          stateVersion.value += 1;
          activeRequestId.value = 0;
          loading.value = false;
          pendingReload.value = true;
        }
        return;
      }
      if ((!loaded.value || pendingReload.value) && !loading.value) {
        pendingReload.value = false;
        void loadAutomatically();
      }
    },
    { immediate: true }
  );
  return {
    folders,
    rootAssets,
    loading,
    load,
    createFolder,
    renameFolder,
    removeFolder,
    favoriteToFolder,
    renameFavoriteAsset
  };
};
