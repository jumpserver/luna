<script setup lang="ts">
import { apiRequest, getAssetDetailRequest } from "~/composables/useApiRequest";
import { transformAssetDetail } from "~/utils";
import { formatClientLoginTimestamp } from "~/utils/clientLoginPolicy";
interface Entry {
  id: string;
  datetime?: string;
  status?: { label: string };
  city?: string;
  ip?: string;
  type?: { label: string };
  asset?: string;
  asset_id?: string;
  account_id?: string;
  org_id?: string;
  remote_addr?: string;
  account?: string;
  protocol?: string;
  date_start?: string;
  date_end?: string;
}
const props = defineProps<{ page: "logins" | "sessions"; compact?: boolean }>();
const { t, locale } = useI18n();
const { showOverview, allowed, permissions, openLina, select, orgId, scope } = useWorkbench();
const { addErrorToast } = useErrorToast();
const bus = useEventBus();
const connecting = ref("");
async function connect(row: Entry) {
  const key = scope.value;
  if (!key || !row.asset_id || connecting.value || !allowed.value.assetList) return;
  const org = row.org_id || orgId.value;
  connecting.value = row.id;
  try {
    const detail = await getAssetDetailRequest(row.asset_id, org);
    if (key !== scope.value) return;
    if (detail.is_active === false) {
      addErrorToast({ title: t("AssetCard.Deactivated") });
      return;
    }
    const asset = transformAssetDetail(row.asset_id, detail);
    asset.org_id = org;
    const account = asset.permedAccounts?.find((item) => item.id === row.account_id);
    if (account && row.protocol && asset.permedProtocols?.some((item) => item.name === row.protocol)) {
      asset.savedConnection = {
        protocol: row.protocol,
        username: account.username,
        accountId: account.id,
        accountMode: "hosted"
      };
    }
    bus.emit("workspaceConnectAsset", asset);
  } catch (error) {
    if (key === scope.value) addErrorToast({ title: t("ConnectError.ConnectFailed"), error });
  } finally {
    connecting.value = "";
  }
}
const logins = computed(() => props.page === "logins");
const { page, limit, count, rows, failed, loading, refresh } = useWorkbenchList<Entry>(
  (query) =>
    apiRequest({
      method: "GET",
      path: logins.value ? "/api/v1/audits/my-login-logs/" : "/api/v1/terminal/my-sessions/",
      orgId: orgId.value,
      query
    }),
  undefined,
  props.compact ? 5 : undefined
);
if (props.compact) {
  watch(showOverview, (visible) => {
    if (visible) refresh();
  });
}
</script>
<template>
  <section v-if="compact" class="workbench-section">
    <div class="workbench-heading">
      <UIcon :name="workbenchIcons[props.page]" class="size-4 text-muted" />
      <h2>{{ logins ? t("AccountOverview.RecentLogin") : t("AccountOverview.RecentSession") }}</h2>
      <UButton
        class="ml-auto"
        variant="ghost"
        color="neutral"
        size="xs"
        :label="t('Common.More')"
        trailing-icon="i-lucide-chevron-right"
        @click="select(props.page)"
      />
    </div>
    <div v-if="loading" class="workbench-empty"><AppLoadingDots /></div>
    <div v-else-if="failed" class="workbench-empty">
      <UButton variant="ghost" icon="i-lucide-refresh-cw" :label="t('UserProfile.Retry')" @click="refresh" />
    </div>
    <div v-else-if="!rows.length" class="workbench-empty">{{ t("Common.NoData") }}</div>
    <ul v-else class="divide-y divide-default">
      <li v-for="row in rows" :key="row.id" class="flex items-center gap-2 py-1.5">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <button
              v-if="!logins && permissions.has('terminal.view_session')"
              type="button"
              class="truncate text-primary hover:underline"
              @click="openLina(`/terminal/sessions/${encodeURIComponent(row.id)}`)"
            >
              {{ row.asset }}
            </button>
            <span v-else class="truncate">{{ logins ? row.city || "—" : row.asset }}</span>
            <span v-if="logins" class="truncate font-ui-mono text-xs text-muted">{{ row.ip }}</span>
            <span v-else class="truncate text-xs text-muted">
              {{ [row.account, row.protocol].filter(Boolean).join(" · ") }}
            </span>
          </div>
          <p class="truncate text-xs text-muted">
            {{
              [
                logins ? row.type?.label : row.remote_addr,
                formatClientLoginTimestamp(logins ? row.datetime : row.date_start, locale)
              ]
                .filter(Boolean)
                .join(" · ")
            }}
          </p>
        </div>
        <span v-if="logins" class="text-xs text-muted">{{ row.status?.label }}</span>
        <UButton
          v-else-if="allowed.assetList && row.asset_id"
          size="xs"
          variant="ghost"
          :label="t('Common.Connect')"
          :loading="connecting === row.id"
          :disabled="!!connecting"
          @click="connect(row)"
        />
      </li>
    </ul>
  </section>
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
      <span class="text-sm text-muted">{{ t("Workbench.Total", { count }) }}</span>
    </template>
    <table v-if="logins" class="workbench-table">
      <thead>
        <tr>
          <th>{{ t("UserProfile.ClientLoginStartedAt") }}</th>
          <th>{{ t("RightPanel.OnlineUserSourceIp") }}</th>
          <th>{{ t("Workbench.Location") }}</th>
          <th>{{ t("AssetCard.Type") }}</th>
          <th>{{ t("AssetCard.Status") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>{{ row.datetime }}</td>
          <td class="font-ui-mono">{{ row.ip }}</td>
          <td>{{ row.city || "—" }}</td>
          <td>{{ row.type?.label }}</td>
          <td>{{ row.status?.label }}</td>
        </tr>
      </tbody>
    </table>
    <table v-else class="workbench-table">
      <thead>
        <tr>
          <th>{{ t("AssetCard.AssetName") }}</th>
          <th>{{ t("RightPanel.SessionAccount") }}</th>
          <th>{{ t("AssetCard.Protocol") }}</th>
          <th>{{ t("Transcode.MetaDateStart") }}</th>
          <th>{{ t("Transcode.MetaDateEnd") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>{{ row.asset }}</td>
          <td>{{ row.account }}</td>
          <td>{{ row.protocol }}</td>
          <td>{{ row.date_start }}</td>
          <td>{{ row.date_end || "—" }}</td>
        </tr>
      </tbody>
    </table>
  </WorkspacePagedList>
</template>
