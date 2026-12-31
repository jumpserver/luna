<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { AssetTreeSearchResult } from "~/composables/useAssetTree";
import type { FavoriteFolder } from "~/composables/useFavoriteFolders";
import type { Snippet } from "~/composables/useSnippets";
import type { AssetItem, AssetTreeSearchTarget } from "~/types";
import { useResizeObserver } from "@vueuse/core";
import { useTemplateRef } from "vue";
import { resolveTerminalCommandProfile } from "#koko/composables/terminal/terminalCommandSuggestions";
import { reconcileFavoriteAssets } from "~/composables/useApiRequest";
import {
  FAVORITE_FOLDER_DUPLICATE_NAME,
  isFavoriteFolderDuplicateNameError,
  isFavoriteFolderNameTooLong
} from "~/composables/useFavoriteFolders";
import { writeClipboardText } from "~/utils/clipboard";
import { snippetMatchesTerminalProfile } from "~/utils/snippetVariables";

const props = defineProps<{
  search?: string;
  searchTarget?: AssetTreeSearchTarget;
  searchPanel?: PanelKind | null;
  mainPanelOpen: boolean;
  visiblePanels: {
    favorites: boolean;
    snippets: boolean;
    credentials: boolean;
  };
  hideChrome?: boolean;
}>();

const emit = defineEmits<{
  "update:searchPanel": [panel: PanelKind | null];
  select: [asset: AssetItem];
  contextmenu: [asset: AssetItem, event: MouseEvent];
}>();

type PanelKind = "favorites" | "snippets" | "credentials";
type SnippetGroupKey = "shell" | "win_shell" | "python" | "raw" | "database" | "other";

const DATABASE_SNIPPET_MODULES = new Set(["mysql", "mariadb", "postgresql", "sqlserver", "oracle", "dameng"]);

const { t } = useI18n();
const toast = useToast();
const { addErrorToast } = useErrorToast();
const { sidebarBottomIcons, sidebarOpenPanel, setSidebarOpenPanel } = useSettingManager();
const {
  folders: favoriteFolders,
  root: favoriteRoot,
  loadFolder,
  readyContext: favoriteContext,
  load: loadFavorites,
  createFolder,
  renameFolder,
  removeFolder,
  renameFavoriteAsset
} = useFavoriteFolders();
const { snippets, loading: snippetLoading, load: loadSnippets, remove: removeSnippet } = useSnippets();
const { openScriptEditor, activeTab: activeWorkspaceTab, activePaneId } = useWorkspaceTabs();
const writeSnippet = useTerminalSnippetWriter();
const activeTerminalPane = computed(() => {
  const tab = activeWorkspaceTab.value;
  const pane = tab?.panes.find((item) => item.id === activePaneId.value) || tab;
  const protocol = pane?.protocol?.toLowerCase() || "";
  return pane?.status === "connected" && ["ssh", "telnet"].includes(protocol) ? pane : null;
});
const creating = ref(false);
const folderMenuVisible = ref(false);
const folderMenuPosition = ref({ x: 0, y: 0 });
const folderMenuTarget = ref<FavoriteFolder | null>(null);
const editingFolderId = ref<string | null>(null);
const editingSource = ref("");
const editingValue = ref("");
const renaming = ref(false);
const deleteModalOpen = ref(false);
const deleteTarget = ref<FavoriteFolder | null>(null);
const deleting = ref(false);
const snippetDeleteModalOpen = ref(false);
const snippetDeleteTarget = ref<Snippet | null>(null);
const deletingSnippet = ref(false);
const snippetSearch = ref("");
const snippetGroupOpen = useState<Record<SnippetGroupKey, boolean>>("sidebar-snippet-groups-open", () => ({
  shell: true,
  win_shell: true,
  python: true,
  raw: true,
  database: true,
  other: true
}));
const favoriteRefresh = ref<Promise<void>>();
const snippetRefresh = ref<Promise<void>>();
const favoriteLoading = computed(() => !!favoriteRefresh.value);
const showFavoriteLoader = computed(
  () => favoriteLoading.value || (!favoriteRoot.value.loaded && favoriteRoot.value.loading)
);

