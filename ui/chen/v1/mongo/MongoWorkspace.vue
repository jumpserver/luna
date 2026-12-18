<script setup lang="ts">
import { useElementSize, useLocalStorage } from "@vueuse/core";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import SideBarSearchInput from "~/components/SideBar/searchInput.vue";
import WorkspaceSubTabStrip from "~/components/Workspace/subTabStrip.vue";
import { resolveAssetIconFromFields } from "~/utils/assetIcon";
import { usePaneResize } from "../usePaneResize";

const props = defineProps<{
  connected: boolean;
  canCopy: boolean;
  canPaste: boolean;
  asset: string;
  readCollections?: (database: string, signal: AbortSignal) => Promise<string[]>;
  readCatalog?: (signal: AbortSignal) => Promise<{ database: string; collections: string[] }[]>;
  initialCollection?: { database: string; collection: string };
}>();
const emit = defineEmits<{ closed: [id: string] }>();
const { t } = useI18n();
const { connected, canCopy, canPaste } = toRefs(props);
const assetIcon = resolveAssetIconFromFields({ type: "mongodb" }, useRuntimeConfig().app.baseURL);
const addressOpen = ref(false);
const databaseInput = ref("");
const collectionInput = ref("");
const filter = ref("");
const searchOpen = ref(false);
const drawer = ref(false);
const body = useTemplateRef("body");
const tree = useTemplateRef("tree");
const searchBox = useTemplateRef("searchBox");
const { width } = useElementSize(body);
const desktop = computed(() => width.value >= 720);
const preferredWidth = useLocalStorage("jumpserver-client:chen-v1-sidebar-width", 280, {
  writeDefaults: false,
  initOnMounted: true
});
const maxWidth = computed(() => Math.max(220, Math.min(800, width.value - 426)));
const sidebarWidth = computed({
  get: () => Math.min(preferredWidth.value, maxWidth.value),
  set: (value) => {
    preferredWidth.value = value;
  }
});
const resize = usePaneResize({
  axis: "x",
  value: sidebarWidth,
  min: 220,
  max: maxWidth,
  defaultValue: 280,
  step: 16,
  pixelsPerUnit: () => 1,
  enabled: desktop
});
interface CatalogItem {
  database: string;
  collection?: string;
}
const key = (item: CatalogItem) => JSON.stringify([item.database, item.collection]);
const catalog = ref<{ database: string; collections: string[] }[]>([]);
const expanded = ref(new Set<string>());
const selected = ref("");
const tabs = ref<{ id: string; label: string; title: string; icon: string; database: string; collection: string }[]>(
  []
);
const active = ref("");
const loading = ref(false);
function openAddress() {
  const database = databaseInput.value.trim();
  const collection = collectionInput.value.trim();
  if (!database || !collection || !connected.value) return;
  if (!props.readCatalog) {
    let entry = catalog.value.find((item) => item.database === database);
    if (!entry) {
      entry = { database, collections: [] };
      catalog.value.push(entry);
    }
    if (!entry.collections.includes(collection)) entry.collections.push(collection);
  }
  expanded.value.add(database);
  void loadCollections(database);
  activate({ database, collection });
  addressOpen.value = false;
}
const catalogError = ref(false);
let controller: AbortController | undefined;
const loadedDatabases = reactive(new Set<string>());
const needsCollections = (database: string) => !!props.readCollections && !loadedDatabases.has(database);
// Load only one namespace implicitly. A search across a large server must not fan out to every database.
watch([() => filter.value.trim(), catalog, loading], ([term, entries, pending]) => {
  if (term && !pending && entries.length === 1) void loadCollections(entries[0]!.database);
});
const visible = computed(() => {
  const term = filter.value.trim().toLowerCase();
  return catalog.value.flatMap(({ database, collections }): CatalogItem[] => {
    const matchDatabase = database.toLowerCase().includes(term);
    const matches = matchDatabase ? collections : collections.filter((name) => name.toLowerCase().includes(term));
    if (term && !matchDatabase && !matches.length && !needsCollections(database)) return [];
    return [
      { database },
      ...(term || expanded.value.has(database) ? matches.map((collection) => ({ database, collection })) : [])
    ];
  });
});
const requests = shallowReactive(new Map<string, AbortController>());
const collectionErrors = reactive(new Map<string, string>());
function clearCollections() {
  for (const request of requests.values()) request.abort();
  requests.clear();
  loadedDatabases.clear();
  collectionErrors.clear();
}
async function loadCollections(database: string) {
  if (!props.readCollections || !connected.value || loadedDatabases.has(database) || requests.has(database)) return;
  const entry = catalog.value.find((item) => item.database === database);
  if (!entry) return;
  const request = new AbortController();
  requests.set(database, request);
  collectionErrors.delete(database);
  try {
    const names = await props.readCollections(database, request.signal);
    if (!request.signal.aborted) {
      entry.collections = names;
      loadedDatabases.add(database);
    }
  } catch (error) {
    if (!request.signal.aborted) collectionErrors.set(database, error instanceof Error ? error.message : String(error));
  } finally {
    if (requests.get(database) === request) requests.delete(database);
  }
}
async function loadCatalog() {
  clearCollections();
  controller?.abort();
  if (!connected.value || !props.readCatalog) return;
  const scope = new AbortController();
  controller = scope;
  loading.value = true;
  catalogError.value = false;
  try {
    const result = await props.readCatalog(scope.signal);
    if (!scope.signal.aborted) {
      catalog.value = result;
      for (const name of expanded.value) void loadCollections(name);
    }
  } catch {
    if (!scope.signal.aborted) catalogError.value = true;
  } finally {
    if (!scope.signal.aborted) loading.value = false;
  }
}
function selectTab(id: string) {
  active.value = id;
  const tab = tabs.value.find((item) => item.id === id);
  selected.value = tab ? id : "";
}
function activate(item: CatalogItem) {
  if (!connected.value) return;
  const id = key(item);
  selected.value = id;
  if (item.collection) expanded.value.add(item.database);
  if (!item.collection) {
    if (expanded.value.has(item.database)) expanded.value.delete(item.database);
    else {
      expanded.value.add(item.database);
      void loadCollections(item.database);
    }
    return;
  }
  if (!tabs.value.some((tab) => tab.id === id)) {
    tabs.value.push({
      id,
      database: item.database,
      collection: item.collection,
      label: item.collection,
      title: [item.database, item.collection].join("."),
      icon: "i-lucide-braces"
    });
  }
  selectTab(id);
  drawer.value = false;
}
let settleDiscard: ((answer: boolean) => void) | undefined;
const dirtyTabs = new Set<string>();
let draftRevision = 0;
function trackInput() {
  if (dirtyTabs.size) draftRevision++;
}
function reviewClose() {
  const revision = draftRevision;
  return { dirty: dirtyTabs.size > 0, current: () => !settleDiscard && revision === draftRevision };
}
function setDirty(id: string, dirty: boolean) {
  draftRevision++;
  if (dirty) dirtyTabs.add(id);
  else dirtyTabs.delete(id);
}
const discardOpen = ref(false);
function decideDiscard(answer: boolean) {
  discardOpen.value = false;
  settleDiscard?.(answer);
  settleDiscard = undefined;
}
function confirmLeave(id: string): Promise<boolean> {
  if (!dirtyTabs.has(id)) return Promise.resolve(true);
  if (settleDiscard) return Promise.resolve(false);
  discardOpen.value = true;
  return new Promise((resolve) => {
    settleDiscard = resolve;
  });
}
function guardUnload(event: BeforeUnloadEvent) {
  if (dirtyTabs.size) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(() => window.addEventListener("beforeunload", guardUnload));
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", guardUnload);
  decideDiscard(false);
});
defineExpose({ reviewClose });
async function closeTab(id: string) {
  const review = reviewClose();
  if (!(await confirmLeave(id)) || !review.current()) return;
  setDirty(id, false);
  const index = tabs.value.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  tabs.value.splice(index, 1);
  emit("closed", id);
  if (active.value === id) selectTab(tabs.value[Math.min(index, tabs.value.length - 1)]?.id || "");
}
function focusItem(index: number) {
  const item = visible.value[index];
  if (!item) return;
  selected.value = key(item);
  nextTick(() => tree.value?.querySelectorAll<HTMLElement>('[role="treeitem"]')[index]?.focus());
}
function handleTreeKey(event: KeyboardEvent, item: CatalogItem, index: number) {
  switch (event.key) {
    case "ArrowDown":
      focusItem(index + 1);
      break;
    case "ArrowUp":
      focusItem(index - 1);
      break;
    case "Home":
      focusItem(0);
      break;
    case "End":
      focusItem(visible.value.length - 1);
      break;
    case "ArrowRight":
      if (!item.collection && !expanded.value.has(item.database)) {
        expanded.value.add(item.database);
        void loadCollections(item.database);
      } else if (!item.collection) focusItem(index + 1);
      break;
    case "ArrowLeft":
      if (item.collection)
        focusItem(visible.value.findIndex((row) => row.database === item.database && !row.collection));
      else expanded.value.delete(item.database);
      break;
    case "Enter":
    case " ":
      activate(item);
      break;
    default:
      return;
  }
  event.preventDefault();
}
function tabKeys(event: KeyboardEvent) {
  const current = tabs.value.findIndex((tab) => tab.id === active.value);
  if (current < 0 || !(event.target instanceof Element) || !event.target.closest('[role="tab"]')) return;
  const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  if (!direction) return;
  const index = (current + direction + tabs.value.length) % tabs.value.length;
  selectTab(tabs.value[index]!.id);
  (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
  event.preventDefault();
}
function toggleSearch() {
  searchOpen.value = !searchOpen.value;
  if (searchOpen.value) nextTick(() => searchBox.value?.focus());
  else filter.value = "";
}
function clipboard(event: ClipboardEvent) {
  if (!(event.type === "paste" ? canPaste.value : canCopy.value) || !connected.value) {
    event.preventDefault();
    event.stopPropagation();
  }
}
watch(connected, (enabled) => {
  clearCollections();
  controller?.abort();
  if (!enabled) {
    addressOpen.value = false;
    decideDiscard(false);
  }
  draftRevision++;
  catalog.value = [];
  loading.value = false;
  if (enabled) {
    if (props.readCatalog) void loadCatalog();
    else
      for (const tab of tabs.value) {
        let db = catalog.value.find((item) => item.database === tab.database);
        if (!db) {
          db = { database: tab.database, collections: [] };
          catalog.value.push(db);
        }
        db.collections.push(tab.collection);
      }
  }
});
onMounted(async () => {
  await loadCatalog();
  const initial = props.initialCollection;
  if (
    initial &&
    connected.value &&
    !tabs.value.length &&
    catalog.value.some((item) => item.database === initial.database && item.collections.includes(initial.collection))
  )
    activate(initial);
});
onBeforeUnmount(() => {
  controller?.abort();
  clearCollections();
});
</script>

<template>
  <section
    ref="body"
    data-mongo-workspace
    class="relative flex h-full min-h-0 bg-[var(--workspace-surface-main)] text-[var(--app-fg)]"
    @copy.capture="clipboard"
    @cut.capture="clipboard"
    @paste.capture="clipboard"
    @keydown.esc="drawer = false"
    @input.capture="trackInput"
  >
    <button
      v-if="drawer && !desktop"
      class="absolute inset-0 z-10 bg-[var(--workspace-surface-main)] opacity-60"
      :aria-label="t('Chen.GoV1CloseObjects')"
      @click="drawer = false"
    />
    <aside
      :aria-label="t('Chen.GoV1Objects')"
      class="shrink-0 flex-col bg-[var(--workspace-surface-sidebar)]"
      :class="
        desktop
          ? 'relative flex'
          : drawer
            ? 'absolute inset-y-0 left-0 z-20 flex max-w-[90%] border-r border-default shadow-xl'
            : 'hidden'
      "
      :style="{ width: `${desktop ? sidebarWidth : 300}px` }"
    >
      <div class="flex h-[var(--workspace-toolbar-height)] shrink-0 items-center gap-1 border-b border-default px-2.5">
        <AppAssetIcon :src="assetIcon.src" :fallback="assetIcon.fallback" :title="asset" />
        <span class="flex-1 text-xs font-medium text-muted">{{ t("Chen.GoV1Objects") }}</span>
        <UButton
          v-if="readCatalog"
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-refresh-cw"
          class="sidebar-icon-button"
          :aria-label="t('Chen.GoV1Refresh')"
          :title="t('Chen.GoV1Refresh')"
          :disabled="loading || !connected"
          @click="loadCatalog"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-search"
          class="sidebar-icon-button"
          :aria-label="t('Chen.ProgramFind')"
          :title="t('Chen.ProgramFind')"
          :aria-expanded="searchOpen"
          :disabled="!connected"
          @click="toggleSearch"
        />
      </div>
      <div v-if="searchOpen && connected" class="border-b border-default px-2.5 py-1.5">
        <SideBarSearchInput ref="searchBox" v-model="filter" :placeholder="t('Chen.MongoFindObjects')" />
      </div>
      <p
        v-if="loading || !connected || catalogError || !visible.length"
        role="status"
        class="px-3 py-2 text-xs text-muted"
      >
        {{
          !connected
            ? t("RightPanel.SessionStatusDisconnected")
            : loading
              ? t("Chen.LoadingCatalog")
              : catalogError
                ? t("Chen.GoOverviewquery_error")
                : !readCatalog && !catalog.length
                  ? t("Chen.MongoOpenByName")
                  : t("Chen.MongoNoMatches")
        }}
      </p>
      <div v-for="[name, error] in collectionErrors" :key="name" role="alert" class="px-3 py-2 text-xs text-error">
        {{ name }} · {{ error }}
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :label="t('Chen.GoV1Retry')"
          @click="loadCollections(name)"
        />
      </div>
      <div
        v-if="connected"
        ref="tree"
        role="tree"
        :aria-label="t('Chen.GoV1Objects')"
        class="app-tree min-h-0 flex-1 overflow-auto px-2 py-1 text-xs"
      >
        <div
          v-for="(item, index) in visible"
          :key="key(item)"
          role="treeitem"
          :aria-selected="selected === key(item)"
          :aria-expanded="
            !item.collection
              ? Boolean((filter && !needsCollections(item.database)) || expanded.has(item.database))
              : undefined
          "
          :aria-level="item.collection ? 2 : 1"
          :tabindex="selected === key(item) || (!visible.some((row) => key(row) === selected) && index === 0) ? 0 : -1"
          :title="item.collection ? `${item.database}.${item.collection}` : item.database"
          class="app-tree-row sidebar-row flex cursor-default items-center gap-1 rounded-md pr-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
          :class="{ 'bg-[var(--app-hover-soft)]': selected === key(item) }"
          :data-active="selected === key(item) ? '' : undefined"
          :style="{ paddingLeft: item.collection ? '18px' : '6px' }"
          @click="item.collection ? activate(item) : (selected = key(item))"
          @dblclick="activate(item)"
          @keydown.self="handleTreeKey($event, item, index)"
        >
          <button
            v-if="!item.collection"
            class="flex size-5 shrink-0 items-center justify-center"
            tabindex="-1"
            :aria-label="t(expanded.has(item.database) ? 'Chen.GoV1Collapse' : 'Chen.GoV1Expand')"
            @click.stop="activate(item)"
            @dblclick.stop
          >
            <UIcon
              :name="
                (filter && !needsCollections(item.database)) || expanded.has(item.database)
                  ? 'i-lucide-chevron-down'
                  : 'i-lucide-chevron-right'
              "
              class="size-3.5"
            />
          </button>
          <span v-else class="w-5 shrink-0" />
          <UIcon :name="item.collection ? 'i-lucide-braces' : 'i-lucide-database'" class="app-tree-icon sidebar-icon" />
          <span class="truncate">{{ item.collection || item.database }}</span>
          <span v-if="!item.collection && requests.has(item.database)" role="status" class="ml-auto text-muted">
            {{ t("Chen.GoV1Loading") }}
          </span>
          <span
            v-else-if="!item.collection && filter.trim() && needsCollections(item.database)"
            class="ml-auto shrink-0 text-muted"
          >
            {{ t("Chen.MongoExpandSearch") }}
          </span>
        </div>
      </div>
    </aside>
    <div
      v-if="desktop"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      :aria-valuenow="sidebarWidth"
      :aria-valuemin="220"
      :aria-valuemax="maxWidth"
      :aria-label="t('Chen.ResizeDatabaseSidebar')"
      class="relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-[var(--workspace-surface-border)] hover:bg-primary focus-visible:bg-primary"
      @pointerdown="resize.begin"
      @pointermove="resize.move"
      @pointerup="resize.end"
      @pointercancel="resize.end"
      @lostpointercapture="resize.end"
      @keydown="resize.keydown"
      @dblclick="resize.reset"
    >
      <span class="absolute inset-y-0 -left-1.5 -right-1.5" />
    </div>
    <main class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class="shrink-0" @keydown="tabKeys">
        <WorkspaceSubTabStrip :tabs="tabs" :active-id="active" @select="selectTab" @close="closeTab">
          <template v-if="!readCatalog || readCollections" #after-tabs="{ buttonClass }">
            <UPopover v-model:open="addressOpen" :content="{ align: 'start' }">
              <UButton
                icon="i-lucide-plus"
                size="xs"
                color="neutral"
                variant="ghost"
                :class="buttonClass"
                :disabled="!connected"
                :title="t('Chen.MongoOpenCollection')"
                :aria-label="t('Chen.MongoOpenCollection')"
              />
              <template #content>
                <form class="grid w-64 gap-2 p-3" @submit.prevent="openAddress">
                  <label class="grid gap-1 text-xs">
                    {{ t("Chen.GoV1Database") }}
                    <UInput v-model="databaseInput" autofocus required size="xs" />
                  </label>
                  <label class="grid gap-1 text-xs">
                    {{ t("Chen.MongoCollection") }}
                    <UInput v-model="collectionInput" required size="xs" />
                  </label>
                  <UButton
                    type="submit"
                    size="xs"
                    class="justify-self-end"
                    :disabled="!connected || !databaseInput.trim() || !collectionInput.trim()"
                    :label="t('Chen.MongoOpenCollection')"
                  />
                </form>
              </template>
            </UPopover>
          </template>
          <template #trailing="{ buttonClass }">
            <UButton
              v-if="!desktop"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-panel-left-open"
              :class="buttonClass"
              :aria-label="t('Chen.GoV1Objects')"
              :aria-expanded="drawer"
              @click="drawer = !drawer"
            />
            <slot name="tools" />
          </template>
        </WorkspaceSubTabStrip>
      </div>
      <div v-for="tab in tabs" v-show="active === tab.id" :key="tab.id" class="flex min-h-0 min-w-0 flex-1 flex-col">
        <slot :tab="tab" :active="active === tab.id" :set-dirty="(value: boolean) => setDirty(tab.id, value)" />
      </div>
      <div v-if="!tabs.length" class="grid flex-1 place-content-center gap-2 text-center text-xs text-muted">
        <UIcon name="i-lucide-braces" class="mx-auto size-5" />
        {{ readCatalog ? t("Chen.MongoSelectCollection") : t("Chen.MongoOpenFilter") }}
      </div>
    </main>
    <ChenWorkspaceModal
      :open="discardOpen"
      :description="t('Chen.MongoDiscardChanges')"
      :title="t('Chen.DiscardUnsavedChanges')"
      @update:open="
        (value: boolean) => {
          if (!value) decideDiscard(false);
        }
      "
    >
      <template #footer>
        <UButton color="neutral" variant="outline" :label="t('Chen.GoV1KeepEditing')" @click="decideDiscard(false)" />
        <UButton color="error" :label="t('Chen.CloseLifecycle.DiscardClose')" @click="decideDiscard(true)" />
      </template>
    </ChenWorkspaceModal>
  </section>
</template>
