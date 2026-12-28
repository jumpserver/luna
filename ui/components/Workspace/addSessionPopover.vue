<script setup lang="ts">
import type { ClosedWorkspaceTab } from "~/composables/useWorkspaceRestore";
import type { AssetItem, AssetTreeNode } from "~/types";
import { useUserInfoStore } from "~/store/modules/userInfo";

const RECENT_CLOSED_LIMIT = 5;

const open = ref(false);
useEventBus().on("workspaceNewSession", () => {
  open.value = true;
});
const search = ref("");
const loading = ref(false);
const results = ref<AssetItem[]>([]);
const resultsQuery = ref("");
const { fetchTree, treeNodeToAsset } = useAssetTree();
const { recentConnections } = useRecentConnections();
const resolveAssetIcon = useAssetIcon();
const { savedGroups, saveError, isGroupOpening, openSavedGroup, removeSavedGroup } = useSavedSessionGroups();
const userInfoStore = useUserInfoStore();
const { openLocalShell } = useWorkspaceTabs();
const { t } = useI18n();
const toast = useToast();
const { recentClosedTabs, reopenClosedTab } = useWorkspaceRestore();
const closedTabs = computed(() => recentClosedTabs.value.slice(0, RECENT_CLOSED_LIMIT));

function closedTabLabel({ tab }: ClosedWorkspaceTab) {
  const assets = tab.panes.flatMap((pane) => (pane.kind === "asset" ? [pane.asset] : []));
  const local = tab.panes.find((pane) => pane.kind === "local-shell");
  const panes = tab.panes.filter((pane) => pane.kind !== "empty").length;
  return {
    title:
      tab.title || assets[0]?.name || (local?.kind === "local-shell" ? local.name : "") || t("AddSession.LocalShell"),
    detail: panes > 1 ? t("AddSession.PaneCount", { count: panes }) : assets[0]?.address || assets[0]?.platform || "",
    icon: assets[0] ? resolveAssetIcon(assets[0]) : null
  };
}

function selectClosedTab(entry: ClosedWorkspaceTab) {
  open.value = false;
  void reopenClosedTab(entry);
}
const filteredGroups = computed(() =>
  savedGroups.value.filter((group) => group.title.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))
);
async function selectGroup(id: string) {
  open.value = false;
  const failures = await openSavedGroup(id);
  if (failures.length)
    toast.add({ title: t("SavedGroups.OpenFailed"), description: failures.join("\n"), color: "warning" });
}
const shortcuts = useAppShortcuts();
const localShellAvailable = computed(() => isDesktopRuntime());
const listTitle = computed(() => (search.value.trim() ? t("AddSession.SearchResults") : t("Menu.RecentConnections")));
const listEmpty = computed(() =>
  search.value.trim() ? t("AddSession.NoMatchingAssets") : t("RecentConnections.Empty")
);

function flatten(nodes: AssetTreeNode[]): AssetItem[] {
  return nodes.flatMap((node) => (node.isParent ? flatten(node.children || []) : [treeNodeToAsset(node)]));
}

let searchEpoch = 0;

function resetSearch() {
  searchEpoch += 1;
  results.value = [];
  resultsQuery.value = "";
  loading.value = false;
}

const runSearch = useDebounceFn(async (value: string) => {
  const query = value.trim();
  if (!query) {
    resetSearch();
    return;
  }
  const epoch = ++searchEpoch;
  loading.value = true;
  try {
    const nodes = await fetchTree("search", undefined, query, { isCurrent: () => epoch === searchEpoch });
    if (epoch !== searchEpoch) {
      return;
    }
    results.value = flatten(nodes);
    resultsQuery.value = query;
  } finally {
    if (epoch === searchEpoch) {
      loading.value = false;
    }
  }
}, 250);

function selectAsset(asset: AssetItem) {
  open.value = false;
  search.value = "";
  results.value = [];
  useEventBus().emit("workspaceConnectAsset", {
    ...asset,
    savedConnection: userInfoStore.getConnectionInfoForAsset(asset.id) || undefined
  });
}

const { onEnter: openFirstResult } = useSearchEnter({
  query: () => search.value,
  completedQuery: () => resultsQuery.value,
  results: () => results.value,
  open: selectAsset
});

function selectLocalShell() {
  open.value = false;
  openLocalShell(t("AddSession.LocalShell"));
}

