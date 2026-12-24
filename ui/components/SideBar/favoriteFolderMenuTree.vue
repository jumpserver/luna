<script setup lang="ts">
import type { ContextMenuItem } from "@nuxt/ui";
import type { ComponentPublicInstance } from "vue";
import type { FavoriteFolder } from "~/composables/useFavoriteFolders";
import {
  FAVORITE_FOLDER_DUPLICATE_NAME,
  FAVORITE_FOLDER_NAME_MAX_LENGTH,
  flattenFavoriteFolderTree,
  flattenVisibleFavoriteFolderTree,
  isFavoriteFolderDuplicateNameError,
  isFavoriteFolderNameTooLong
} from "~/composables/useFavoriteFolders";
import TreeNodeLoadingIcon from "~/icons/TreeNodeLoadingIcon.vue";

const props = defineProps<{
  assetId?: string;
  savedFolderId?: string | null;
  pendingFolderId?: string | null;
  toggleAsset?: (folderId: string | null, remove: boolean) => Promise<boolean>;
}>();

const emit = defineEmits<{
  select: [folderId: string | null];
}>();

const { t } = useI18n();
const toast = useToast();
const { addErrorToast } = useErrorToast();
const { root, folders, currentFolderId, loading, load, createFolder, renameFolder, removeFolder } = useFavoriteFolders(
  "menu",
  () => props.assetId
);
const singlePendingId = ref<string | null>();
const pendingId = computed(() => (props.assetId ? singlePendingId.value : props.pendingFolderId));
const savedId = computed(() => (props.assetId ? currentFolderId.value : props.savedFolderId));
const selectedFolderId = computed(() => (props.assetId ? savedId.value : (savedId.value ?? null)));
const selectedClass = computed(() =>
  props.assetId
    ? "bg-[var(--app-selected-soft)] text-[var(--app-fg)]"
    : "bg-[var(--app-hover-soft)] text-[var(--app-fg)] [--theme-folder-icon-filled:1]"
);
const expandedFolderIds = ref<Set<string>>(new Set());
const updatingCounts = ref(new Set<string>());
const parentById = computed(
  () => new Map(flattenFavoriteFolderTree(folders.value).map(({ folder }) => [folder.id, folder.parent]))
);
const includeParents = (id: string, ids: Set<string>) => {
  let parent = parentById.value.get(id);
  while (parent && !ids.has(parent)) {
    ids.add(parent);
    parent = parentById.value.get(parent);
  }
};

const loadFolders = async () => {
  const firstLoad = !root.value.loaded;
  try {
    await load(true);
    if (firstLoad && savedId.value) includeParents(savedId.value, expandedFolderIds.value);
  } catch (error) {
    addErrorToast({ title: t("Common.OperationFailed"), error });
  }
};
watch([() => props.assetId, () => props.savedFolderId], loadFolders, { immediate: true });

// Keep both paths busy until the write and the subsequent count refresh have settled.
watch(
  [pendingId, loading],
  ([target, refreshing]) => {
    const ids = updatingCounts.value;
    if (target === undefined) {
      if (!refreshing) ids.clear();
      return;
    }
    ids.add(root.value.id);
    for (const id of [savedId.value, target]) {
      if (!id) continue;
      ids.add(id);
      includeParents(id, ids);
    }
  },
  { immediate: true, flush: "post" }
);

const toggleFavorite = async (id: string | null) => {
  if (!root.value.loaded || pendingId.value !== undefined) return;
  if (!props.assetId) {
    emit("select", id);
    return;
  }
  const assetId = props.assetId;
  const remove = savedId.value === id;
  singlePendingId.value = id;
  try {
    if (!(await props.toggleAsset?.(id, remove)) || assetId !== props.assetId) return;
    currentFolderId.value = remove ? undefined : id;
    void loadFolders();
  } finally {
    singlePendingId.value = undefined;
  }
};