const snippetCreateItems = computed<DropdownMenuItem[]>(() =>
  [
    ["Shell", "shell", "i-lucide-terminal"],
    ["PowerShell", "win_shell", "i-lucide-monitor"],
    ["Python", "python", "i-lucide-file-code-2"],
    ["Raw", "raw", "i-lucide-file-text"],
    ["MySQL", "mysql", "i-lucide-database"],
    ["MariaDB", "mariadb", "i-lucide-database"],
    ["PostgreSQL", "postgresql", "i-lucide-database"],
    ["SQLServer", "sqlserver", "i-lucide-database"],
    ["Oracle", "oracle", "i-lucide-database"],
    ["Dameng", "dameng", "i-lucide-database"]
  ].map(([label, module, icon]) => ({
    label,
    icon,
    onSelect: () => openScriptEditor({ name: t("Snippets.Untitled"), module: module! })
  }))
);

const searching = computed(() => Boolean(props.search?.trim()));
const favoriteSearchRevision = ref(0);
const favoriteSearchTreeRef = useTemplateRef<{ searchResult: AssetTreeSearchResult }>("favoriteSearchTreeRef");
const isOpen = (kind: PanelKind) => (searching.value ? props.searchPanel : sidebarOpenPanel.value) === kind;
const favoritesOpen = computed(() => props.visiblePanels.favorites && (props.hideChrome || isOpen("favorites")));
const favoriteTreeVisible = computed(() => favoritesOpen.value && !searching.value);

const folderHasClosedBranch = (folder: FavoriteFolder): boolean => {
  if (!folder.open) return true;
  return folder.children.some((child) => folderHasClosedBranch(child));
};

const loadFavoriteBranch = async (folder: FavoriteFolder, offset = 0) => {
  try {
    await loadFolder(folder, offset);
  } catch (error) {
    if (!offset) folder.open = false;
    addErrorToast({ title: t("Common.OperationFailed"), error });
  }
};

const expandFolderRecursive = async (folder: FavoriteFolder) => {
  folder.open = true;
  if (!folder.loaded) await loadFavoriteBranch(folder);
  for (const child of folder.children) {
    if (!folder.open || !favoriteTreeVisible.value) break;
    await expandFolderRecursive(child);
  }
};

const collapseFolderRecursive = (folder: FavoriteFolder) => {
  folder.open = false;
  for (const child of folder.children) {
    collapseFolderRecursive(child);
  }
};

const toggleFolder = (folder: FavoriteFolder) => {
  folder.open = !folder.open;
  if (folder.open && !folder.loaded) void loadFavoriteBranch(folder);
};

const startRenameFolder = (folder: FavoriteFolder) => {
  folderMenuVisible.value = false;
  editingFolderId.value = folder.id;
  editingSource.value = folder.name;
  editingValue.value = folder.name;
};

const findFavoriteFolder = (folders: FavoriteFolder[], folderId: string): FavoriteFolder | undefined => {
  for (const folder of folders) {
    if (folder.id === folderId) return folder;
    const child = findFavoriteFolder(folder.children, folderId);
    if (child) return child;
  }
};

const createAndRenameFolder = async (parentId: string | null = null) => {
  folderMenuVisible.value = false;
  if (creating.value) return;
  creating.value = true;
  try {
    const folder = await createFolder(t("Favorite.DefaultFolderName"), parentId);
    if (!folder) return;
    if (parentId) {
      const parent = findFavoriteFolder(favoriteFolders.value, parentId);
      if (parent) parent.open = true;
    } else {
      favoriteRoot.value.open = true;
    }
    startRenameFolder(folder);
  } catch (error) {
    addErrorToast({
      title: t("Favorite.CreateFailed"),
      error,
      icon: "i-lucide-circle-alert"
    });
  } finally {
    creating.value = false;
  }
};

const openFolderMenu = (event: MouseEvent, folder: FavoriteFolder | null = null) => {
  event.preventDefault();
  event.stopPropagation();
  folderMenuTarget.value = folder;
  folderMenuPosition.value = { x: event.clientX, y: event.clientY };
  folderMenuVisible.value = true;
};

