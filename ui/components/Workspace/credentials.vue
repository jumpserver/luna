<script setup lang="ts">
import type { PersonalAssetCredential } from "~/types";
import {
  apiRequest,
  getAssetDetailRequest,
  getPersonalAssetCredential,
  invalidatePersonalAssetCredentialCache
} from "~/composables/useApiRequest";
import { resolvePersonalCredentialConnection } from "~/composables/useSessionWindowConnect";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { transformAssetDetail } from "~/utils";
import { credentialField, personalCredentialPath } from "~/utils/personalCredential";

defineProps<{ compact?: boolean }>();
const { t } = useI18n();
const { scope, openLina, select } = useWorkbench();
const { openSession } = useWorkspaceTabs();
const { confirmConnection } = useAssetConnection();
const { addErrorToast } = useErrorToast();
const toast = useToast();
const user = useUserInfoStore();
const orgId = user.orgId;
const key = scope.value;
const editor = shallowRef<PersonalAssetCredential | null>();
const deleting = shallowRef<PersonalAssetCredential>();
const busy = ref("");
let mounted = true;
const valid = () => mounted && key === scope.value;
onBeforeUnmount(() => {
  mounted = false;
});
const { search, page, count, limit, rows, loading, failed, refresh } = useWorkbenchList<PersonalAssetCredential>(
  (query) => apiRequest({ method: "GET", path: personalCredentialPath, orgId, query })
);
useEventBus().on("personalCredentialsChanged", (org) => {
  if (valid() && org === orgId) refresh();
});
async function run(row: PersonalAssetCredential, action: "test" | "delete" | "connect") {
  if (busy.value || !valid()) return;
  busy.value = row.id;
  try {
    const path = `${personalCredentialPath}${encodeURIComponent(row.id)}/`;
    if (action === "delete") {
      await apiRequest({ method: "DELETE", path, orgId });
      invalidatePersonalAssetCredentialCache({ assetId: row.asset.id, orgId });
      deleting.value = undefined;
    } else if (action === "test") {
      await apiRequest({ method: "POST", path: `${path}test/`, orgId });
      if (valid()) toast.add({ title: t("Workbench.TestQueued"), color: "success" });
    } else {
      const [detail, current] = await Promise.all([
        getAssetDetailRequest(row.asset.id, orgId),
        getPersonalAssetCredential(row.id, orgId)
      ]);
      if (!valid()) return;
      const asset = { ...transformAssetDetail(row.asset.id, detail), org_id: orgId };
      const params = resolvePersonalCredentialConnection(asset, current, t);
      const { protocol } = params;
      const preferred = user.getConnectionPreferenceForAsset(asset.id);
      const saved = user.getConnectionInfoForAsset(asset.id);
      const preference =
        preferred?.protocol === protocol ? preferred : saved?.protocol === protocol ? saved : undefined;
      const connectMethod = preference?.connectMethod || "";
      const pane = openSession(asset, { protocol, account: current.username, connectMethod });
      await confirmConnection(asset, {
        ...params,
        connectMethod,
        connectOptions: preference?.connectOptions || {},
        tabId: pane.id
      });
      return;
    }
    if (valid() && action === "test") refresh();
  } catch (error) {
    if (valid()) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    busy.value = "";
  }
}
</script>
<template>
  <div v-if="compact" class="flex h-full flex-col gap-1 px-2 pt-1 pb-1.5">
    <div class="flex items-center gap-1">
      <SideBarSearchInput v-model="search" class="min-w-0 flex-1" :placeholder="t('Operation.Search')" />
      <SideBarPanelRefreshButton :loading="loading" @click="refresh" />
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <SideBarPanelLoading v-if="loading" />
      <div v-else-if="failed || !rows.length" class="grid h-full place-items-center text-xs text-muted">
        <UButton v-if="failed" color="neutral" variant="ghost" :label="t('UserProfile.Retry')" @click="refresh" />
        <span v-else>{{ t("Common.NoData") }}</span>
      </div>
      <button
        v-for="row in rows"
        :key="row.id"
        type="button"
        class="sidebar-row flex w-full cursor-pointer items-center gap-2 px-1 py-1 text-left disabled:cursor-default disabled:opacity-50"
        :disabled="!!busy || !row.has_secret || !row.is_active"
        :title="[row.asset.address, row.username, credentialField(row.protocol)].join(' · ')"
        @click="run(row, 'connect')"
      >
        <UIcon
          :name="busy === row.id ? 'i-lucide-loader-circle' : 'i-lucide-key-round'"
          class="sidebar-icon"
          :class="{ 'animate-spin': busy === row.id }"
        />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm">{{ row.asset.name }}</span>
          <span class="block truncate text-xs text-muted">
            {{ row.username }} · {{ credentialField(row.protocol).toUpperCase() }}
          </span>
        </span>
        <UIcon name="i-lucide-plug-zap" class="sidebar-icon-sm" :aria-label="t('Common.Connect')" />
      </button>
    </div>
    <div class="flex items-center gap-1">
      <UButton
        class="min-w-0 flex-1"
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-lucide-list"
        :label="t('Workbench.ManageCredentials')"
        @click="select('credentials')"
      />
      <template v-if="count > limit">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevron-left"
          :aria-label="t('Chen.PreviousPage')"
          :disabled="page <= 1"
          @click="page--"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevron-right"
          :aria-label="t('Chen.NextPage')"
          :disabled="page * limit >= count"
          @click="page++"
        />
      </template>
    </div>
  </div>
  <WorkspacePagedList
    v-else
    v-model:page="page"
    :limit="limit"
    :count="count"
    :loading="loading"
    :failed="failed"
    :empty="!rows.length"
    @refresh="refresh"
  >
    <template #actions>
      <UInput
        v-model="search"
        icon="i-lucide-search"
        :placeholder="t('Operation.Search')"
        :aria-label="t('Operation.Search')"
        class="min-w-36 max-w-sm flex-1"
      />
      <UButton icon="i-lucide-plus" :label="t('Workbench.Create')" @click="editor = null" />
      <UButton
        color="neutral"
        variant="ghost"
        trailing-icon="i-lucide-arrow-up-right"
        :label="t('Common.More')"
        @click="openLina('/workbench/assets/personal-credentials')"
      />
    </template>
    <table class="workbench-table">
      <thead>
        <tr>
          <th>{{ t("AssetCard.AssetName") }}</th>
          <th>{{ t("Account.Username") }}</th>
          <th>{{ t("AssetCard.Protocol") }}</th>
          <th>{{ t("Account.CredentialType") }}</th>
          <th>{{ t("AssetCard.Connectivity") }}</th>
          <th>{{ t("Common.Actions") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>
            <div class="max-w-52 truncate">{{ row.asset.name }}</div>
            <div class="text-xs text-muted">{{ row.asset.address }}</div>
          </td>
          <td>
            <div class="max-w-40 truncate">{{ row.username }}</div>
            <div v-if="!row.is_active" class="text-xs text-muted">{{ t("Shortcuts.Disabled") }}</div>
          </td>
          <td>{{ credentialField(row.protocol).toUpperCase() }}</td>
          <td>{{ typeof row.secret_type === "string" ? row.secret_type : row.secret_type.label }}</td>
          <td>{{ row.connectivity?.label || "—" }}</td>
          <td>
            <div class="flex items-center gap-1">
              <UButton
                size="xs"
                variant="ghost"
                :label="t('Common.Connect')"
                :loading="busy === row.id"
                :disabled="!!busy || !row.has_secret || !row.is_active"
                @click="run(row, 'connect')"
              />
              <UTooltip :text="t('Workbench.Test')">
                <UButton
                  size="xs"
                  variant="ghost"
                  color="neutral"
                  icon="i-lucide-activity"
                  :aria-label="t('Workbench.Test')"
                  :disabled="!!busy || !row.has_secret || !row.is_active"
                  @click="run(row, 'test')"
                />
              </UTooltip>
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-pencil"
                :aria-label="t('ContextMenu.Edit')"
                :disabled="!!busy"
                @click="editor = row"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="error"
                icon="i-lucide-trash-2"
                :aria-label="t('Common.Delete')"
                :disabled="!!busy"
                @click="deleting = row"
              />
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </WorkspacePagedList>
  <WorkspaceCredentialEditor
    v-if="editor !== undefined"
    :current="editor || undefined"
    @close="editor = undefined"
    @saved="editor = undefined"
  />
  <UModal
    v-if="deleting"
    open
    :dismissible="!busy"
    :close="!busy"
    :title="t('Workbench.DeleteCredential', { name: `${deleting.username} @ ${deleting.asset.name}` })"
    @update:open="!$event && (deleting = undefined)"
  >
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          variant="ghost"
          color="neutral"
          :disabled="!!busy"
          :label="t('Common.Cancel')"
          @click="deleting = undefined"
        />
        <UButton color="error" :loading="!!busy" :label="t('Common.Delete')" @click="run(deleting, 'delete')" />
      </div>
    </template>
  </UModal>
</template>