const folderMenuTarget = ref<FavoriteFolder | null>(null);
const creating = ref(false);
const editingFolderId = ref<string | null>(null);
const editingSource = ref("");
const editingValue = ref("");
const renameInputRef = ref<ComponentPublicInstance | null>(null);
const renaming = ref(false);
const deleteModalOpen = ref(false);
const deleteTarget = ref<FavoriteFolder | null>(null);
const deleting = ref(false);
const visibleFolders = computed(() => {
  const children = root.value.open ? flattenVisibleFavoriteFolderTree(folders.value, expandedFolderIds.value) : [];
  return [{ folder: root.value, depth: 0 }, ...children].map(({ folder, depth }) => ({
    folder,
    depth,
    id: depth ? folder.id : null,
    label: depth ? folder.name : t("Favorite.All"),
    open: depth ? expandedFolderIds.value.has(folder.id) : root.value.open
  }));
});

const activateRow = (folder: FavoriteFolder) => {
  if (!root.value.loaded || editingFolderId.value === folder.id) return;
  if (!folder.children.length) {
    void toggleFavorite(folder === root.value ? null : folder.id);
    return;
  }
  if (folder === root.value) {
    folder.open = !folder.open;
    return;
  }
  const expanded = new Set(expandedFolderIds.value);
  if (expanded.has(folder.id)) expanded.delete(folder.id);
  else expanded.add(folder.id);
  expandedFolderIds.value = expanded;
};

const prepareFolderMenu = (folder: FavoriteFolder | null) => {
  folderMenuTarget.value = folder;
};

const focusRenameInput = async () => {
  await nextTick();
  const root = renameInputRef.value?.$el as HTMLElement | undefined;
  const input = root instanceof HTMLInputElement ? root : root?.querySelector("input");
  input?.focus();
  input?.select();
};

const startRenameFolder = (folder: FavoriteFolder) => {
  editingFolderId.value = folder.id;
  editingSource.value = folder.name;
  editingValue.value = folder.name;
  void focusRenameInput();
};