const cancelRenameFolder = () => {
  editingFolderId.value = null;
  editingSource.value = "";
  editingValue.value = "";
};

const finishRenameFolder = async (folder: FavoriteFolder) => {
  if (editingFolderId.value !== folder.id || renaming.value) return;
  const name = editingValue.value.trim();
  if (!name || name === editingSource.value) {
    cancelRenameFolder();
    return;
  }
  if (isFavoriteFolderNameTooLong(name)) return;

  renaming.value = true;
  try {
    await renameFolder(folder.id, name);
    cancelRenameFolder();
  } catch (error) {
    if (isFavoriteFolderDuplicateNameError(error)) {
      toast.add({
        id: FAVORITE_FOLDER_DUPLICATE_NAME,
        title: t("Favorite.DuplicateName"),
        color: "error",
        icon: "i-lucide-circle-alert"
      });
    } else {
      addErrorToast({
        title: t("Favorite.RenameFailed"),
        error,
        icon: "i-lucide-circle-alert"
      });
    }
  } finally {
    renaming.value = false;
  }
};

const openDeleteFolder = (folder: FavoriteFolder) => {
  folderMenuVisible.value = false;
  deleteTarget.value = folder;
  deleteModalOpen.value = true;
};

const submitDeleteFolder = async () => {
  const folder = deleteTarget.value;
  if (!folder || deleting.value) return;

  deleting.value = true;
  try {
    await removeFolder(folder.id);
    deleteModalOpen.value = false;
    deleteTarget.value = null;
  } catch (error) {
    addErrorToast({
      title: t("Favorite.DeleteFailed"),
      error,
      icon: "i-lucide-circle-alert"
    });
  } finally {
    deleting.value = false;
  }
};

const updateDeleteModal = (open: boolean) => {
  deleteModalOpen.value = open;
  if (!open) deleteTarget.value = null;
};

const shelfButtons = computed(() => {
  if (!sidebarBottomIcons.value || props.hideChrome) return [];
  return [
    { kind: "favorites" as const, label: t("Menu.Favorite"), icon: "i-lucide-star" },
    { kind: "snippets" as const, label: t("Menu.Snippets"), icon: "i-lucide-scroll-text" },
    { kind: "credentials" as const, label: t("Account.PersonalCredential"), icon: "i-lucide-key-round" }
  ].filter(({ kind }) => props.visiblePanels[kind]);
});
const shelfActions = useTemplateRef<HTMLElement>("shelfActions");
const shelfContents = useTemplateRef<HTMLElement[]>("shelfContents");
const showShelfLabels = ref(false);

// Measure the full contents even in icon mode so resizing never oscillates between layouts.
useResizeObserver(
  () => [shelfActions.value, ...(shelfContents.value || [])],
  () => {
    const row = shelfActions.value;
    const items = shelfContents.value;
    if (!row || !items?.length) return;
    const gap = parseFloat(getComputedStyle(row).columnGap);
    const width = items.reduce((total, item) => total + item.getBoundingClientRect().width, 0);
    showShelfLabels.value = width + gap * (items.length - 1) <= row.clientWidth;
  }
);

const panelConfig = { exclusiveGroup: "asset-shelves", preferredHeight: 280, minHeight: 128 };
const panelMaxHeight = computed(() => (props.mainPanelOpen ? "50%" : "100%"));

const togglePanel = (kind: PanelKind) => {
  if (searching.value) {
    emit("update:searchPanel", isOpen(kind) ? null : kind);
    return;
  }
  setSidebarOpenPanel(isOpen(kind) ? null : kind);
};

const loadPanel = async (kind: "favorites" | "snippets", refresh = false) => {
  try {
    if (kind === "favorites") await loadFavorites(refresh);
    else await loadSnippets();
  } catch (error) {
    addErrorToast({ title: t("Common.OperationFailed"), error });
  }
};

