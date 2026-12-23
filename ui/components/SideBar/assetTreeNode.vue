<script setup lang="ts">
import type { AssetTreeBatchMode, AssetTreeCheckState } from "~/composables/useAssetTree";
import type { AssetItem, AssetTreeKind, AssetTreeNode } from "~/types";
import { useAssetIcon } from "~/composables/useAssetIcon";
import {
  assetTreeAssetId,
  BATCH_CONNECTION_LIMIT,
  canCheckAssetTreeNode,
  exceedsBatchConnectionLimit,
  isAssetTreeBranch
} from "~/composables/useAssetTree";
import { sidebarAssetLabel } from "~/composables/useSettingManager";
import { assetTypeTreeIcon } from "~/utils/assetTypeIcon";

defineOptions({ name: "AssetTreeNode" });

const props = defineProps<{
  node: AssetTreeNode;
  treeKind: Exclude<AssetTreeKind, "search">;
  searchMode?: boolean;
  searchPattern?: RegExp;
  batchMode?: AssetTreeBatchMode;
  checkedAssets?: ReadonlyMap<string, AssetItem>;
  branchCheckStates?: ReadonlyMap<AssetTreeNode, AssetTreeCheckState>;
  batchCheckPending?: boolean;
  focusedAssetId?: string;
}>();

const emit = defineEmits<{
  select: [node: AssetTreeNode];
  toggle: [node: AssetTreeNode, kind: Exclude<AssetTreeKind, "search">];
  contextmenu: [node: AssetTreeNode, event: MouseEvent];
  check: [node: AssetTreeNode];
  clearRecent: [];
}>();
const { t } = useI18n();
const resolveAssetIcon = useAssetIcon();
const rowRef = useTemplateRef<HTMLElement>("row");
const checkboxId = useId();

const isParent = computed(() => isAssetTreeBranch(props.node));
const label = computed(() =>
  isParent.value ? props.node.name : sidebarAssetLabel(props.node.name, props.node.meta?.data?.address)
);
const matchedParts = computed(() => {
  const pattern = props.searchPattern;
  const data = props.node.meta?.data;
  if (!pattern || !data?.matched) return;
  if (pattern.test(label.value)) return label.value.split(pattern);

  // Keep the asset name visible even when only a hidden field matched.
  for (const field of [data.address, data.comment, data.search_match]) {
    if (!field) continue;
    const match = pattern.exec(field);
    if (!match) continue;
    const start = Math.max(0, match.index - 8);
    const end = match.index + match[0].length + 8;
    const snippet = (start ? "…" : "") + field.slice(start, end) + (end < field.length ? "…" : "");
    return `${label.value} · ${snippet}`.split(pattern);
  }
});
const isOpen = computed(() => Boolean(props.node.open));
const isLoading = computed(() => props.node.loading && (!props.node.loaded || isOpen.value));
const nodeAssetId = computed(() => assetTreeAssetId(props.node));
const checkState = computed(() =>
  isParent.value
    ? (props.branchCheckStates?.get(props.node) ?? false)
    : Boolean(props.checkedAssets?.has(nodeAssetId.value))
);
const connectionLimitReached = computed(
  () =>
    props.batchMode === "open" &&
    ((isParent.value && exceedsBatchConnectionLimit(props.node)) ||
      (checkState.value !== true && (props.checkedAssets?.size ?? 0) >= BATCH_CONNECTION_LIMIT))
);
const checkDisabled = computed(
  () =>
    props.batchCheckPending ||
    connectionLimitReached.value ||
    (props.batchMode === "open" && props.node.assetCountLoading)
);
const canCheck = computed(() => canCheckAssetTreeNode(props.node));
const batchLeaf = computed(() => props.batchMode && !isParent.value);
const rowPadding = computed(() => `${10 + (props.node.level || 0) * 14}px`);
const isAutomationFocused = computed(
  () => Boolean(props.focusedAssetId) && !isParent.value && nodeAssetId.value === props.focusedAssetId
);
const workspaceTourTarget = computed(() => {
  if (props.searchMode || props.batchMode || props.node.meta?.type === "recent-connections") return undefined;
  return isParent.value ? "node" : "asset";
});
const iconCandidates = computed(() => {
  const data = props.node.meta?.data || {};
  const choiceText = (value: string | { name?: string; value?: string } | undefined) =>
    typeof value === "object" ? [value?.name, value?.value] : [value];

  return [
    ...choiceText(data.platform),
    data.platform_type,
    ...choiceText(data.category),
    ...choiceText(data.type),
    props.node.type,
    props.node.iconSkin,
    props.node.key,
    props.node.id,
    props.node.name
  ]
    .map((value) => String(value || "").toLowerCase())
    .filter(Boolean);
});