// Recent connections, or the search results once they belong to the text in the box. Results of earlier text
// stay on screen while the next search is debounced or loading, but are not offered for opening.
function openableAssets(query: string) {
  if (!query) return recentConnections.value;
  return loading.value || resultsQuery.value !== query ? [] : results.value;
}

// Every item that can be opened, in the order shown; ↑/↓ in the search box move through them.
const options = computed(() => {
  const query = search.value.trim();
  const searching = Boolean(query);
  return [
    ...filteredGroups.value.map((group) => ({ key: `group:${group.id}`, value: () => void selectGroup(group.id) })),
    ...(searching ? [] : closedTabs.value).map((entry, index) => ({
      key: `closed:${entry.tab.id}:${index}`,
      value: () => selectClosedTab(entry)
    })),
    ...(localShellAvailable.value && !searching ? [{ key: "local", value: selectLocalShell }] : []),
    ...openableAssets(query).map((asset) => ({ key: `asset:${asset.id}`, value: () => selectAsset(asset) }))
  ];
});
const navigation = useListboxNavigation(() => options.value);
const optionId = (key: string) => `add-session-option-${key.replace(/[^\w-]/g, "_")}`;
const isActive = (key: string) => navigation.activeKey.value === key;

function onSearchKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    navigation.move(event.key === "ArrowDown" ? 1 : -1);
    return;
  }
  if (event.key !== "Enter") return;
  const openActive = navigation.active.value;
  if (!openActive) {
    openFirstResult(event);
    return;
  }
  event.preventDefault();
  if (!event.repeat) openActive();
}

watch(navigation.activeKey, (key) => {
  if (key)
    void nextTick(() => globalThis.document?.getElementById(optionId(key))?.scrollIntoView({ block: "nearest" }));
});