// Only the favorites refresh button can change saved memberships.
const reconcileFavorites = async () => {
  const context = favoriteContext.value;
  if (!context) return;
  try {
    const { removed } = await reconcileFavoriteAssets();
    if (context !== favoriteContext.value) return;
    if (removed) useEventBus().emit("favoritesReconciled", undefined);
    if (searching.value) favoriteSearchRevision.value++;
    // Keep hidden branches lazy, but supersede a read started before the write.
    if (favoriteTreeVisible.value || favoriteRoot.value.loading) await loadFavorites(true);
    else favoriteRoot.value.loaded = false;
  } catch (error) {
    if (context === favoriteContext.value) addErrorToast({ title: t("Common.OperationFailed"), error });
  }
};

const refreshPanel = async (kind: "favorites" | "snippets") => {
  const pending = kind === "favorites" ? favoriteRefresh : snippetRefresh;
  if (pending.value) return pending.value;
  const request = kind === "favorites" ? reconcileFavorites() : loadPanel(kind, true);
  pending.value = request;
  try {
    await request;
  } finally {
    if (pending.value === request) pending.value = undefined;
  }
};

const normalizedSnippetSearch = computed(() => snippetSearch.value.trim().toLocaleLowerCase());

const snippetGroupDefinitions = computed(
  () =>
    [
      { key: "shell", label: t("Snippets.GroupShell"), icon: "i-lucide-terminal" },
      { key: "win_shell", label: t("Snippets.GroupPowerShell"), icon: "i-lucide-monitor" },
      { key: "python", label: t("Snippets.GroupPython"), icon: "i-lucide-file-code-2" },
      { key: "raw", label: t("Snippets.GroupRaw"), icon: "i-lucide-file-text" },
      { key: "database", label: t("Snippets.GroupDatabase"), icon: "i-lucide-database" },
      { key: "other", label: t("Snippets.GroupOther"), icon: "i-lucide-braces" }
    ] satisfies { key: SnippetGroupKey; label: string; icon: string }[]
);

function getSnippetGroupKey(snippet: Snippet): SnippetGroupKey {
  const module = snippet.module.value;
  if (DATABASE_SNIPPET_MODULES.has(module)) return "database";
  if (["shell", "win_shell", "python", "raw"].includes(module)) return module as SnippetGroupKey;
  return "other";
}

const snippetGroups = computed(() => {
  const query = normalizedSnippetSearch.value;
  return snippetGroupDefinitions.value.flatMap((definition) => {
    const items = snippets.value.filter((snippet) => {
      if (getSnippetGroupKey(snippet) !== definition.key) return false;
      if (!query || definition.label.toLocaleLowerCase().includes(query)) return true;

      return [
        snippet.name,
        snippet.args,
        snippet.comment,
        snippet.module.label,
        snippet.module.value,
        snippet.createdBy
      ].some((value) =>
        String(value || "")
          .toLocaleLowerCase()
          .includes(query)
      );
    });

    return items.length > 0 ? [{ ...definition, items }] : [];
  });
});

const isSnippetGroupOpen = (key: SnippetGroupKey) =>
  Boolean(normalizedSnippetSearch.value) || snippetGroupOpen.value[key];

const toggleSnippetGroup = (key: SnippetGroupKey) => {
  if (normalizedSnippetSearch.value) return;
  snippetGroupOpen.value = { ...snippetGroupOpen.value, [key]: !snippetGroupOpen.value[key] };
};

function getSnippetIcon(snippet: Snippet) {
  switch (snippet.module.value) {
    case "shell":
      return "i-lucide-terminal";
    case "win_shell":
      return "i-lucide-monitor";
    case "python":
      return "i-lucide-file-code-2";
    case "mysql":
    case "mariadb":
    case "postgresql":
    case "sqlserver":
    case "oracle":
    case "dameng":
      return "i-lucide-database";
    case "raw":
      return "i-lucide-file-text";
    default:
      if (snippet.variable.length > 0) {
        return "i-lucide-braces";
      }

      return "i-lucide-file-code-2";
  }
}

function getSnippetTitle(snippet: Snippet) {
  return [snippet.name, snippet.module.label || snippet.module.value, snippet.comment, snippet.args]
    .filter(Boolean)
    .join("\n");
}

