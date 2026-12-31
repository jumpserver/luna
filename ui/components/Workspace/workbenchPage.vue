<script setup lang="ts">
import type { WorkbenchPage } from "~/composables/useWorkspaceTabs";
import type { AssetItem } from "~/types";
import type { TaskTarget } from "~/utils/workbenchRoutes";
import { useNow } from "@vueuse/core";
import { useUserInfoStore } from "~/store/modules/userInfo";

const props = defineProps<{ page: Exclude<WorkbenchPage, "files">; task?: TaskTarget }>();
const { t } = useI18n();
const { allowed, homeTab, labels, select, searchAssets, openTask, settings, scope } = useWorkbench();
const { hasSearchableSection } = useSidebarSectionControls();
const user = useUserInfoStore();
const { recentConnections } = useRecentConnections();
const resolveAssetIcon = useAssetIcon();
const { openSettings } = useSettingsWindow();
const now = useNow({ interval: 60000 });
const announcement = computed(() => {
  const data = settings.value?.ANNOUNCEMENT;
  if (!settings.value?.ANNOUNCEMENT_ENABLED || !data || (!data.SUBJECT && !data.CONTENT)) return null;
  if (
    data.DATE_START &&
    data.DATE_END &&
    !(Date.parse(data.DATE_START) <= now.value.getTime() && now.value.getTime() <= Date.parse(data.DATE_END))
  )
    return null;
  return data;
});
const recent = computed(() =>
  recentConnections.value.filter(
    (asset) => !asset.org_id || asset.org_id === user.orgId || user.currentUser?.org?.is_root
  )
);
function connect(asset: AssetItem) {
  useEventBus().emit("workspaceConnectAsset", {
    ...asset,
    savedConnection: user.getConnectionInfoForAsset(asset.id) || undefined
  });
}
const homeTabs = computed(() => {
  const overview = {
    value: "overview",
    slot: "overview",
    label: t("Workbench.Overview"),
    icon: "i-lucide-layout-dashboard"
  } as const;
  const assets = {
    value: "assetList",
    slot: "assetList",
    label: labels.value.assetList,
    icon: workbenchIcons.assetList
  } as const;
  return allowed.value.assetList ? [overview, assets] : [overview];
});
// Keep the list mounted after the first visit to preserve its filters, page and selection.
const visitedAssets = computed<boolean>((visited) => visited || homeTab.value === "assetList");
const shortcuts = computed(() => [
  {
    name: t("ContextMenu.QuickConnect"),
    icon: "i-lucide-plug-zap",
    click: () => useEventBus().emit("workspaceNewSession", undefined)
  },
  { name: labels.value.files, icon: workbenchIcons.files, click: () => select("files") },
  ...(allowed.value.tickets
    ? [
        {
          name: t("Workbench.Request"),
          icon: "i-lucide-file-plus-2",
          click: () => openTask("/tickets/tickets/request-host-perm/create")
        }
      ]
    : [])
]);
const compact = { size: "sm" } as const;
const controlProps = {
  button: compact,
  input: compact,
  textarea: compact,
  select: compact,
  selectMenu: compact,
  formField: compact,
  checkbox: compact,
  switch: compact,
  badge: compact
};
const home = computed(() => props.page === "home");
</script>

