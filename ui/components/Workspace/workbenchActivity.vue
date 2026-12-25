<script setup lang="ts">
import { apiRequest } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { jobHeaders, ticketPath } from "~/utils/workbenchRoutes";

interface Row {
  id: string;
  job?: { name?: string };
  job_template?: { name?: string };
  title?: string;
  org_id?: string;
  type?: { value?: string; label?: string };
  applicant?: { name?: string };
  rel_snapshot?: { applicant?: string };
  status?: { label?: string };
  state?: { label?: string };
  date_created?: string;
  is_finished?: boolean;
  is_success?: boolean;
}
const props = defineProps<{ kind: "jobs" | "tickets"; compact?: boolean; space?: string }>();
const { t, locale } = useI18n();
const { scope, openTask, allowed } = useWorkbench();
const user = useUserInfoStore();
const jobs = computed(() => props.kind === "jobs");
function detailPath(row: Row) {
  const id = encodeURIComponent(row.id);
  if (jobs.value) return `/jobs/executions/${id}?workspace=${props.space || "personal"}`;
  return ticketPath(row, row.org_id);
}
const rows = shallowRef<Row[]>([]);
const count = ref(0);
const loading = ref(false);
const failed = ref(false);
const refresh = ref(0);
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
  [scope, refresh, () => (jobs.value ? allowed.value.history : allowed.value.tickets && user.currentUser?.userId)],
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
        path: jobs.value ? "/api/v1/ops/job-executions/" : "/api/v1/tickets/tickets/",
        headers: jobs.value ? jobHeaders(props.space || "personal") : undefined,
        query: {
          limit: props.compact ? (jobs.value ? 4 : 5) : 20,
          order: "-date_created",
          ...(!jobs.value && { assignees__id: user.currentUser?.userId, state: "pending" })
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
      <UIcon :name="workbenchIcons[kind]" class="size-4 text-muted" />
      <h2>{{ jobs ? t("Workbench.RecentJobs") : t("Workbench.Pending") }}</h2>
      <UBadge v-if="!jobs && count" variant="soft" size="xs">{{ count }}</UBadge>
      <div class="ml-auto" />
      <UButton
        v-if="!jobs"
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('Jobs.Mine')"
        @click="openTask('/tickets/my-tickets')"
      />
      <UButton
        v-if="compact"
        size="xs"
        color="neutral"
        variant="ghost"
        :label="jobs ? t('Common.More') : t('Workbench.Tickets')"
        trailing-icon="i-lucide-chevron-right"
        @click="openTask(jobs ? '/jobs/executions?workspace=personal' : '/tickets/assigned-tickets')"
      />
      <UButton
        v-else
        size="xs"
        variant="ghost"
        color="neutral"
        :aria-label="t('Common.Refresh')"
        icon="i-lucide-refresh-cw"
        :loading="loading"
        @click="refresh++"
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
      <button v-for="row in rows" :key="row.id" type="button" class="workbench-row" @click="openTask(detailPath(row))">
        <span class="min-w-0 flex-1">
          <span class="block truncate">
            {{
              row.job?.name ||
              row.job_template?.name ||
              row.title ||
              (jobs ? t("Workbench.QuickRun") : t("Workbench.Tickets"))
            }}
          </span>
          <span v-if="!jobs" class="block truncate text-xs text-muted">
            {{ [row.rel_snapshot?.applicant || row.applicant?.name, row.type?.label].filter(Boolean).join(" · ") }}
          </span>
        </span>
        <span v-if="!jobs" class="truncate text-xs text-muted">{{ row.status?.label || row.state?.label }}</span>
        <template v-if="jobs">
          <span v-if="!row.is_finished" class="truncate text-xs text-muted">{{ t("Workbench.Running") }}</span>
          <span v-else-if="row.is_success" class="truncate text-xs text-success">{{ t("Workbench.Succeeded") }}</span>
          <span v-else class="truncate text-xs text-error">{{ t("Workbench.Failed") }}</span>
        </template>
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