function editSnippet(snippet: Snippet) {
  openScriptEditor({
    id: snippet.id,
    name: snippet.name,
    args: snippet.args,
    module: snippet.module.value,
    comment: snippet.comment,
    variable: snippet.variable
  });
}

async function copySnippet(snippet: Snippet) {
  try {
    await writeClipboardText(snippet.args);
    toast.add({
      title: t("Common.CopySuccess"),
      color: "success",
      duration: 1200
    });
  } catch (error) {
    addErrorToast({
      title: t("Common.CopyFailed"),
      error,
      icon: "i-lucide-circle-alert"
    });
  }
}

function canWriteSnippetToTerminal(snippet: Snippet) {
  const pane = activeTerminalPane.value;
  return Boolean(
    pane &&
    snippetMatchesTerminalProfile(
      snippet.module.value,
      resolveTerminalCommandProfile({
        protocol: pane.protocol,
        assetPlatform: pane.assetPlatform,
        assetType: pane.assetType,
        assetCategory: pane.assetCategory
      })
    )
  );
}

function writeSnippetToTerminal(snippet: Snippet, run: boolean) {
  const paneId = activeTerminalPane.value?.id;
  if (paneId) void writeSnippet(snippet, paneId, run);
}

function snippetActionItems(snippet: Snippet): DropdownMenuItem[] {
  const terminalReady = canWriteSnippetToTerminal(snippet);
  return [
    {
      label: t("Snippets.Edit"),
      icon: "i-lucide-pencil",
      onSelect: () => editSnippet(snippet)
    },
    {
      label: t("Snippets.InsertToTerminal"),
      icon: "i-lucide-text-cursor-input",
      disabled: !terminalReady,
      onSelect: () => writeSnippetToTerminal(snippet, false)
    },
    {
      label: t("Snippets.RunInTerminal"),
      icon: "i-lucide-play",
      disabled: !terminalReady,
      onSelect: () => writeSnippetToTerminal(snippet, true)
    },
    { type: "separator" as const },
    {
      label: t("Common.Delete"),
      icon: "i-lucide-trash-2",
      color: "error",
      onSelect: () => openDeleteSnippet(snippet)
    }
  ];
}

function openDeleteSnippet(snippet: Snippet) {
  snippetDeleteTarget.value = snippet;
  snippetDeleteModalOpen.value = true;
}

async function submitDeleteSnippet() {
  const snippet = snippetDeleteTarget.value;
  if (!snippet || deletingSnippet.value) return;

  deletingSnippet.value = true;
  try {
    await removeSnippet(snippet.id);
    snippetDeleteModalOpen.value = false;
    snippetDeleteTarget.value = null;
  } catch (error) {
    addErrorToast({
      title: t("Snippets.DeleteFailed"),
      error,
      icon: "i-lucide-circle-alert"
    });
  } finally {
    deletingSnippet.value = false;
  }
}

function updateSnippetDeleteModal(open: boolean) {
  snippetDeleteModalOpen.value = open;
  if (!open) snippetDeleteTarget.value = null;
}

const onFavoritesChanged = () => {
  if (!favoritesOpen.value) return;
  if (searching.value) favoriteSearchRevision.value++;
  else void loadPanel("favorites", true);
};
useEventBus().on("favoriteChanged", onFavoritesChanged);
useEventBus().on("favoriteFoldersChanged", onFavoritesChanged);
useEventBus().on("assetRenamed", ({ assetId, name }) => {
  renameFavoriteAsset(assetId, name);
});

watch(
  [favoriteTreeVisible, () => favoriteContext?.value],
  ([open, context], [, previousContext]) => {
    if (context !== previousContext) favoriteRefresh.value = undefined;
    if (open) void loadPanel("favorites");
  },
  { immediate: true }
);
watch(
  () => props.visiblePanels.snippets && (props.hideChrome || isOpen("snippets")),
  (open) => {
    if (open) void loadPanel("snippets");
  },
  { immediate: true }
);