const createAndRenameFolder = async (parentId: string | null) => {
  if (creating.value) return;
  creating.value = true;
  try {
    const folder = await createFolder(t("Favorite.DefaultFolderName"), parentId);
    if (!folder) return;
    root.value.open = true;
    if (parentId) {
      expandedFolderIds.value = new Set(expandedFolderIds.value).add(parentId);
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
    void focusRenameInput();
  } finally {
    renaming.value = false;
  }
};

const openDeleteFolder = (folder: FavoriteFolder) => {
  deleteTarget.value = folder;
  deleteModalOpen.value = true;
};

const submitDeleteFolder = async () => {
  const folder = deleteTarget.value;
  if (!folder || deleting.value) return;

  deleting.value = true;
  try {
    await removeFolder(folder.id);
    const expanded = new Set(expandedFolderIds.value);
    expanded.delete(folder.id);
    expandedFolderIds.value = expanded;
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

const folderMenuItems = computed<ContextMenuItem[]>(() => {
  const folder = folderMenuTarget.value;
  return [
    {
      label: folder ? t("Favorite.CreateSubfolder") : t("Favorite.CreateFolder"),
      icon: "i-lucide-folder-plus",
      onSelect: () => void createAndRenameFolder(folder?.id ?? null)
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
  <UContextMenu :items="folderMenuItems" :modal="false" size="sm" :ui="{ content: 'min-w-40' }">
    <div
      class="app-tree w-max min-w-full py-1 leading-[1.385] text-default"
      role="tree"
      :aria-busy="loading || pendingId !== undefined"
    >
      <div
        v-for="{ folder, depth, id, label, open } in visibleFolders"
        :key="folder.id"
        class="favorite-menu-row app-tree-row sidebar-row flex w-max min-w-full items-center gap-1 pr-1"
        :class="[selectedFolderId === id && selectedClass, root.loaded && 'cursor-pointer']"
        :style="{ paddingLeft: `${10 + depth * 14}px` }"
        role="treeitem"
        :aria-disabled="!root.loaded"
        :aria-selected="selectedFolderId === id"
        :aria-checked="savedId === id"
        :aria-expanded="folder.children.length ? open : undefined"
        @click.stop="activateRow(folder)"
        @pointerdown.stop
        @contextmenu="prepareFolderMenu(id ? folder : null)"
      >
        <button
          v-if="folder.children.length || (!depth && loading && !root.loaded)"
          type="button"
          class="app-tree-icon-slot grid shrink-0 place-items-center enabled:cursor-pointer"
          :aria-label="label"
          :aria-expanded="open"
          :disabled="!root.loaded"
          @click.stop="activateRow(folder)"
        >
          <SideBarTreeToggleIcon :open="open" :loading="!depth && loading && !root.loaded" />
        </button>
        <span v-else class="app-tree-icon-slot shrink-0" />

        <template v-if="!id || editingFolderId !== id">
          <span v-if="!root.loaded" class="app-tree-icon-slot grid shrink-0 place-items-center">
            <AppTreeFolderIcon
              :open="open"
              class="app-tree-icon sidebar-icon tree-folder-icon [--theme-folder-icon-filled:0]"
            />
          </span>
          <button
            v-else
            type="button"
            class="favorite-star-button app-tree-icon-slot relative grid shrink-0 cursor-pointer place-items-center text-primary"
            :aria-label="`${t(savedId === id ? 'ContextMenu.Unfavorite' : 'ContextMenu.Favorite')} ${label}`"
            :aria-pressed="savedId === id"
            :aria-busy="pendingId === id"
            :disabled="pendingId !== undefined"
            @click.stop="toggleFavorite(id)"
          >
            <AppTreeFolderIcon
              v-if="savedId !== id && pendingId !== id"
              :open="open"
              class="app-tree-icon sidebar-icon tree-folder-icon"
            />
            <UIcon
              name="i-lucide-star"
              class="favorite-star app-tree-icon absolute"
              :class="savedId === id && pendingId !== id ? '[&_path]:fill-current' : ''"
            />
            <UIcon
              v-if="pendingId === id"
              name="i-lucide-star"
              class="favorite-star-fill app-tree-icon absolute [&_path]:fill-current"
            />
          </button>
          <span class="inline-flex min-w-max flex-1 items-center font-medium">
            <span class="whitespace-nowrap">{{ label }}</span>
            <span
              v-if="folder.assetCount != null"
              class="ml-1 inline-flex shrink-0 items-center font-normal text-muted tabular-nums"
              :aria-busy="updatingCounts.has(folder.id)"
            >
              <template v-if="updatingCounts.has(folder.id)">
                (
                <TreeNodeLoadingIcon class="favorite-count-loading sidebar-icon-sm mx-px" />
                )
              </template>
              <template v-else>({{ folder.assetCount }})</template>
            </span>
          </span>
        </template>
        <div v-else class="flex min-w-max flex-1 items-center gap-1" @click.stop @pointerdown.stop>
          <AppTreeFolderIcon :open="open" class="app-tree-icon sidebar-icon tree-folder-icon shrink-0" />
          <UInput
            ref="renameInputRef"
            v-model="editingValue"
            size="xs"
            class="w-36"
            :maxlength="FAVORITE_FOLDER_NAME_MAX_LENGTH"
            :ui="{ base: 'min-h-5 py-0 px-1 text-xs leading-tight' }"
            @click.stop
            @pointerdown.stop
            @keydown.enter.prevent="finishRenameFolder(folder)"
            @keydown.esc.prevent="cancelRenameFolder"
            @blur="finishRenameFolder(folder)"
          />
        </div>
      </div>
    </div>
  </UContextMenu>

  <ModalAlertDialog
    :open="deleteModalOpen"
    :title="t('Favorite.DeleteFolder')"
    :description="t('Favorite.DeleteFolderConfirm', { name: deleteTarget?.name || '' })"
    confirm-color="error"
    :loading="deleting"
    @confirm="submitDeleteFolder"
    @update:open="updateDeleteModal"
  />
</template>

<style scoped>
.favorite-star-button:has(.tree-folder-icon) .favorite-star {
  visibility: hidden;
}

.favorite-menu-row:hover .favorite-star-button .tree-folder-icon,
.favorite-star-button:focus-visible .tree-folder-icon {
  visibility: hidden;
}

.favorite-menu-row:hover .favorite-star-button .favorite-star,
.favorite-star-button:focus-visible .favorite-star {
  visibility: visible;
}

.favorite-menu-row:not([aria-expanded]):hover .favorite-star-button:enabled .favorite-star :deep(path),
.favorite-star-button:enabled:hover .favorite-star :deep(path) {
  fill: currentColor;
}

.favorite-star-fill {
  animation: favorite-fill 1s ease-in-out infinite;
}

@keyframes favorite-fill {
  0% {
    clip-path: inset(100% 0 0);
  }
  85%,
  100% {
    clip-path: inset(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .favorite-star-fill {
    animation: none;
    clip-path: inset(50% 0 0);
  }
}
</style>
