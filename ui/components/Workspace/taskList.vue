<script setup lang="ts">
import type { TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { taskSection, ticketPath } from "~/utils/workbenchRoutes";
interface Row {
  id: string;
  title?: string;
  my_tasks?: string[];
  type?: { value?: string; label?: string };
  state?: { label?: string };
  applicant?: { name?: string };
  org_id?: string;
  date_created?: string;
  date_updated?: string;
}
const props = defineProps<{ task: TaskTarget }>();
const emit = defineEmits<{ expand: [target: TaskTarget] }>();
const { t } = useI18n();
const { openTask, orgId } = useWorkbench();
const user = useUserInfoStore();
const section = taskSection(props.task.path);
const url = new URL(props.task.path, "https://luna.invalid");
const tabs = computed(() => [
  { value: "pending", label: t("TicketCenter.Pending") },
  { value: "mine", label: t("TicketCenter.Mine") },
  { value: "processed", label: t("TicketCenter.Processed") },
  { value: "cc", label: t("TicketCenter.Copied") }
]);
const requested = url.searchParams.get("tab") || (section === "my-tickets" ? "mine" : section);
const filter = ref(tabs.value.find((item) => item.value === requested)?.value || tabs.value[0]?.value || "");
const organization = orgId.value;
const { search, page, limit, count, rows, loading, failed, refresh } = useWorkbenchList<Row>((params) => {
  const id = user.currentUser?.userId;
  if (!filter.value || !id) return Promise.resolve({ count: 0, results: [] });
  const filters: Record<string, Record<string, unknown>> = {
    pending: { assignees__id: id, state: "pending" },
    mine: { applicant: id },
    processed: { processed_by: id },
    cc: { cc_users__id: id }
  };
  return apiRequest({
    method: "GET",
    path: "/api/v1/tickets/tickets/",
    orgId: organization,
    query: { ...params, ...filters[filter.value], order: "-date_created" }
  });
}, filter);
const { activeTab } = useWorkspaceTabs();
watch(
  () => activeTab.value?.task === props.task,
  (active) => {
    if (active) refresh();
  }
);
const review = shallowRef<Row>();
</script>
<template>
  <div class="flex flex-wrap gap-1">
    <UButton
      v-for="item in tabs"
      :key="item.value"
      :label="item.label"
      :color="filter === item.value ? 'primary' : 'neutral'"
      :variant="filter === item.value ? 'soft' : 'ghost'"
      @click="filter = item.value"
    />
  </div>
  <WorkspacePagedList
    v-model:page="page"
    :loading="loading"
    :failed="failed"
    :limit="limit"
    :count="count"
    :empty="!rows.length"
    @refresh="refresh"
  >
    <template #actions>
      <UInput
        v-model="search"
        class="min-w-32 max-w-sm flex-1"
        icon="i-lucide-search"
        :aria-label="t('TicketCenter.Search')"
        :placeholder="t('TicketCenter.Search')"
      />
      <UButton
        icon="i-lucide-plus"
        :label="t('TicketCenter.OpenTicket')"
        @click="emit('expand', { path: '/tickets/my-tickets?create=1' })"
      />
    </template>
    <table class="workbench-table">
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>
            <button
              type="button"
              class="block max-w-80 cursor-pointer truncate text-left font-medium text-primary hover:underline"
              @click="openTask(ticketPath(row, row.org_id))"
            >
              {{ row.title || row.id }}
            </button>
          </td>
          <td>{{ row.applicant?.name }}</td>
          <td class="max-w-48 truncate text-muted">
            {{ row.state?.label || row.type?.label }}
          </td>
          <td class="text-xs text-muted">{{ row.date_updated || row.date_created }}</td>
          <td>
            <div class="flex justify-end gap-1">
              <UButton
                v-if="row.my_tasks?.length"
                size="xs"
                variant="soft"
                :label="t('TicketCenter.Approval')"
                @click="review = row"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-chevron-right"
                :aria-label="t('TicketCenter.Detail')"
                @click="openTask(ticketPath(row, row.org_id))"
              />
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </WorkspacePagedList>
  <WorkspaceTicketReview
    v-if="review"
    :id="review.id"
    :org-id="review.org_id"
    @close="
      review = undefined;
      refresh();
    "
  />
</template>