const assetIcon = computed(() => {
  const data = props.node.meta?.data;
  const type = data?.platform_type || (typeof data?.type === "string" ? data.type : data?.type?.value);
  const category =
    (typeof data?.category === "string" ? data.category : data?.category?.value) ||
    (props.node.iconSkin === "switch" ? "device" : undefined);
  return resolveAssetIcon({ type, category, icon_url: data?.icon_url }, iconCandidates.value);
});

const icon = computed(() => {
  if (props.node.meta?.type === "recent-connections") return "i-lucide-history";
  if (props.treeKind === "type") return assetTypeTreeIcon(props.node);
  if (isParent.value) return isOpen.value ? "i-tabler-folder-open" : "i-tabler-folder";
  return "";
});
const isFolderIcon = computed(() => icon.value === "i-tabler-folder" || icon.value === "i-tabler-folder-open");
const assetCountTitle = computed(() =>
  t(props.node.id === "ungrouped" ? "Tree.UngroupedAssetCount" : "Tree.AuthorizationAssetCount")
);
const parentNodeNames = computed(() =>
  props.searchMode && !isParent.value
    ? (props.node.meta?.data?.nodes || [])
        .map((node) => node.name?.trim())
        .filter(Boolean)
        .join("、")
    : ""
);
const assetTooltip = computed(() => {
  if (isParent.value) return undefined;
  const { title, name, meta } = props.node;

  const address = meta?.data?.address?.trim();
  const comment = meta?.data?.comment?.trim();
  let details = title?.trim() || address || name;
  if (comment) {
    // Recent connections may have stored the full tree title as the comment.
    const includesAddress = comment === address || comment.startsWith(`${address}\n`);
    details = address && !includesAddress ? `${address}\n${comment}` : comment;
  }
  return [details, meta?.data?.search_match, parentNodeNames.value].filter(Boolean).join("\n\n");
});

const activate = (event: MouseEvent) => {
  // A double-click on an asset must only open one session.
  if (event.detail > 1) return;
  if (isParent.value) {
    emit("toggle", props.node, props.treeKind);
  } else {
    emit("select", props.node);
  }
};

watch(
  isAutomationFocused,
  async (focused) => {
    // The search list positions offscreen matches itself, including on remount.
    if (!focused || props.searchMode) return;
    await nextTick();
    rowRef.value?.scrollIntoView({ block: "nearest" });
  },
  { immediate: true }
);
</script>

