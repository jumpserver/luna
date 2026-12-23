<script setup lang="ts">
import type { DropdownMenuItem, NavigationMenuItem } from "@nuxt/ui";
import type { AssetDetailField, AssetTreeSearchTarget } from "~/types";
import { useLocalStorage } from "@vueuse/core";

import { getAuthorizedAssets } from "~/composables/useApiRequest";
import { TREE_SEARCH_LIMIT } from "~/composables/useAssetTree";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useSidebarSectionControls } from "~/composables/useSidebarSectionControls";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { ITEM_NAME_MAX_LENGTH } from "~/utils/itemName";

const { t } = useI18n();
const localePath = useLocalePath();
const {
  collapse,
  sidebarAssetsOpen: assetTreeOpen,
  sidebarOpenPanel,
  setSidebarAssetsOpen,
  modernIsland
} = useSettingManager();
const { hoverPreviewOpen } = useSidebarLayout();
const visuallyCollapsed = computed(() => collapse.value && !hoverPreviewOpen.value);
const { activeWorkspaceMode } = useWorkspaceMode();
const showTools = computed(() => isDesktopRuntime());
const {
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
} = useSidebarAssetActions();

const assetDetailText = (field?: AssetDetailField) =>
  typeof field === "string" ? field : field?.label || field?.name || field?.value;

const assetDetailsRows = computed(() => {
  const detail = assetDetails.value?.detail;
  if (!detail) return [];

  const spec = detail.spec_info;
  return [
    { label: t("AssetCard.Organization"), value: detail.org_name || detail.org_id },
    { label: t("AssetCard.Platform"), value: assetDetailText(detail.platform) },
    { label: t("AssetCard.Category"), value: assetDetailText(detail.category) },
    { label: t("AssetCard.Type"), value: assetDetailText(detail.type) },
    { label: t("AssetCard.Zone"), value: assetDetailText(detail.zone) },
    {
      label: t("AssetCard.Labels"),
      value: detail.labels
        ?.flatMap((label) => (label ? [[label.name, label.value].filter(Boolean).join(": ")] : []))
        .join("\n")
    },
    {
      label: t("AssetCard.Status"),
      value:
        detail.is_active == null ? undefined : t(detail.is_active ? "AssetCard.Activated" : "AssetCard.Deactivated")
    },
    { label: t("ConnectionGuide.Database"), value: spec?.db_name },
    { label: t("AssetCard.DomainName"), value: spec?.domain_name },
    { label: t("AssetCard.AllowedUrls"), value: spec?.allowed_urls?.join("\n") },
    { label: t("AssetCard.AssetId"), value: detail.id || assetDetails.value?.asset.id }
  ].filter(({ value }) => value);
});

const isLoading = ref(false);
const sidebarSearch = ref("");
const searchAssetsOpen = ref(false);
const searchPanel = ref<typeof sidebarOpenPanel.value>(null);
const searchTarget = ref<AssetTreeSearchTarget>("all");
const searchLabel = computed(() => {
  if (searchTarget.value === "asset") return t("Sidebar.SearchAssets");
  if (searchTarget.value === "node") return t("Sidebar.SearchNodes");
  return t("Sidebar.SearchAssetsAndNodes");
});
const showSearchLimit = ref(false);
const searchFields = (target: AssetTreeSearchTarget) => {
  if (target === "asset") return t("Sidebar.AssetSearchFields");
  if (target === "node") return t("Sidebar.NodeSearchFields");
  return t("Sidebar.MixedSearchFields");
};
const searchPlaceholder = computed(() => {
  const fields = searchFields(searchTarget.value);
  if (!showSearchLimit.value) return fields;
  const params = { limit: TREE_SEARCH_LIMIT };
  const limit = {
    asset: t("Sidebar.AssetSearchLimit", params),
    node: t("Sidebar.NodeSearchLimit", params),
    all: t("Sidebar.MixedSearchLimit", params)
  };
  return `${fields} ${limit[searchTarget.value]}`;
});
const assetSearchButton = useTemplateRef("assetSearchButton");
const assetSearchInputRef = useTemplateRef("assetSearchInputRef");
const mainAssetTree = useTemplateRef("mainAssetTree");
const workspaceUiAutomationHost = useWorkspaceUiAutomationHost();
const {
  currentCommand: workspaceUiCommand,
  reportSearchQuery: reportWorkspaceSearchQuery,
  resetForContext: resetWorkspaceUiContext,
  searchQuery: workspaceSearchQuery
} = workspaceUiAutomationHost;
const { effectiveSidebarSections, sectionItems, hasSearchableSection } = useSidebarSectionControls();
const userInfoStore = useUserInfoStore();
const { currentAccountId, currentSite, currentUser, loggedIn, orgId } = storeToRefs(userInfoStore);

