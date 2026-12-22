import type { DropdownMenuItem } from "@nuxt/ui";
import type { ConnectionFormInfo } from "~/composables/useAssetConnection";
import type { ConnectMethod } from "~/composables/useConnectMethods";
import type { FavoriteFolder } from "~/composables/useFavoriteFolders";
import type { AssetDetail, AssetItem, ConnectionInfo, RdpGraphics } from "~/types";
import { favoriteAssetsToFolder, getAssetDetailRequest } from "~/composables/useApiRequest";
import { isAssetNameTaken } from "~/composables/useAssetTree";
import {
  isConnectMethodAvailable,
  isExternalClientConnectMethod,
  pickConnectMethod,
  useConnectMethods
} from "~/composables/useConnectMethods";
import { findFavoriteAssetFolderId, getFavoriteRootAssetCount } from "~/composables/useFavoriteFolders";
import { buildSessionPath } from "~/composables/useSessionWindowConnect";
import { useShareLink } from "~/composables/useShareLink";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { writeClipboardText } from "~/utils/clipboard";
import {
  getVisibleConnectionProtocols,
  hasReusableSavedConnection,
  isSavedConnectionAvailable
} from "~/utils/connection";
import { hasItemName, isItemNameTooLong } from "~/utils/itemName";

const toSavedFormInfo = (saved: ConnectionInfo): ConnectionFormInfo => ({
  protocol: saved.protocol,
  account: saved.username,
  accountId: saved.accountId,
  accountMode: saved.accountMode || "hosted",
  manualUsername: saved.manualUsername || "",
  manualPassword: "",
  personalCredentialId: saved.personalCredentialId,
  personalCredentialVersion: saved.personalCredentialVersion,
  personalCredentialSecretType: saved.personalCredentialSecretType || "password",
  savePersonalCredential: false,
  dynamicPassword: saved.dynamicPassword || "",
  rememberSecret: !!saved.rememberSecret,
  rememberSelection: true,
  connectMethod: saved.connectMethod || "",
  connectOptions: saved.connectOptions || {},
  availableProtocols: saved.availableProtocols || []
});

const liveAssetConnect = {
  withSelection: (_asset: AssetItem) => {},
  connect: (_asset: AssetItem) => {}
};
let assetConnectBusBound = false;

function bindAssetConnectBus() {
  if (assetConnectBusBound) return;
  assetConnectBusBound = true;
  const bus = useEventBus();
  bus.on("workspaceConnectAsset", (asset) => liveAssetConnect.withSelection(asset), false);
  bus.on("workspaceQuickConnectAsset", (asset) => liveAssetConnect.connect(asset), false);
}

