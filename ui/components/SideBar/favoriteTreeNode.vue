<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import type { FavoriteFolder } from "~/composables/useFavoriteFolders";
import type { AssetItem } from "~/types";
import { useIntersectionObserver } from "@vueuse/core";
import { useAssetIcon } from "~/composables/useAssetIcon";
import { FAVORITE_FOLDER_NAME_MAX_LENGTH } from "~/composables/useFavoriteFolders";
import { sidebarAssetLabel } from "~/composables/useSettingManager";

defineOptions({ name: "FavoriteTreeNode" });
const props = defineProps<{
  folder: FavoriteFolder;
  level?: number;
  editingFolderId?: string | null;
  editingValue?: string;
}>();
const emit = defineEmits<{
  select: [asset: AssetItem];
  contextmenu: [asset: AssetItem, event: MouseEvent];
  folderContextmenu: [folder: FavoriteFolder, event: MouseEvent];
  toggleFolder: [folder: FavoriteFolder];
  loadFolder: [folder: FavoriteFolder, offset?: number];
  updateEditingValue: [value: string];
  finishFolderRename: [folder: FavoriteFolder];
  cancelFolderRename: [];
}>();
const resolveAssetIcon = useAssetIcon();
const { t } = useI18n();
const title = computed(() => (props.level ? props.folder.name : t("Favorite.All")));
const showLoading = computed(() => props.folder.open && props.folder.loading);
const pageEnd = useTemplateRef("pageEnd");
useIntersectionObserver(pageEnd, ([entry]) => {
  const folder = props.folder;
  if (entry?.isIntersecting && folder.open && !folder.loading && folder.nextOffset != null) {
    emit("loadFolder", folder, folder.nextOffset);
  }
});

// A refresh restores only those branches that are still expanded.
watch(
  () => props.folder,
  (folder) => {
    if (props.level && folder.open && !folder.loaded && !folder.loading) emit("loadFolder", folder);
  },
  { immediate: true }
);
const renameInputRef = ref<ComponentPublicInstance | null>(null);
const isEditing = computed(() => props.editingFolderId === props.folder.id);
const editValue = computed({
  get: () => props.editingValue || "",
  set: (value: string) => emit("updateEditingValue", value)
});

const toggle = () => {
  emit("toggleFolder", props.folder);
};

const focusRenameInput = async () => {
  await nextTick();
  const root = renameInputRef.value?.$el as HTMLElement | undefined;
  const input = root instanceof HTMLInputElement ? root : root?.querySelector("input");
  input?.focus();
  input?.select();
};

watch(
  isEditing,
  (editing) => {
    if (editing) void focusRenameInput();
  },
  { immediate: true }
);
</script>

<template>
  <div class="app-tree">
    <UTooltip v-if="!isEditing" :text="title" :delay-duration="150">
      <button
        type="button"
        class="app-tree-row sidebar-row flex w-full cursor-pointer items-center gap-1 pr-1 text-left outline-none"
        :style="{ paddingLeft: `${10 + (level || 0) * 14}px` }"
        :aria-expanded="folder.open"
        :aria-busy="showLoading || undefined"
        @click="toggle"
        @contextmenu.prevent="emit('folderContextmenu', folder, $event)"
      >
        <span class="app-tree-icon-slot grid shrink-0 place-items-center">
          <SideBarTreeToggleIcon :open="folder.open" :loading="showLoading" />
        </span>
        <AppTreeFolderIcon :open="folder.open" class="app-tree-icon sidebar-icon tree-folder-icon" />
        <span class="inline-flex min-w-min flex-1 items-center font-medium">
          <span class="sidebar-tree-label truncate">{{ title }}</span>
          <span v-if="folder.assetCount != null" class="ml-1 shrink-0 font-normal text-muted tabular-nums">
            ({{ folder.assetCount }})
          </span>
        </span>
      </button>
    </UTooltip>
    <div
      v-else
      class="app-tree-row sidebar-row flex w-full items-center gap-1 pr-1 text-left outline-none"
      :style="{ paddingLeft: `${10 + (level || 0) * 14}px` }"
      @click.stop
      @pointerdown.stop
    >
      <span class="app-tree-icon-slot grid shrink-0 place-items-center">
        <SideBarTreeToggleIcon :open="folder.open" :loading="showLoading" />
      </span>
      <AppTreeFolderIcon :open="folder.open" class="app-tree-icon sidebar-icon tree-folder-icon" />
      <UInput
        ref="renameInputRef"
        v-model="editValue"
        size="xs"
        class="w-0 min-w-(--app-tree-label-min-width) flex-1"
        :maxlength="FAVORITE_FOLDER_NAME_MAX_LENGTH"
        :ui="{ base: 'min-h-5 py-0 px-1 text-xs leading-tight' }"
        @click.stop
        @pointerdown.stop
        @keydown.enter.prevent="emit('finishFolderRename', folder)"
        @keydown.esc.prevent="emit('cancelFolderRename')"
        @blur="emit('finishFolderRename', folder)"
      />
      <span v-if="folder.assetCount != null" class="shrink-0 font-normal text-muted tabular-nums">
        ({{ folder.assetCount }})
      </span>
    </div>
    <div v-if="folder.open" class="relative">
      <FavoriteTreeNode
        v-for="child in folder.children"
        :key="child.id"
        :folder="child"
        :level="(level || 0) + 1"
        :editing-folder-id="editingFolderId"
        :editing-value="editingValue"
        @select="emit('select', $event)"
        @contextmenu="(asset, event) => emit('contextmenu', asset, event)"
        @folder-contextmenu="(target, event) => emit('folderContextmenu', target, event)"
        @toggle-folder="(target) => emit('toggleFolder', target)"
        @load-folder="(target, offset) => emit('loadFolder', target, offset)"
        @update-editing-value="emit('updateEditingValue', $event)"
        @finish-folder-rename="emit('finishFolderRename', $event)"
        @cancel-folder-rename="emit('cancelFolderRename')"
      />
      <UTooltip
        v-for="asset in folder.assets"
        :key="`${folder.id}-${asset.id}`"
        :text="sidebarAssetLabel(asset.name, asset.address)"
        :delay-duration="150"
      >
        <button
          type="button"
          class="app-tree-row sidebar-row flex w-full cursor-pointer items-center gap-1 pr-1 text-left outline-none"
          :style="{ paddingLeft: `${10 + ((level || 0) + 1) * 14}px` }"
          @click="$event.detail < 2 && emit('select', asset)"
          @contextmenu.prevent="emit('contextmenu', asset, $event)"
        >
          <span class="app-tree-icon-slot grid shrink-0 place-items-center" />
          <AppAssetIcon :src="resolveAssetIcon(asset).src" :fallback="resolveAssetIcon(asset).fallback" />
          <span class="sidebar-tree-label truncate font-medium tracking-[0.01em]">
            {{ sidebarAssetLabel(asset.name, asset.address) }}
          </span>
        </button>
      </UTooltip>
      <span
        v-if="folder.nextOffset != null"
        :key="folder.nextOffset"
        ref="pageEnd"
        aria-hidden="true"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-px"
      />
    </div>
  </div>
</template>