const showAssetSection = computed(() => effectiveSidebarSections.value.assets);
const visibleShelfPanels = computed(() => ({
  favorites: effectiveSidebarSections.value.favorites,
  snippets: effectiveSidebarSections.value.snippets
}));
const hasVisibleShelfPanel = computed(() => Object.values(visibleShelfPanels.value).some(Boolean));
const showOrganizationMenu = computed(() => loggedIn.value && activeWorkspaceMode.value === "assets");
const showSidebarSearchButton = computed(() => showOrganizationMenu.value && hasSearchableSection.value);

// Only explicit user actions change this preference. A workspace command may
// reveal the input temporarily without changing the next session.
const searchPreferenceKey = computed(() => {
  const user = currentUser.value?.userId || currentAccountId.value;
  return `workspace-asset-search-open:${encodeURIComponent(currentSite.value)}:${encodeURIComponent(user)}`;
});
const searchPreferredOpen = useLocalStorage(searchPreferenceKey, false, { writeDefaults: false });
const commandSearchOpen = ref(false);
const showAssetSearch = computed(
  () => loggedIn.value && hasSearchableSection.value && (searchPreferredOpen.value || commandSearchOpen.value)
);
const sessionReady = useClientSessionReady(() => currentAccountId.value);
watch(
  [showAssetSearch, sessionReady, orgId, currentAccountId],
  async ([open, ready, org, account], previous, onCleanup) => {
    if (!open) sidebarSearch.value = "";
    showSearchLimit.value = false;
    if (!open || !ready || !loggedIn.value) return;

    // One large branch proves the threshold. Never add overlapping branch counts.
    if (org === previous[2] && account === previous[3] && mainAssetTree.value?.exceedsSearchLimit) {
      showSearchLimit.value = true;
      return;
    }
    let current = true;
    onCleanup(() => {
      current = false;
    });
    try {
      const { count } = await getAuthorizedAssets({ fields: "id", limit: 1, offset: 0, order: undefined }, org);
      if (current) showSearchLimit.value = count > TREE_SEARCH_LIMIT;
    } catch {
      // A missing count should never block search.
    }
  },
  { immediate: true }
);

watch(sidebarSearch, (query, previous) => {
  reportWorkspaceSearchQuery(query);
  if (!query.trim()) return;
  // Searching has its own expansion state. Clearing the input restores the
  // user's panels without persisting the automatic fallback.
  if (!previous.trim()) {
    searchAssetsOpen.value = assetTreeOpen.value;
    searchPanel.value = sidebarOpenPanel.value;
  }
  const favoritesOpen = visibleShelfPanels.value.favorites && searchPanel.value === "favorites";
  if (showAssetSection.value) {
    if (!favoritesOpen || workspaceUiCommand.value?.status === "pending") searchAssetsOpen.value = true;
  } else if (!favoritesOpen && visibleShelfPanels.value.favorites) {
    searchPanel.value = "favorites";
  }
});

watch(
  [workspaceSearchQuery, workspaceUiCommand],
  async ([query, command]) => {
    if (command?.status !== "pending" || (command.type !== "set-search" && command.type !== "focus-asset")) {
      return;
    }

    if (query) searchAssetsOpen.value = true;
    else setSidebarAssetsOpen(true);
    if (query && searchTarget.value === "node") searchTarget.value = "asset";
    commandSearchOpen.value = Boolean(query);
    assetSearchInputRef.value?.sync(query);
    if (sidebarSearch.value !== query) sidebarSearch.value = query;
    await nextTick();

    // Empty search has no tree request to acknowledge it, so the sidebar is
    // the final semantic executor for this command.
    if (command.type === "set-search" && !query) reportWorkspaceSearchQuery("");
  },
  { immediate: true }
);