<template>
  <div class="workbench h-full min-h-0 overflow-auto" :data-workbench-page="page">
    <UTheme :props="controlProps">
      <LazyWorkspaceTaskPage v-if="task && allowed[page] && scope" :task="task" />
      <div v-else-if="allowed[page] && !task" class="workbench-content">
        <header class="workbench-header">
          <UIcon :name="workbenchIcons[page]" class="size-4 shrink-0 text-muted" />
          <h1 class="truncate font-semibold">
            {{
              home
                ? t("Workbench.Welcome", { name: user.currentUser?.name || user.currentUser?.username })
                : labels[page]
            }}
          </h1>
          <span class="max-w-1/3 truncate text-xs text-muted">{{ user.currentUser?.org?.name }}</span>
          <UButton
            v-if="home"
            class="ml-auto shrink-0"
            color="neutral"
            variant="ghost"
            icon="i-lucide-keyboard"
            :label="t('Shortcuts.Title')"
            @click="openSettings('/setting/shortcuts')"
          />
        </header>
        <UTabs
          v-if="home"
          v-model="homeTab"
          :items="homeTabs"
          :unmount-on-hide="false"
          variant="link"
          size="sm"
          :ui="{
            root: 'gap-3',
            list: 'flex-wrap-reverse items-center gap-1 rounded-none p-0 pb-1',
            trigger: allowed.assetList ? 'text-sm' : 'hidden',
            indicator: allowed.assetList ? 'h-0.5' : 'hidden'
          }"
        >
          <template #list-trailing>
            <div class="flex flex-wrap gap-2" :class="{ 'ms-auto': allowed.assetList }">
              <UButton
                v-for="(action, index) in shortcuts"
                :key="action.name"
                class="min-w-fit"
                :color="index ? 'neutral' : 'primary'"
                :variant="index ? 'outline' : 'solid'"
                :icon="action.icon"
                :label="action.name"
                @click="action.click()"
              />
            </div>
          </template>
          <template #overview>
            <div class="grid min-w-0 gap-3">
              <details v-if="announcement" class="workbench-section">
                <summary class="flex cursor-pointer items-center gap-2 font-medium">
                  <UIcon name="i-lucide-megaphone" class="size-4 shrink-0 text-primary" />
                  <span class="min-w-0 flex-1 truncate">{{ announcement.SUBJECT || t("Workbench.Announcement") }}</span>
                  <UIcon name="i-lucide-chevron-down" class="size-4 shrink-0 text-muted" />
                </summary>
                <p class="mt-2 whitespace-pre-wrap break-words text-muted">{{ announcement.CONTENT }}</p>
              </details>
              <div class="activity-grid grid items-start gap-3">
                <div class="grid min-w-0 gap-3">
                  <WorkspaceWorkbenchActivity v-if="allowed.tickets" />
                  <section class="workbench-section">
                    <div class="workbench-heading">
                      <UIcon name="i-lucide-history" class="size-4 text-muted" />
                      <h2 class="font-semibold">{{ t("Menu.RecentConnections") }}</h2>
                    </div>
                    <button
                      v-for="asset in recent"
                      :key="asset.id"
                      type="button"
                      class="workbench-row"
                      @click="connect(asset)"
                    >
                      <span class="grid size-6 shrink-0 place-items-center">
                        <AppAssetIcon v-bind="resolveAssetIcon(asset)" />
                      </span>
                      <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">{{ asset.name }}</span>
                        <span v-if="asset.address" class="block truncate font-ui-mono text-xs text-muted">
                          {{ asset.address }}
                        </span>
                      </span>
                      <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-muted" />
                    </button>
                    <div v-if="!recent.length" class="workbench-empty gap-3">
                      <UIcon name="i-lucide-monitor" class="size-7 text-dimmed" />
                      <span>{{ t("RecentConnections.Empty") }}</span>
                      <UButton
                        v-if="hasSearchableSection"
                        :label="t('Sidebar.SearchAssets')"
                        icon="i-lucide-search"
                        size="sm"
                        variant="soft"
                        @click="searchAssets"
                      />
                    </div>
                  </section>
                  <WorkspaceAccountHistory page="sessions" compact />
                  <WorkspaceAccountHistory page="logins" compact />
                </div>
                <div class="grid min-w-0 gap-3">
                  <WorkspaceWorkbenchAccount />
                </div>
              </div>
            </div>
          </template>
          <template #assetList>
            <LazyWorkspaceAssetList v-if="visitedAssets && allowed.assetList && scope" />
          </template>
        </UTabs>
        <LazyWorkspaceCredentials v-else-if="page === 'credentials' && scope" :key="scope" />
        <LazyWorkspaceAccountHistory
          v-else-if="(page === 'logins' || page === 'sessions') && scope"
          :key="scope"
          :page="page"
        />
        <LazyWorkspaceSecurity v-else-if="page === 'security' && scope" :key="scope" />
        <LazyWorkspaceSystemTools v-else-if="page === 'tools' && scope" :key="scope" />
      </div>
    </UTheme>
  </div>
</template>

<style>
.workbench {
  container-type: inline-size;
}
.workbench-content {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-width: 72rem;
  margin-inline: auto;
  padding: 0.75rem 1rem;
}
.workbench-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: var(--workspace-toolbar-height);
}
.workbench:not([data-workbench-page="home"]) .workbench-header {
  border-bottom: 1px solid var(--app-border);
  padding-bottom: 0.5rem;
}
.workbench-header h1 {
  font-size: calc(var(--app-ui-font-size) + 2px);
  line-height: 1.4;
}
.workbench .workbench-section {
  min-width: 0;
  border: 1px solid var(--app-border);
  background: var(--app-surface-panel);
  border-radius: var(--app-radius);
  padding: 0.75rem;
}
.workbench .workbench-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem;
  border-radius: var(--app-radius);
  text-align: start;
  cursor: pointer;
}
.workbench-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 1.75rem;
  margin-bottom: 0.5rem;
}
.workbench-heading h2 {
  font-weight: 600;
}
.workbench .workbench-row[aria-disabled="true"] {
  cursor: default;
}
.workbench .workbench-row:not([aria-disabled="true"]):hover {
  background: var(--app-hover-soft);
}
.workbench details[open] summary > :last-child {
  transform: rotate(180deg);
}
.workbench .workbench-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 94px;
  color: var(--app-muted);
}
.workbench .workbench-empty:has(button) {
  min-height: 9rem;
}
@container (max-width: 480px) {
  .workbench-content {
    padding: 0.5rem;
    gap: 0.5rem;
  }
}
@container (min-width: 700px) {
  .workbench .activity-grid {
    grid-template-columns: minmax(0, 3fr) minmax(20rem, 2fr);
  }
}
</style>
