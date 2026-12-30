<script setup lang="ts">
import { apiRequest } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { ticketPath } from "~/utils/workbenchRoutes";

interface Row {
  id: string;
  title?: string;
  org_id?: string;
  type?: { value?: string; label?: string };
  applicant?: { name?: string };
  rel_snapshot?: { applicant?: string };
  status?: { label?: string };
  state?: { label?: string };
  date_created?: string;
}
const { t, locale } = useI18n();
const { scope, openTask, allowed, showOverview } = useWorkbench();
const user = useUserInfoStore();
const rows = shallowRef<Row[]>([]);
const count = ref(0);
const loading = ref(false);
const failed = ref(false);
const refresh = ref(0);
watch(showOverview, (visible) => {
  if (visible) refresh.value++;
});
const date = computed(
  () =>
    new Intl.DateTimeFormat(locale.value.replace("_", "-"), {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    })
);
watch(
  [scope, refresh, () => allowed.value.tickets && user.currentUser?.userId],
  async ([key, , access], _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    rows.value = [];
    count.value = 0;
    if (!key || !access) return;
    loading.value = true;
    failed.value = false;
    try {
      const result = await apiRequest<{ count?: number; results: Row[] }>({
        method: "GET",
        orgId: user.orgId,
        path: "/api/v1/tickets/tickets/",
        query: {
          limit: 5,
          order: "-date_created",
          assignees__id: user.currentUser?.userId,
          state: "pending"
        }
      });
      if (stale) return;
      rows.value = result.results || [];
      count.value = result.count ?? rows.value.length;
    } catch {
      if (!stale) failed.value = true;
    } finally {
      if (!stale) loading.value = false;
    }
  },
  { immediate: true }
);
</script>

<template>
  <section class="workbench-section">
    <div class="workbench-heading flex-wrap">
      <UIcon :name="workbenchIcons.tickets" class="size-4 text-muted" />
      <h2>{{ t("Workbench.Pending") }}</h2>
      <UBadge v-if="count" variant="soft" size="xs">{{ count }}</UBadge>
      <div class="ml-auto" />
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('TicketCenter.Mine')"
        @click="openTask('/tickets/my-tickets')"
      />
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('Workbench.Tickets')"
        trailing-icon="i-lucide-chevron-right"
        @click="openTask('/tickets/assigned-tickets')"
      />
    </div>
    <div v-if="loading" class="grid min-h-24 place-items-center"><AppLoadingDots /></div>
    <div v-else-if="failed" class="grid min-h-24 place-items-center">
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-refresh-cw"
        :label="t('Replay.Reload')"
        @click="refresh++"
      />
    </div>
    <p v-else-if="!rows.length" class="workbench-empty">{{ t("Common.NoData") }}</p>
    <template v-else>
      <button
        v-for="row in rows"
        :key="row.id"
        type="button"
        class="workbench-row"
        @click="openTask(ticketPath(row, row.org_id))"
      >
        <span class="min-w-0 flex-1">
          <span class="block truncate">
            {{ row.title || t("Workbench.Tickets") }}
          </span>
          <span class="block truncate text-xs text-muted">
            {{ [row.rel_snapshot?.applicant || row.applicant?.name, row.type?.label].filter(Boolean).join(" · ") }}
          </span>
        </span>
        <span class="truncate text-xs text-muted">{{ row.status?.label || row.state?.label }}</span>
        <span
          v-if="row.date_created && Number.isFinite(Date.parse(row.date_created))"
          class="shrink-0 text-xs text-muted"
        >
          {{ date.format(new Date(row.date_created)) }}
        </span>
        <UIcon name="i-lucide-arrow-up-right" class="size-3.5 shrink-0 text-muted" />
      </button>
    </template>
  </section>
</template>