watch(
  [loggedIn, orgId, currentSite, currentAccountId],
  ([isLoggedIn, currentOrgId, site, accountId], [wasLoggedIn, previousOrgId, previousSite, previousAccountId]) => {
    if (
      isLoggedIn === wasLoggedIn &&
      currentOrgId === previousOrgId &&
      site === previousSite &&
      accountId === previousAccountId
    ) {
      return;
    }
    sidebarSearch.value = "";
    searchTarget.value = "all";
    assetSearchInputRef.value?.sync("");
    commandSearchOpen.value = false;
    resetWorkspaceUiContext({ clearSearch: true });
  }
);

const shouldShowOrganizationSelector = computed(() => {
  if (!loggedIn.value) return false;

  return currentUser.value?.xpackLicenseValid !== false;
});

const searchTargetItem = (target: "asset" | "node"): DropdownMenuItem => ({
  label: target === "asset" ? t("Sidebar.SearchTargetAssets") : t("Sidebar.SearchTargetNodes"),
  hint: searchFields(target),
  icon: target === "asset" ? "i-lucide-monitor" : "i-lucide-folder-tree",
  type: "checkbox",
  checked: searchTarget.value === "all" || searchTarget.value === target,
  disabled: searchTarget.value === target,
  onSelect: (event) => event.preventDefault(),
  onUpdateChecked(checked) {
    assetSearchInputRef.value?.flush();
    if (checked) searchTarget.value = "all";
    else if (searchTarget.value === "all") searchTarget.value = target === "asset" ? "node" : "asset";
  }
});

const organizationMenuItems = computed<DropdownMenuItem[][]>(() => [
  [{ label: t("Sidebar.ManageSections"), type: "label" }, ...sectionItems.value],
  [{ label: t("Sidebar.SearchTarget"), type: "label" }, searchTargetItem("asset"), searchTargetItem("node")]
]);

watch(hasSearchableSection, (visible) => {
  if (!visible) commandSearchOpen.value = false;
});

const sideBarItems = computed<NavigationMenuItem[]>(() => {
  return [
    {
      label: t("Menu.Tool"),
      type: "label"
    },
    {
      label: t("Menu.Player"),
      icon: "lucide:clapperboard",
      to: localePath("videoplayer"),
      disabled: isLoading.value
    },
    {
      label: t("Menu.Transcode"),
      icon: "lucide:repeat-2",
      to: localePath({ path: "/transcode" }),
      disabled: isLoading.value
    }
  ];
});

const focusAssetSearchInput = async () => {
  await nextTick();
  assetSearchInputRef.value?.focus();
};

const toggleAssetSearch = async () => {
  searchPreferredOpen.value = !showAssetSearch.value;
  commandSearchOpen.value = false;
  if (showAssetSearch.value) await focusAssetSearchInput();
};

const closeAssetSearch = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  searchPreferredOpen.value = false;
  commandSearchOpen.value = false;
  assetSearchButton.value?.$el.focus({ preventScroll: true });
};

const handleWorkspaceQuickSearch = async () => {
  searchPreferredOpen.value = true;
  await focusAssetSearchInput();
};

useEventBus().on("workspaceQuickSearch", handleWorkspaceQuickSearch);
</script>