<template>
  <div role="treeitem" :aria-expanded="isParent ? isOpen : undefined" :aria-busy="isLoading || undefined">
    <div
      ref="row"
      class="app-tree-row sidebar-row group relative flex w-full items-center gap-1 pr-1"
      :class="[
        node.chkDisabled ? 'opacity-40' : '',
        searchMode ? '!min-w-0' : '',
        node.meta?.type === 'recent-connections' && node.children?.length ? 'pr-9' : '',
        isAutomationFocused ? 'bg-[var(--app-hover-soft)] text-[var(--app-fg)]' : ''
      ]"
      :style="{ paddingLeft: rowPadding }"
      @contextmenu.prevent="emit('contextmenu', node, $event)"
    >
      <button
        v-if="isParent"
        type="button"
        tabindex="-1"
        class="app-tree-icon-slot grid shrink-0 cursor-pointer place-items-center"
        :aria-label="t(isOpen ? 'Tree.Collapse' : 'Tree.Expand')"
        :aria-expanded="isOpen"
        @click="activate"
      >
        <SideBarTreeToggleIcon :open="isOpen" :loading="isLoading" />
      </button>
      <span v-else class="app-tree-icon-slot shrink-0" aria-hidden="true" />
      <UCheckbox
        v-if="batchMode && canCheck"
        :id="checkboxId"
        size="xs"
        class="app-tree-icon-slot grid shrink-0 place-items-center"
        :ui="{ base: 'rounded-[2px]' }"
        :model-value="checkState"
        :disabled="checkDisabled"
        :title="connectionLimitReached ? t('Tree.BatchConnectionLimit', { limit: BATCH_CONNECTION_LIMIT }) : undefined"
        :aria-label="isParent ? node.name : undefined"
        @update:model-value="emit('check', node)"
      />
      <span v-else-if="batchMode" class="app-tree-icon-slot shrink-0" aria-hidden="true" />
      <UTooltip
        :text="assetTooltip"
        :delay-duration="500"
        :content="{ side: 'right', align: 'start', sideOffset: 6 }"
        :ui="{ content: 'h-auto max-w-xs py-1.5', text: 'whitespace-pre-wrap wrap-anywhere' }"
        ignore-non-keyboard-focus
      >
        <component
          :is="batchLeaf ? 'label' : 'button'"
          :for="batchLeaf && canCheck && !checkDisabled ? checkboxId : undefined"
          :type="batchLeaf ? undefined : 'button'"
          class="flex h-full flex-1 items-center gap-1 rounded-(--app-radius) text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--app-focus-ring)"
          :class="[
            searchMode ? 'min-w-0' : 'min-w-min',
            { 'cursor-pointer': !batchLeaf || (canCheck && !checkDisabled) }
          ]"
          :title="isParent ? node.meta?.data?.full_value || node.title || node.name : undefined"
          :aria-current="isAutomationFocused ? 'true' : undefined"
          :aria-expanded="isParent ? isOpen : undefined"
          :data-workspace-tour="workspaceTourTarget"
          @click="!batchLeaf && activate($event)"
        >
          <AppTreeFolderIcon v-if="isFolderIcon" :open="isOpen" class="app-tree-icon sidebar-icon tree-folder-icon" />
          <UIcon v-else-if="icon" :name="icon" class="app-tree-icon shrink-0 text-(--theme-accent)" />
          <AppAssetIcon v-else :src="assetIcon.src" :fallback="assetIcon.fallback" />
          <span
            class="inline-flex flex-1 items-center font-medium"
            :class="[searchMode ? 'min-w-0' : 'min-w-min', !isParent ? 'tracking-[0.01em]' : '']"
          >
            <span v-if="matchedParts" class="sidebar-tree-label flex min-w-0 items-center overflow-hidden">
              <template v-for="(part, index) in matchedParts" :key="index">
                <mark v-if="index % 2" class="shrink-0 bg-transparent text-(--theme-accent)">
                  {{ part }}
                </mark>
                <span v-else class="truncate" :class="isParent && 'whitespace-pre!'">{{ part }}</span>
              </template>
            </span>
            <span v-else class="sidebar-tree-label truncate">{{ label }}</span>
            <span
              v-if="isParent && node.assetCount != null"
              class="ml-1 shrink-0 font-normal text-muted tabular-nums"
              :title="treeKind === 'authorization' ? '' : assetCountTitle"
            >
              ({{ node.assetCount }})
            </span>
          </span>
          <span v-if="parentNodeNames" class="ml-2 max-w-[45%] truncate text-xs text-(--app-muted)">
            {{ parentNodeNames }}
          </span>
        </component>
      </UTooltip>
      <button
        v-if="node.meta?.type === 'recent-connections' && node.children?.length"
        type="button"
        class="sidebar-icon-button absolute top-1/2 right-2.5 grid size-6 -translate-y-1/2 place-items-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        :aria-label="t('RecentConnections.Clear')"
        :title="t('RecentConnections.Clear')"
        @click.stop="emit('clearRecent')"
      >
        <UIcon name="i-lucide-trash-2" class="sidebar-icon" />
      </button>
    </div>

    <div v-if="isParent && isOpen && !searchMode" role="group">
      <AssetTreeNode
        v-for="child in node.children || []"
        :key="`${treeKind}-${child.id}`"
        :node="child"
        :tree-kind="treeKind"
        :search-mode="searchMode"
        :batch-mode="batchMode"
        :checked-assets="checkedAssets"
        :branch-check-states="branchCheckStates"
        :batch-check-pending="batchCheckPending"
        :focused-asset-id="focusedAssetId"
        @select="emit('select', $event)"
        @toggle="(target, kind) => emit('toggle', target, kind)"
        @contextmenu="(target, event) => emit('contextmenu', target, event)"
        @check="(target) => emit('check', target)"
        @clear-recent="emit('clearRecent')"
      />
    </div>
    <SideBarTreeLoadingDots
      v-if="!searchMode && isLoading && node.loadingAssets"
      :parent-level="node.level"
      :batch-mode="!!batchMode"
    />
  </div>
</template>