defineExpose({
  getSearchResult: () => favoriteSearchTreeRef.value?.searchResult,
  openCreateFolder: () => createAndRenameFolder(),
  refreshFavorites: () => loadPanel("favorites", true),
  favoriteLoading,
  snippetCreateItems,
  refreshSnippets: () => refreshPanel("snippets"),
  snippetLoading
});

const folderMenuItems = computed<DropdownMenuItem[]>(() => {
  const folder = folderMenuTarget.value;
  const canExpand = !!folder && !folder.open;
  const canCollapse = !!folder?.open;
  const canExpandAll = !!folder && folderHasClosedBranch(folder);
  const canCollapseAll = canCollapse;

  return [
    ...(canExpand
      ? [
          {
            label: t("Tree.Expand"),
            icon: "i-lucide-chevron-right",
            onSelect: () => {
              folderMenuVisible.value = false;
              if (folder) toggleFolder(folder);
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
              folderMenuVisible.value = false;
              if (folder) folder.open = false;
            }
          } satisfies DropdownMenuItem
        ]
      : []),
    ...(canExpandAll
      ? [
          {
            label: t("Tree.ExpandAll"),
            icon: "i-lucide-chevrons-down",
            onSelect: () => {
              folderMenuVisible.value = false;
              if (folder) void expandFolderRecursive(folder);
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
              folderMenuVisible.value = false;
              if (folder) collapseFolderRecursive(folder);
            }
          } satisfies DropdownMenuItem
        ]
      : []),
    {
      label: folder ? t("Favorite.CreateSubfolder") : t("Favorite.CreateFolder"),
      icon: "i-lucide-folder-plus",
      onSelect: () => {
        void createAndRenameFolder(folder?.id ?? null);
      }
    },
    ...(folder
      ? [
          {
            label: t("ContextMenu.Rename"),
            icon: "i-lucide-pencil",
            onSelect: () => startRenameFolder(folder)
          },
          {
            label: t("Favorite.DeleteFolder"),
            icon: "i-lucide-trash-2",
            color: "error" as const,
            onSelect: () => openDeleteFolder(folder)
          }
        ]
      : [])
  ];
});
</script>