<template>
  <div
    class="flex h-full w-full shrink-0 overflow-hidden flex-col"
    :class="
      visuallyCollapsed || modernIsland
        ? 'border-r-0 shadow-none'
        : 'border-r border-[color:var(--sidebar-divider-light)] dark:border-[color:var(--sidebar-divider-dark)]'
    "
    :style="{
      backgroundColor: modernIsland ? 'transparent' : 'var(--app-sidebar-bg)'
    }"
  >
    <div
      v-show="!visuallyCollapsed && activeWorkspaceMode === 'assets' && loggedIn"
      class="flex w-full shrink-0 flex-col border-b border-[color:var(--sidebar-divider-light)] px-2.5 dark:border-[color:var(--sidebar-divider-dark)]"
    >
      <div class="flex h-[var(--workspace-toolbar-height)] items-center gap-px">
        <div class="min-w-0 flex-1">
          <HeaderOrganizationSelector :selectable="shouldShowOrganizationSelector" />
        </div>

        <div class="flex shrink-0 items-center gap-[2px]">
          <UButton
            v-if="showSidebarSearchButton"
            ref="assetSearchButton"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-search"
            aria-keyshortcuts="T"
            :aria-expanded="showAssetSearch"
            :aria-label="t('Operation.Search')"
            class="sidebar-icon-button size-6 shrink-0 justify-center p-0"
            :class="showAssetSearch ? 'sidebar-icon-button-active' : ''"
            :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
            @click="toggleAssetSearch"
          />

          <UDropdownMenu
            v-if="showOrganizationMenu"
            :items="organizationMenuItems"
            :content="{ align: 'start', side: 'right', sideOffset: 6 }"
            :ui="{ content: 'min-w-36 p-1' }"
          >
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-ellipsis"
              :aria-label="t('Common.More')"
              class="sidebar-icon-button size-6 shrink-0 justify-center p-0"
              :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
            />
            <template #item-trailing="{ item }">
              <UTooltip
                v-if="item.hint"
                :text="item.hint"
                disable-hoverable-content
                :delay-duration="200"
                :content="{ side: 'right', sideOffset: 6 }"
                :ui="{ content: 'h-auto max-w-sm', text: 'whitespace-normal' }"
              >
                <span class="absolute inset-0" />
              </UTooltip>
            </template>
          </UDropdownMenu>
        </div>
      </div>
      <div v-if="showAssetSearch" class="pt-1 pb-2" data-asset-search @keydown.esc="closeAssetSearch">
        <SideBarSearchInput
          ref="assetSearchInputRef"
          v-model="sidebarSearch"
          :debounce="250"
          :label="searchLabel"
          :placeholder="searchPlaceholder"
          shortcut="T"
        />
      </div>
    </div>

    <div
      v-if="showTools && activeWorkspaceMode === 'tools'"
      class="px-2.5 py-0 flex-1 overflow-auto menu"
      :style="{
        display: visuallyCollapsed ? 'inline-flex' : '',
        justifyContent: visuallyCollapsed ? 'center' : ''
      }"
    >
      <UNavigationMenu
        orientation="vertical"
        :items="sideBarItems"
        :collapsed="visuallyCollapsed"
        color="neutral"
        :ui="{
          link: 'sidebar-row px-2.5 my-1 menu-item flex items-center light:text-gray-800 dark:text-gray-200',
          linkLeadingIcon: 'sidebar-icon',
          label:
            'light:text-gray-500 dark:text-gray-400 pb-0 text-(length:--app-ui-font-xs) font-medium uppercase tracking-[0.12em]'
        }"
      />
    </div>

    <div v-else-if="loggedIn" class="flex min-h-0 flex-1 flex-col">
      <div v-if="showAssetSection" v-show="!sidebarSearch.trim()" class="contents">
        <SideBarAssetTree
          ref="mainAssetTree"
          search=""
          :open="assetTreeOpen"
          @select="handleAssetConnect"
          @contextmenu="handleAssetContextMenu"
          @toggle="setSidebarAssetsOpen(!assetTreeOpen)"
          @open-multiple="handleOpenMultipleAssets"
          @favorite-multiple="handleFavoriteMultipleAssets"
        />
      </div>
      <SideBarAssetTree
        v-if="showAssetSection && sidebarSearch.trim()"
        :search="sidebarSearch"
        :search-target="searchTarget"
        :open="searchAssetsOpen"
        @select="handleAssetConnect"
        @contextmenu="handleAssetContextMenu"
        @toggle="searchAssetsOpen = !searchAssetsOpen"
      />
      <SideBarBottomPanels
        v-if="hasVisibleShelfPanel"
        v-model:search-panel="searchPanel"
        :search="sidebarSearch"
        :search-target="searchTarget"
        :main-panel-open="showAssetSection && (sidebarSearch.trim() ? searchAssetsOpen : assetTreeOpen)"
        :visible-panels="visibleShelfPanels"
        @select="handleAssetConnect"
        @contextmenu="handleAssetContextMenu"
      />
    </div>

    <div v-else class="min-h-0 flex-1" />

    <Modal
      :open="renameModalOpen"
      :title="t('ContextMenu.Rename')"
      :description="renameAsset?.name || ''"
      :disabled="renameDisabled"
      @confirm="submitAssetRename"
      @update:open="updateRenameModal"
    >
      <UFormField
        :error="
          renameNameTooLong
            ? t('AssetCard.NameTooLong', { max: ITEM_NAME_MAX_LENGTH })
            : renameNameDuplicate
              ? t('AssetCard.DuplicateName')
              : undefined
        "
      >
        <UInput
          v-model="renameValue"
          autofocus
          class="w-full"
          :maxlength="ITEM_NAME_MAX_LENGTH"
          :placeholder="t('AssetCard.AssetName')"
        />
      </UFormField>
    </Modal>

    <UModal
      :open="Boolean(assetDetails)"
      :title="t('AssetCard.Details')"
      :ui="{
        content: 'max-h-[85dvh] sm:max-w-lg',
        header: 'relative min-h-12 shrink-0',
        close: 'top-1/2 -translate-y-1/2',
        body: 'min-h-0 overflow-y-auto'
      }"
      @update:open="updateAssetDetailsModal"
    >
      <template #body>
        <dl v-if="assetDetails" class="space-y-2.5 text-sm">
          <div class="grid grid-cols-[minmax(6rem,35%)_minmax(0,1fr)] gap-3">
            <dt class="text-muted">{{ t("AssetCard.AssetName") }}</dt>
            <dd class="wrap-anywhere">{{ assetDetails.detail?.name || assetDetails.asset.name || "–" }}</dd>
          </div>
          <div class="grid grid-cols-[minmax(6rem,35%)_minmax(0,1fr)] gap-3">
            <dt class="text-muted">{{ t("AssetCard.Address") }}</dt>
            <dd class="wrap-anywhere">{{ assetDetails.detail?.address || assetDetails.asset.address || "–" }}</dd>
          </div>
          <div class="grid grid-cols-[minmax(6rem,35%)_minmax(0,1fr)] gap-3">
            <dt class="text-muted">{{ t("AssetCard.Comment") }}</dt>
            <dd class="whitespace-pre-wrap wrap-anywhere" aria-live="polite">
              <span v-if="assetDetails.detail === undefined" class="text-muted">{{ t("Loading.Loading") }}</span>
              <span v-else-if="assetDetails.detail === null" class="text-error">
                {{ t("AssetCard.LoadDetailsFailed") }}
              </span>
              <template v-else>{{ assetDetails.detail.comment?.trim() || "–" }}</template>
            </dd>
          </div>
          <div
            v-for="row in assetDetailsRows"
            :key="row.label"
            class="grid grid-cols-[minmax(6rem,35%)_minmax(0,1fr)] gap-3"
          >
            <dt class="text-muted">{{ row.label }}</dt>
            <dd class="whitespace-pre-wrap wrap-anywhere">{{ row.value }}</dd>
          </div>
        </dl>
      </template>
    </UModal>

    <UDropdownMenu
      :open="contextMenuVisible"
      :items="assetContextMenuItems"
      size="sm"
      :content="{ align: 'start', side: 'bottom' }"
      @update:open="contextMenuVisible = $event"
    >
      <div
        class="fixed pointer-events-none"
        :style="{
          left: `${contextMenuPosition.x}px`,
          top: `${contextMenuPosition.y}px`,
          width: '1px',
          height: '1px'
        }"
      />
      <template #item-label="{ item }">
        <SideBarFavoriteFolderMenuTree
          v-if="item.favoriteFolderTree"
          :folders="item.favoriteFolders"
          :root-asset-count="item.favoriteRootAssetCount"
          :current-folder-id="item.currentFavoriteFolderId"
          @select="addContextMenuAssetToFavoriteFolder"
        />
        <template v-else>{{ item.label }}</template>
      </template>
    </UDropdownMenu>
  </div>
</template>

<style>
/* sidebar styles live in assets/css/sidebar.css */
.favorite-folder-submenu [data-slot="viewport"] {
  overflow-x: auto;
}

.favorite-folder-submenu [data-slot="viewport"]::-webkit-scrollbar {
  height: 0;
}
</style>