watch(search, (value) => {
  if (!value.trim()) {
    resetSearch();
  }
  runSearch(value);
});
watch(open, (value) => {
  if (!value) {
    resetSearch();
    search.value = "";
  }
});
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'start', side: 'bottom', sideOffset: 8 }" :ui="{ content: 'p-0' }">
    <UTooltip :text="t('AddSession.NewConnection')" :kbds="shortcuts.kbds('newSession')" :delay-duration="150">
      <button
        type="button"
        data-workspace-tour="add-session"
        class="grid size-6 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-(--app-hover-strong) hover:text-highlighted"
        :aria-label="t('AddSession.NewConnection')"
      >
        <UIcon name="i-lucide-plus" class="size-4" />
      </button>
    </UTooltip>

    <template #content>
      <div class="w-90 overflow-hidden rounded-xl bg-default shadow-xl ring-1 ring-default">
        <div class="border-b border-default p-2">
          <UInput
            v-model="search"
            autofocus
            icon="i-lucide-search"
            size="sm"
            variant="none"
            :placeholder="t('AddSession.SearchPlaceholder')"
            :ui="{ base: 'h-8 rounded-lg bg-elevated/70 ring-1 ring-inset ring-default' }"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="add-session-options"
            :aria-activedescendant="navigation.activeKey.value ? optionId(navigation.activeKey.value) : undefined"
            @keydown="onSearchKeydown"
          />
        </div>
        <div
          id="add-session-options"
          role="listbox"
          :aria-label="t('AddSession.NewConnection')"
          class="max-h-80 min-h-32 overflow-y-auto p-1.5"
        >
          <UAlert v-if="saveError" color="error" variant="soft" :title="t(saveError)" class="mb-2" />
          <template v-if="filteredGroups.length">
            <div class="px-2 py-1 text-3xs font-semibold uppercase tracking-wider text-muted">
              {{ t("SavedGroups.Title") }}
            </div>
            <div
              v-for="group in filteredGroups"
              :key="group.id"
              class="flex items-center gap-1 rounded-lg hover:bg-(--app-hover-soft)"
              :class="{ 'bg-(--app-hover-soft)': isActive(`group:${group.id}`) }"
              @mouseenter="navigation.setActive(`group:${group.id}`)"
            >
              <UButton
                :id="optionId(`group:${group.id}`)"
                role="option"
                :aria-selected="isActive(`group:${group.id}`)"
                color="neutral"
                variant="ghost"
                class="min-w-0 flex-1 justify-start gap-3 px-2 py-2"
                icon="i-lucide-group"
                :loading="isGroupOpening(group.id)"
                :aria-label="t('SavedGroups.Open', { name: group.title })"
                @click="selectGroup(group.id)"
              >
                <span class="min-w-0 flex-1 text-left">
                  <span class="block truncate">{{ group.title }}</span>
                  <span class="block text-2xs text-muted">
                    {{ t("SavedGroups.TabCount", { count: group.tabs.length }) }}
                  </span>
                </span>
              </UButton>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-trash-2"
                :aria-label="t('SavedGroups.Delete', { name: group.title })"
                @click="removeSavedGroup(group.id)"
              />
            </div>
          </template>
          <template v-if="closedTabs.length && !search.trim()">
            <div class="flex items-center justify-between gap-2 px-2 py-1">
              <span class="text-3xs font-semibold uppercase tracking-wider text-muted">
                {{ t("AddSession.RecentlyClosed") }}
              </span>
              <span class="flex items-center gap-0.5">
                <UKbd v-for="key in shortcuts.kbds('reopenClosedTab')" :key="key" :value="key" size="sm" />
              </span>
            </div>
            <button
              v-for="(entry, index) in closedTabs"
              :id="optionId(`closed:${entry.tab.id}:${index}`)"
              :key="`${entry.tab.id}:${index}`"
              type="button"
              role="option"
              :aria-selected="isActive(`closed:${entry.tab.id}:${index}`)"
              class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-elevated"
              :class="{ 'bg-elevated': isActive(`closed:${entry.tab.id}:${index}`) }"
              @mouseenter="navigation.setActive(`closed:${entry.tab.id}:${index}`)"
              @click="selectClosedTab(entry)"
            >
              <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-elevated">
                <AppAssetIcon v-if="closedTabLabel(entry).icon" v-bind="closedTabLabel(entry).icon!" />
                <UIcon v-else name="i-lucide-square-terminal" class="size-4 text-muted" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm text-highlighted">{{ closedTabLabel(entry).title }}</span>
                <span class="block truncate font-ui-mono text-2xs text-muted">{{ closedTabLabel(entry).detail }}</span>
              </span>
              <UIcon name="i-lucide-rotate-ccw" class="size-3.5 shrink-0 text-dimmed" />
            </button>
          </template>
          <template v-if="localShellAvailable && !search.trim()">
            <div class="px-2 py-1 text-3xs font-semibold uppercase tracking-wider text-muted">
              {{ t("AddSession.Local") }}
            </div>
            <button
              :id="optionId('local')"
              type="button"
              role="option"
              :aria-selected="isActive('local')"
              class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-elevated"
              :class="{ 'bg-elevated': isActive('local') }"
              @mouseenter="navigation.setActive('local')"
              @click="selectLocalShell"
            >
              <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-elevated">
                <UIcon name="i-lucide-square-terminal" class="size-4 text-muted" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm text-highlighted">{{ t("AddSession.LocalShell") }}</span>
                <span class="block truncate text-2xs text-muted">{{ t("AddSession.LocalShellHint") }}</span>
              </span>
            </button>
          </template>
          <div class="px-2 py-1 text-3xs font-semibold uppercase tracking-wider text-muted">
            {{ listTitle }}
          </div>
          <div v-if="loading" class="grid h-24 place-items-center">
            <AppLoadingDots class="text-base text-muted" />
          </div>
          <button
            v-for="asset in search.trim() ? results : recentConnections"
            v-else
            :id="optionId(`asset:${asset.id}`)"
            :key="asset.id"
            type="button"
            role="option"
            :aria-selected="isActive(`asset:${asset.id}`)"
            class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-elevated"
            :class="{ 'bg-elevated': isActive(`asset:${asset.id}`) }"
            @mouseenter="navigation.setActive(`asset:${asset.id}`)"
            @click="selectAsset(asset)"
          >
            <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-elevated">
              <AppAssetIcon v-bind="resolveAssetIcon(asset)" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm text-highlighted">{{ asset.name }}</span>
              <span class="block truncate font-ui-mono text-2xs text-muted">
                {{ asset.address || asset.platform }}
              </span>
            </span>
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
          </button>
          <div
            v-if="!loading && (search.trim() ? results : recentConnections).length === 0"
            class="grid h-24 place-items-center text-xs text-muted"
          >
            {{ listEmpty }}
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>