<template>
  <div class="contents">
    <SideBarCollapsiblePanel
      v-if="visiblePanels.favorites"
      v-show="!sidebarBottomIcons || favoritesOpen"
      :workspace-tour="sidebarBottomIcons ? undefined : 'favorites'"
      :open="favoritesOpen"
      :title="t('Menu.Favorite')"
      v-bind="panelConfig"
      :max-height="panelMaxHeight"
      :fill-available="!mainPanelOpen"
      :hide-chrome="hideChrome"
      content-overflow="hidden"
      @toggle="togglePanel('favorites')"
    >
      <template v-if="!searching" #actions>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-folder-plus"
          class="sidebar-icon-button size-6 justify-center p-0"
          :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
          :aria-label="t('Favorite.CreateFolder')"
          @click.stop="createAndRenameFolder()"
        />
        <SideBarPanelRefreshButton :loading="favoriteLoading" @click.stop="refreshPanel('favorites')" />
      </template>
      <div v-if="search?.trim() && favoritesOpen" class="flex h-full min-h-0 flex-col">
        <SideBarAssetTree
          ref="favoriteSearchTreeRef"
          :key="favoriteSearchRevision"
          :search="search"
          :search-target="searchTarget"
          search-favorites
          open
          hide-header
          @select="emit('select', { ...$event, isFavorite: true })"
          @contextmenu="(asset, event) => emit('contextmenu', { ...asset, isFavorite: true }, event)"
        />
      </div>
      <div
        v-else-if="favoriteTreeVisible"
        class="sidebar-tree-scroll h-full overflow-x-auto overflow-y-auto"
        :aria-busy="showFavoriteLoader"
      >
        <Transition name="tree-appear" mode="out-in">
          <SideBarPanelLoading v-if="showFavoriteLoader" />
          <SideBarFavoriteTreeNode
            v-else
            class="pb-1"
            :folder="favoriteRoot"
            :level="0"
            :editing-folder-id="editingFolderId"
            :editing-value="editingValue"
            @select="emit('select', $event)"
            @contextmenu="(asset, event) => emit('contextmenu', asset, event)"
            @folder-contextmenu="(folder, event) => openFolderMenu(event, folder === favoriteRoot ? null : folder)"
            @toggle-folder="toggleFolder"
            @load-folder="loadFavoriteBranch"
            @update-editing-value="editingValue = $event"
            @finish-folder-rename="finishRenameFolder"
            @cancel-folder-rename="cancelRenameFolder"
          />
        </Transition>
      </div>
    </SideBarCollapsiblePanel>

    <SideBarCollapsiblePanel
      v-if="visiblePanels.snippets"
      v-show="!sidebarBottomIcons || hideChrome || isOpen('snippets')"
      :open="hideChrome || isOpen('snippets')"
      :title="t('Menu.Snippets')"
      v-bind="panelConfig"
      :max-height="panelMaxHeight"
      :fill-available="!mainPanelOpen"
      :hide-chrome="hideChrome"
      @toggle="togglePanel('snippets')"
    >
      <template #actions>
        <UDropdownMenu :items="snippetCreateItems" :content="{ align: 'end', side: 'right' }">
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-plus"
            class="sidebar-icon-button size-6 justify-center p-0"
            :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
            :aria-label="t('Snippets.Create')"
            @click.stop
          />
        </UDropdownMenu>
        <SideBarPanelRefreshButton :loading="snippetLoading" @click.stop="refreshPanel('snippets')" />
      </template>
      <div class="flex min-h-full flex-col">
        <div class="px-2 py-1.5">
          <SideBarSearchInput v-model="snippetSearch" :placeholder="t('Operation.Search')" />
        </div>

        <SideBarPanelLoading
          v-if="snippetRefresh || (snippetLoading && snippets.length === 0)"
          class="flex-1"
          :spinner="!snippetRefresh"
        />
        <UEmpty
          v-else-if="snippetGroups.length === 0"
          icon="i-lucide-braces"
          size="sm"
          variant="naked"
          :title="normalizedSnippetSearch ? t('Common.NoData') : t('Snippets.Empty')"
        />
        <div v-for="group in snippetGroups" v-else :key="group.key">
          <button
            type="button"
            class="sidebar-row flex min-h-7 w-full items-center gap-1 pr-2 text-left text-xs"
            :class="normalizedSnippetSearch ? 'cursor-default' : ''"
            :aria-expanded="isSnippetGroupOpen(group.key)"
            :style="{ paddingLeft: '10px' }"
            @click="toggleSnippetGroup(group.key)"
          >
            <UIcon
              name="i-lucide-chevron-right"
              class="sidebar-icon-sm transition-transform"
              :class="isSnippetGroupOpen(group.key) ? 'rotate-90' : ''"
            />
            <UIcon :name="group.icon" class="sidebar-icon" />
            <span class="min-w-0 flex-1 truncate font-medium">{{ group.label }}</span>
            <span class="shrink-0 font-ui-mono text-3xs text-[var(--app-muted)]">
              {{ group.items.length }}
            </span>
          </button>

          <div
            v-for="snippet in group.items"
            v-show="isSnippetGroupOpen(group.key)"
            :key="snippet.id"
            class="sidebar-row group flex w-full items-center gap-1.5 py-1.5 pr-2.5"
            :style="{ paddingLeft: '26px' }"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 cursor-default items-center gap-1.5 text-left"
              :title="getSnippetTitle(snippet)"
              @dblclick="editSnippet(snippet)"
            >
              <UIcon :name="getSnippetIcon(snippet)" class="sidebar-icon shrink-0" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-2xs font-medium">{{ snippet.name }}</span>
                <span class="block truncate font-ui-mono text-3xs text-muted">
                  {{ snippet.args }}
                </span>
              </span>
            </button>
            <div
              class="flex shrink-0 items-center gap-0.5 opacity-40 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <UTooltip :text="t('Common.CopyOnly')" :delay-duration="120">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-copy"
                  class="size-6 justify-center p-0"
                  :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
                  :aria-label="t('Common.CopyOnly')"
                  @click.stop="copySnippet(snippet)"
                />
              </UTooltip>
              <UDropdownMenu
                :items="snippetActionItems(snippet)"
                size="xs"
                :content="{ align: 'end', side: 'bottom' }"
                :ui="{
                  content: 'min-w-24',
                  group: 'p-0.5',
                  item: 'px-2 py-1',
                  itemLabel: 'text-xs'
                }"
              >
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-ellipsis"
                  class="size-6 justify-center p-0"
                  :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
                  :aria-label="t('Common.Actions')"
                  @click.stop
                />
              </UDropdownMenu>
            </div>
          </div>
        </div>
      </div>
    </SideBarCollapsiblePanel>

    <SideBarCollapsiblePanel
      v-if="visiblePanels.credentials"
      v-show="!sidebarBottomIcons || hideChrome || isOpen('credentials')"
      :hide-chrome="hideChrome"
      :open="hideChrome || isOpen('credentials')"
      :title="t('Account.PersonalCredential')"
      v-bind="panelConfig"
      :max-height="panelMaxHeight"
      :fill-available="!mainPanelOpen"
      content-overflow="hidden"
      @toggle="togglePanel('credentials')"
    >
      <slot v-if="hideChrome || isOpen('credentials')" name="credentials" />
    </SideBarCollapsiblePanel>

    <div
      v-if="shelfButtons.length"
      class="sidebar-shelf mt-auto flex h-9 shrink-0 items-center gap-1 border-t border-default px-2"
    >
      <div ref="shelfActions" class="flex min-w-0 flex-1 items-center gap-2">
        <UTooltip v-for="button in shelfButtons" :key="button.kind" :text="button.label" :disabled="showShelfLabels">
          <UButton
            :aria-label="button.label"
            :aria-expanded="isOpen(button.kind)"
            :data-workspace-tour="button.kind === 'favorites' ? 'favorites' : undefined"
            :color="isOpen(button.kind) ? 'primary' : 'neutral'"
            :variant="isOpen(button.kind) ? 'soft' : 'ghost'"
            class="h-7 shrink-0 justify-start overflow-hidden p-0 text-xs"
            :class="[!showShelfLabels && 'w-7', !isOpen(button.kind) && 'text-muted hover:text-highlighted']"
            @click="togglePanel(button.kind)"
          >
            <span ref="shelfContents" class="flex w-max shrink-0 items-center gap-1 whitespace-nowrap px-1.5">
              <UIcon :name="button.icon" class="size-4 shrink-0" />
              <span :class="{ invisible: !showShelfLabels }">{{ button.label }}</span>
            </span>
          </UButton>
        </UTooltip>
      </div>
      <slot name="settings" />
    </div>
  </div>

  <ModalAlertDialog
    :open="snippetDeleteModalOpen"
    :title="t('Common.Delete')"
    :description="t('Snippets.DeleteConfirm', { name: snippetDeleteTarget?.name || '' })"
    :confirm-label="t('Common.Delete')"
    confirm-color="error"
    :loading="deletingSnippet"
    @confirm="submitDeleteSnippet"
    @update:open="updateSnippetDeleteModal"
  />

  <ModalAlertDialog
    :open="deleteModalOpen"
    :title="t('Favorite.DeleteFolder')"
    :description="t('Favorite.DeleteFolderConfirm', { name: deleteTarget?.name || '' })"
    confirm-color="error"
    :loading="deleting"
    @confirm="submitDeleteFolder"
    @update:open="updateDeleteModal"
  />

  <UDropdownMenu
    :open="folderMenuVisible"
    :items="folderMenuItems"
    size="sm"
    :content="{ align: 'start', side: 'bottom' }"
    @update:open="folderMenuVisible = $event"
  >
    <div
      class="fixed pointer-events-none"
      :style="{
        left: `${folderMenuPosition.x}px`,
        top: `${folderMenuPosition.y}px`,
        width: '1px',
        height: '1px'
      }"
    />
  </UDropdownMenu>
</template>