export function useSidebarAssetActions() {
  const { t } = useI18n();
  const toast = useToast();
  const isNarrowScreen = useMediaQuery("(max-width: 767px)");
  const { addErrorToast } = useErrorToast();
  const { appConfig, setCollapse } = useSettingManager();
  const { closeHoverPreview } = useSidebarLayout();
  const { confirmConnection } = useAssetConnection();
  const { getMethodsForProtocol } = useConnectMethods();
  const { configure, launchWithInfo } = useConnectionLauncher();
  const { activeTab, canSplitWorkspace, openSession, openSetupSession, splitWorkspace } = useWorkspaceTabs();
  const { dispatchAssetWindow } = useAssetWindowLauncher();
  const { siteLink } = useShareLink();
  const { handleAssetFavorite, handleAssetRename, handleAssetUnfavorite } = useAssetAction();
  const {
    folders: favoriteFolders,
    rootAssets: favoriteRootAssets,
    load: loadFavoriteFolders,
    favoriteToFolder
  } = useFavoriteFolders();
  const { recentConnections } = useRecentConnections();
  const userInfoStore = useUserInfoStore();
  const { currentUser, loggedIn } = storeToRefs(userInfoStore);

  const contextMenuVisible = ref(false);
  const contextMenuPosition = ref({ x: 0, y: 0 });
  const contextMenuAsset = ref<AssetItem | null>(null);
  const renameModalOpen = ref(false);
  const renameAsset = ref<AssetItem | null>(null);
  const renameValue = ref("");
  const assetDetails = shallowRef<{ asset: Pick<AssetItem, "id" | "name" | "address">; detail?: AssetDetail | null }>();
  const collectFavoriteAssets = (folders = favoriteFolders.value): AssetItem[] =>
    folders.flatMap((folder: FavoriteFolder) => [...folder.assets, ...collectFavoriteAssets(folder.children)]);
  const renameNameTooLong = computed(() => isItemNameTooLong(renameValue.value));
  const renameNameDuplicate = computed(() => {
    const name = renameValue.value;
    const id = renameAsset.value?.id;
    if (!name.trim() || !id) return false;
    return (
      isAssetNameTaken(name, id) ||
      hasItemName(collectFavoriteAssets(), name, id) ||
      hasItemName(favoriteRootAssets.value, name, id) ||
      hasItemName(recentConnections.value, name, id)
    );
  });
  const renameDisabled = computed(() => {
    const name = renameValue.value.trim();
    return !name || name === renameAsset.value?.name || renameNameTooLong.value || renameNameDuplicate.value;
  });

  const loadAssetConnectionDetails = async (asset: AssetItem) => {
    const detail = await getAssetDetailRequest(asset.id, asset.org_id || currentUser.value?.org?.id || "");

    return {
      ...asset,
      permedAccounts: detail.permed_accounts ?? asset.permedAccounts ?? [],
      permedProtocols: detail.permed_protocols ?? asset.permedProtocols ?? []
    };
  };

  // A list or batch selection can outlive a settings reset.
  const withCurrentConnection = (asset: AssetItem) => ({
    ...asset,
    savedConnection: userInfoStore.getConnectionInfoForAsset(asset.id) || undefined
  });

  const connectWithSavedConnection = async (asset: AssetItem) => {
    const rememberedAsset = withCurrentConnection(asset);
    const remembered = rememberedAsset.savedConnection;

    if (!remembered || !hasReusableSavedConnection(rememberedAsset)) {
      openSetupSession(rememberedAsset);
      return;
    }

    let connectAsset: AssetItem;
    try {
      connectAsset = await loadAssetConnectionDetails(rememberedAsset);
    } catch (error) {
      addErrorToast({
        title: t("ConnectError.ConnectFailed"),
        description: String(error),
        icon: "line-md:close-circle",
        progress: true,
        duration: 4000
      });
      return;
    }

    if (!isSavedConnectionAvailable(connectAsset)) {
      openSetupSession(connectAsset);
      return;
    }

    const saved = connectAsset.savedConnection!;
    const session = openSession(connectAsset, {
      protocol: saved.protocol,
      account: saved.username,
      connectMethod: saved.connectMethod
    });

    await confirmConnection(connectAsset, {
      ...toSavedFormInfo(saved),
      tabId: session.id
    });
  };

  const getBatchSavedInfo = async (asset: AssetItem) => {
    const saved = asset.savedConnection;
    if (!saved?.connectMethod || !hasReusableSavedConnection(asset) || !isSavedConnectionAvailable(asset)) return null;

    const methods = await getMethodsForProtocol(saved.protocol, asset.id).catch(() => []);
    return isConnectMethodAvailable(saved.connectMethod, methods, saved.protocol, appConfig.value)
      ? toSavedFormInfo(saved)
      : null;
  };

  const handleOpenMultipleAssets = async (assets: AssetItem[]) => {
    const selected = assets.map(withCurrentConnection);
    const details = await Promise.allSettled(selected.map((asset) => loadAssetConnectionDetails(asset)));
    const connectableAssets = details.flatMap((result) => {
      if (result.status !== "fulfilled") return [];
      const permedProtocols = getVisibleConnectionProtocols(result.value.permedProtocols);
      return permedProtocols.length ? [{ ...result.value, permedProtocols }] : [];
    });

    if (connectableAssets.length === 0) {
      const failed = details.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") {
        addErrorToast({
          title: t("ConnectError.ConnectFailed"),
          description: String(failed.reason),
          icon: "i-lucide-circle-alert",
          duration: 4000
        });
        return;
      }

      toast.add({
        title: t("Tree.MultiOpenNoConnectable"),
        color: "warning",
        icon: "i-lucide-circle-alert",
        duration: 3000
      });
      return;
    }

    const savedInfos = await Promise.all(connectableAssets.map(getBatchSavedInfo));
    const total = savedInfos.filter((info) => !info).length;
    let position = 0;
    const configured = [];
    for (const [index, asset] of connectableAssets.entries()) {
      const info = savedInfos[index] ?? (await configure(asset, { position: ++position, total }));
      if (!info) return;
      configured.push({ asset, info });
    }

    const aclBatchId =
      configured.length > 1 ? globalThis.crypto?.randomUUID?.() || `batch-${Date.now()}-${Math.random()}` : undefined;
    void Promise.all(configured.map(({ asset, info }) => launchWithInfo(asset, info, { aclBatchId })));

    const skipped = assets.length - connectableAssets.length;
    if (skipped > 0) {
      toast.add({
        title: t("Tree.MultiOpenSkipped", { count: skipped }),
        color: "warning",
        icon: "i-lucide-circle-alert",
        duration: 3500
      });
    }
  };

  const handleFavoriteMultipleAssets = async (assets: AssetItem[], folderId: string | null) => {
    const assetIds = [...new Set(assets.map((asset) => asset.id).filter(Boolean))];
    if (assetIds.length === 0) return;

    try {
      await favoriteAssetsToFolder(assetIds, folderId);
      const reload = loadFavoriteFolders();
      useEventBus().emit("favoriteChanged", { assetId: assetIds[0]!, favorite: true });
      await reload;
      toast.add({
        title: t("Tree.MultiFavoriteSuccess", { count: assetIds.length }),
        color: "success",
        icon: "i-lucide-star",
        duration: 2500
      });
    } catch (error) {
      addErrorToast({
        title: t("Tree.MultiFavoriteFailed"),
        error,
        icon: "i-lucide-circle-alert",
        duration: 4000
      });
    }
  };

  const handleAssetConnect = async (asset: AssetItem) => {
    closeHoverPreview();
    if (isNarrowScreen.value) setCollapse(true);
    await connectWithSavedConnection(asset);
  };

  const openAssetInCurrentWorkspace = (asset: AssetItem) => {
    contextMenuVisible.value = false;

    const currentTab = activeTab.value;
    if (!currentTab) {
      openSetupSession(asset);
      return;
    }

    const direction = canSplitWorkspace(currentTab.id, "vertical")
      ? "vertical"
      : canSplitWorkspace(currentTab.id, "horizontal")
        ? "horizontal"
        : null;

    if (!direction) {
      toast.add({
        title: t("WorkspacePane.SplitLimitTitle"),
        description: t("WorkspacePane.SplitLimitDescription"),
        color: "warning",
        icon: "i-lucide-circle-alert"
      });
      return;
    }

    const [pane] = splitWorkspace(currentTab.id, direction);
    if (!pane) return;

    openSetupSession(asset, { paneId: pane.id });
  };

  const handleAssetQuickConnect = (asset: AssetItem) => {
    closeHoverPreview();
    connectWithSavedConnection(asset);
  };

  const handleAssetConnectWithSelection = (asset: AssetItem) => {
    closeHoverPreview();
    openSetupSession(asset);
  };

  liveAssetConnect.withSelection = handleAssetConnectWithSelection;
  liveAssetConnect.connect = handleAssetConnect;
  bindAssetConnectBus();

  const toWindowConnectionInfo = (connection: {
    protocol?: string;
    username?: string;
    accountId?: string;
    accountMode?: "hosted" | "dynamic" | "manual" | "anonymous";
    manualUsername?: string;
    rememberSecret?: boolean;
    connectMethod?: string;
    connectOptions?: RdpGraphics;
  }) => ({
    protocol: connection.protocol || "",
    account: connection.username || "",
    accountId: connection.accountId,
    accountMode: connection.accountMode || "hosted",
    manualUsername: connection.manualUsername || "",
    manualPassword: "",
    dynamicPassword: "",
    rememberSecret: Boolean(connection.rememberSecret),
    connectMethod: connection.connectMethod || "",
    connectOptions: connection.connectOptions
  });

  const handleAssetOpenInNewWindow = async (asset: AssetItem) => {
    contextMenuVisible.value = false;
    const rememberedAsset = withCurrentConnection(asset);
    const saved = rememberedAsset.savedConnection;
    const preference = userInfoStore.getConnectionPreferenceForAsset(asset.id);
    const selection = { ...(preference || {}), ...(saved || {}) };
    const protocol = selection.protocol || "";
    const dispatchProtocol = protocol || asset.permedProtocols?.[0]?.name || "";
    let methods: ConnectMethod[] = [];

    if (dispatchProtocol) {
      try {
        methods = await getMethodsForProtocol(dispatchProtocol, asset.id);
      } catch {
        // Open the session window when methods cannot be loaded; it can still show the connection form.
      }
    }

    const connectionInfo = toWindowConnectionInfo({
      ...selection,
      protocol: protocol || dispatchProtocol,
      connectMethod: pickConnectMethod(
        dispatchProtocol,
        methods,
        selection.connectMethod || "",
        userInfoStore.getConnectionPreferenceForProtocol(dispatchProtocol)?.connectMethod || "",
        appConfig.value
      )
    });
    const externalClient = Boolean(
      dispatchProtocol &&
      connectionInfo.connectMethod &&
      isExternalClientConnectMethod(connectionInfo.connectMethod, methods, connectionInfo.connectOptions)
    );

    try {
      if (hasReusableSavedConnection(rememberedAsset)) {
        const detailed = await loadAssetConnectionDetails(rememberedAsset);
        detailed.savedConnection = saved || undefined;
        if (isSavedConnectionAvailable(detailed)) {
          await dispatchAssetWindow(externalClient, detailed, connectionInfo, () =>
            launchWithInfo(detailed, {
              ...connectionInfo,
              personalCredentialId: saved?.personalCredentialId,
              personalCredentialVersion: saved?.personalCredentialVersion,
              personalCredentialSecretType: saved?.personalCredentialSecretType,
              savePersonalCredential: false,
              dynamicPassword: saved?.dynamicPassword || ""
            })
          );
          return;
        }
      }

      if (!externalClient) {
        await dispatchAssetWindow(false, rememberedAsset, undefined, async () => undefined);
        return;
      }

      const detailed = await loadAssetConnectionDetails(rememberedAsset);
      detailed.savedConnection = saved || undefined;
      const info = await configure(detailed, { protocol: dispatchProtocol });
      if (!info) return;
      const selectedMethods = await getMethodsForProtocol(info.protocol, detailed.id);
      await dispatchAssetWindow(
        isExternalClientConnectMethod(info.connectMethod, selectedMethods, info.connectOptions),
        detailed,
        info,
        () => launchWithInfo(detailed, info)
      );
    } catch (error) {
      addErrorToast({
        title: t("ConnectError.ConnectFailed"),
        description: String(error),
        icon: "i-lucide-circle-alert",
        duration: 4000
      });
    }
  };

  const copyAsset = async (asset: AssetItem, link = false) => {
    contextMenuVisible.value = false;
    try {
      let text = [asset.name, asset.address].filter(Boolean).join(" ");
      if (link) {
        const orgId = asset.org_id || currentUser.value?.org?.id;
        const accountId = userInfoStore.currentAccountId;
        // Check the sender's visibility here. The recipient's permissions govern connection.
        const detail = await getAssetDetailRequest(asset.id, orgId);
        if (accountId !== userInfoStore.currentAccountId || !userInfoStore.canRequestConnection) return;
        const targetOrg = detail.org_id || orgId;
        text = targetOrg ? siteLink(`/luna${buildSessionPath({ ...asset, org_id: targetOrg })}`) : "";
        if (!text) throw new Error(t("ConnectionRequest.Unavailable"));
      }
      await writeClipboardText(text);
      toast.add({ title: t("Common.CopySuccess"), color: "success", duration: 1200 });
    } catch (error) {
      addErrorToast({ title: t("Common.CopyFailed"), error, icon: "i-lucide-circle-alert" });
    }
  };

  const openRenameModal = (asset: AssetItem) => {
    contextMenuVisible.value = false;
    renameAsset.value = asset;
    renameValue.value = asset.name || "";
    renameModalOpen.value = true;
  };

  const updateAssetDetailsModal = (open: boolean) => {
    if (!open) assetDetails.value = undefined;
  };

  const openAssetDetails = async (asset: AssetItem) => {
    contextMenuVisible.value = false;
    const selection = { asset: { id: asset.id, name: asset.name, address: asset.address } };
    assetDetails.value = selection;

    const detail = await getAssetDetailRequest(asset.id, asset.org_id || currentUser.value?.org?.id || "").catch(
      () => null
    );
    if (assetDetails.value === selection) assetDetails.value = { ...selection, detail };
  };

  const submitAssetRename = () => {
    const asset = renameAsset.value;
    const name = renameValue.value.trim();
    if (!asset || !name || name === asset.name || renameNameTooLong.value || renameNameDuplicate.value) return;

    handleAssetRename(asset.id, name);
    renameModalOpen.value = false;
    renameAsset.value = null;
  };

  const updateRenameModal = (open: boolean) => {
    renameModalOpen.value = open;
    if (!open) renameAsset.value = null;
  };

  const toggleAssetFavorite = async (asset: AssetItem, favorite: boolean) => {
    const succeeded = favorite ? await handleAssetFavorite(asset.id) : await handleAssetUnfavorite(asset.id);
    if (!succeeded) return;
    useEventBus().emit("favoriteChanged", { assetId: asset.id, favorite });
  };

  const addAssetToFavoriteFolder = async (asset: AssetItem, folderId: string | null) => {
    contextMenuVisible.value = false;
    try {
      await favoriteToFolder(asset.id, folderId);
      toast.add({ title: t("Favorite.AddSuccess"), color: "success", icon: "i-lucide-star" });
    } catch (error) {
      addErrorToast({
        title: t("Favorite.AddFailed"),
        error,
        icon: "i-lucide-circle-alert"
      });
    }
  };

  const handleAssetContextMenu = (asset: AssetItem, event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();

    contextMenuAsset.value = asset;
    contextMenuPosition.value = { x: event.clientX, y: event.clientY };
    contextMenuVisible.value = true;
  };

  const addContextMenuAssetToFavoriteFolder = (folderId: string | null) => {
    const asset = contextMenuAsset.value;
    if (asset) void addAssetToFavoriteFolder(asset, folderId);
  };

  const assetContextMenuItems = computed<DropdownMenuItem[]>(() => {
    if (!contextMenuAsset.value) return [];
    const asset = withCurrentConnection(contextMenuAsset.value);

    const isFavorited = !!asset.isFavorite;
    const currentFolderId = findFavoriteAssetFolderId(asset.id, favoriteFolders.value, favoriteRootAssets.value);
    const favoriteRootAssetCount = getFavoriteRootAssetCount(favoriteFolders.value, favoriteRootAssets.value);
    const folderItems: DropdownMenuItem[] = [
      {
        label: t("Favorite.All"),
        type: "label",
        favoriteFolderTree: true,
        favoriteFolders: favoriteFolders.value,
        favoriteRootAssetCount,
        currentFavoriteFolderId: currentFolderId,
        class: "w-max min-w-full p-0",
        ui: {
          itemWrapper: "w-full min-w-max overflow-visible",
          itemLabel: "w-full overflow-visible"
        }
      }
    ];

    return [
      ...(hasReusableSavedConnection(asset)
        ? [
            {
              label: t("ContextMenu.QuickConnect"),
              icon: "i-lucide-zap",
              onSelect: () => {
                contextMenuVisible.value = false;
                handleAssetQuickConnect(asset);
              }
            } satisfies DropdownMenuItem
          ]
        : []),
      {
        label: t("ContextMenu.Connect"),
        icon: "i-lucide-plug",
        onSelect: () => {
          contextMenuVisible.value = false;
          handleAssetConnectWithSelection(asset);
        }
      },
      {
        label: t("ContextMenu.OpenInCurrentTab"),
        icon: "i-lucide-panels-top-left",
        onSelect: () => {
          openAssetInCurrentWorkspace(asset);
        }
      },
      {
        label: t("ContextMenu.OpenInNewWindow"),
        icon: "i-lucide-square-arrow-out-up-right",
        onSelect: () => handleAssetOpenInNewWindow(asset)
      },
      { type: "separator" },
      {
        label: t("ContextMenu.CopyAssetName"),
        icon: "i-lucide-copy",
        onSelect: () => copyAsset(asset)
      },
      ...(userInfoStore.canRequestConnection
        ? [
            {
              label: t("ConnectionRequest.CopyAssetLink"),
              icon: "i-lucide-link",
              onSelect: () => copyAsset(asset, true)
            } satisfies DropdownMenuItem
          ]
        : []),
      {
        label: t("AssetCard.Details"),
        icon: "i-lucide-info",
        onSelect: () => openAssetDetails(asset)
      },
      { type: "separator" },
      {
        label: t("ContextMenu.Rename"),
        icon: "i-lucide-pencil",
        onSelect: () => openRenameModal(asset)
      },
      {
        label: t("Favorite.AddToFolder"),
        icon: "lucide:star",
        children: folderItems,
        ui: { content: "favorite-folder-submenu w-72 max-h-[70vh]" }
      },
      ...(isFavorited
        ? [
            {
              label: t("ContextMenu.Unfavorite"),
              icon: "lucide:star-off",
              onSelect: () => {
                contextMenuVisible.value = false;
                void toggleAssetFavorite(asset, false);
              }
            } satisfies DropdownMenuItem
          ]
        : [])
    ];
  });

  watch([() => userInfoStore.currentAccountId, () => currentUser.value?.org?.id, loggedIn], () => {
    updateAssetDetailsModal(false);
  });
  watch(
    loggedIn,
    (value) => {
      if (value) loadFavoriteFolders();
    },
    { immediate: true }
  );

  return {
    handleAssetConnect,
    handleOpenMultipleAssets,
    handleFavoriteMultipleAssets,
    handleAssetContextMenu,
    addContextMenuAssetToFavoriteFolder,
    assetContextMenuItems,
    contextMenuVisible,
    contextMenuPosition,
    assetDetails,
    updateAssetDetailsModal,
    renameModalOpen,
    renameAsset,
    renameValue,
    renameDisabled,
    renameNameTooLong,
    renameNameDuplicate,
    submitAssetRename,
    updateRenameModal
  };
}
