<script setup lang="ts">
import type { AssetDetail, AssetItem } from "~/types";
import { getAuthorizedAssets } from "~/composables/useApiRequest";
import { BATCH_CONNECTION_LIMIT } from "~/composables/useAssetTree";
import { transformAssetDetail } from "~/utils";
const { t } = useI18n();
const { allowed, select, openTask } = useWorkbench();
const bus = useEventBus();
const toast = useToast();
const resolveAssetIcon = useAssetIcon();
const protocol = ref("all");
const protocols = computed(() => [
  { value: "all", label: t("Common.All") },
  ...["ssh", "rdp", "vnc", "sftp", "mysql", "postgresql", "https"].map((value) => ({
    value,
    label: value.toUpperCase()
  }))
]);
const { search, page, limit, count, rows, loading, failed, refresh } = useWorkbenchList(async (params) => {
  const result = await getAuthorizedAssets({
    ...params,
    fields: "id,name,address,platform,category,type,org_id,icon_url,is_active",
    ...(protocol.value !== "all" ? { protocols: protocol.value } : {})
  });
  return {
    count: result.count,
    results: result.results.map((record) => {
      const detail = record as AssetDetail;
      return {
        ...transformAssetDetail(String(record.id), detail),
        org_id: detail.org_id,
        isActive: detail.is_active !== false
      };
    })
  };
}, protocol);
const selected = shallowRef(new Map<string, AssetItem>());
const { toggle, savedFolderId, pendingFolderId } = useBatchFavorites(selected);
const { flatFavoriteFolders, loadFavoriteFolders } = useFlatFavoriteMenu();
const folders = computed(() => [
  { label: t("Menu.Favorite"), icon: "i-lucide-star", onSelect: () => toggle(null) },
  ...flatFavoriteFolders.value.map((folder) => ({
    label: folder.name,
    icon: "i-lucide-folder",
    onSelect: () => toggle(folder.id)
  }))
]);
const all = computed(() => rows.value.length > 0 && rows.value.every((item) => selected.value.has(item.id)));
function check(items: AssetItem[], value: boolean) {
  const next = new Map(selected.value);
  for (const item of items) {
    if (value) next.set(item.id, item);
    else next.delete(item.id);
  }
  selected.value = next;
}
watch([search, protocol], () => {
  selected.value = new Map();
});
bus.on("assetRenamed", refresh);
function connectSelected() {
  const items = [...selected.value.values()];
  if (items.length > BATCH_CONNECTION_LIMIT) {
    toast.add({ title: t("Tree.BatchConnectionLimit", { limit: BATCH_CONNECTION_LIMIT }), color: "warning" });
    return;
  }
  if (items.length) bus.emit("workspaceBatchConnect", items);
}
</script>
<template>
  <WorkspacePagedList
    v-model:page="page"
    :limit="limit"
    :count="count"
    :failed="failed"
    :loading="loading"
    :empty="!rows.length"
    @refresh="
      selected = new Map();
      refresh();
    "
  >
    <template #actions>
      <UInput
        v-model="search"
        class="min-w-32 max-w-sm flex-1"
        icon="i-lucide-search"
        :placeholder="t('Sidebar.SearchAssets')"
        :aria-label="t('Sidebar.SearchAssets')"
      />
      <USelect
        v-model="protocol"
        :items="protocols"
        :aria-label="t('AssetCard.Protocol')"
        class="w-32"
        icon="i-lucide-network"
      />
      <UButton
        v-if="allowed.credentials"
        color="neutral"
        variant="outline"
        icon="i-lucide-key-round"
        :label="t('Account.PersonalCredential')"
        @click="select('credentials')"
      />
      <div v-if="selected.size" class="order-last flex w-full flex-wrap items-center gap-2">
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          :label="t('Workbench.Selected', { count: selected.size })"
          @click="selected = new Map()"
        />
        <UButton
          size="sm"
          :label="t('Tree.OpenMultiple')"
          :disabled="[...selected.values()].some((item) => !item.isActive)"
          @click="connectSelected"
        />
        <UButton
          v-if="allowed.quick"
          size="sm"
          variant="outline"
          icon="i-lucide-square-terminal"
          :label="t('Workbench.QuickRun')"
          @click="openTask('/jobs/quick-job?workspace=personal', [...selected.values()])"
        />
        <UFieldGroup>
          <UButton
            color="neutral"
            variant="outline"
            :icon="savedFolderId === null ? 'i-lucide-star-off' : 'i-lucide-star'"
            :label="savedFolderId === null ? t('ContextMenu.Unfavorite') : t('ContextMenu.Favorite')"
            :loading="pendingFolderId !== undefined"
            @click="toggle(null)"
          />
          <UDropdownMenu :items="folders" @update:open="$event && loadFavoriteFolders()">
            <UButton color="neutral" variant="outline" icon="i-lucide-chevron-down" :aria-label="t('Menu.Favorite')" />
          </UDropdownMenu>
        </UFieldGroup>
      </div>
    </template>
    <table class="workbench-table">
      <thead>
        <tr>
          <th class="w-8">
            <UCheckbox
              :aria-label="t('Common.SelectAll')"
              :model-value="all"
              @update:model-value="check(rows, $event === true)"
            />
          </th>
          <th>{{ t("AssetCard.AssetName") }} · {{ count }}</th>
          <th>{{ t("AssetCard.Address") }}</th>
          <th>{{ t("AssetCard.Platform") }}</th>
          <th>{{ t("Common.Actions") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in rows" :key="item.id">
          <td>
            <UCheckbox
              :aria-label="item.name"
              :model-value="selected.has(item.id)"
              @update:model-value="check([item], $event === true)"
            />
          </td>
          <td>
            <button
              class="flex max-w-60 cursor-pointer items-center gap-2 hover:text-primary"
              type="button"
              @click="bus.emit('workspaceAssetDetails', item)"
            >
              <AppAssetIcon v-bind="resolveAssetIcon(item)" />
              <span class="truncate">{{ item.name }}</span>
            </button>
          </td>
          <td class="font-ui-mono text-xs">{{ item.address }}</td>
          <td>{{ item.platform }}</td>
          <td class="w-24">
            <UButton
              size="xs"
              variant="ghost"
              :disabled="!item.isActive"
              :label="item.isActive ? t('Common.Connect') : t('AssetCard.Deactivated')"
              @click="bus.emit('workspaceConnectAsset', item)"
            />
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-info"
              :aria-label="t('AssetCard.Details')"
              @click="bus.emit('workspaceAssetDetails', item)"
            />
          </td>
        </tr>
      </tbody>
    </table>
  </WorkspacePagedList>
</template>
