<script setup lang="ts">
import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { jobHeaders, spaceAllows, taskSection, ticketPath } from "~/utils/workbenchRoutes";
interface Row {
  id: string;
  title?: string;
  my_tasks?: string[];
  name?: string;
  job?: { name?: string };
  job_template?: { name?: string };
  type?: { value?: string; label?: string };
  module?: { label?: string };
  state?: { label?: string };
  applicant?: { name?: string };
  org_id?: string;
  date_created?: string;
  date_updated?: string;
  has_unpublished_changes?: boolean;
  is_finished?: boolean;
  is_success?: boolean;
  job_type?: string;
  comment?: string;
}
const props = defineProps<{ task: TaskTarget; space?: JobSpace }>();
const emit = defineEmits<{ expand: [target: TaskTarget] }>();
const { t } = useI18n();
const { permissions, openTask, scope, orgId } = useWorkbench();
const user = useUserInfoStore();
const section = taskSection(props.task.path);
const ticket = !props.task.space;
const url = new URL(props.task.path, "https://luna.invalid");
const entries = computed<[string, string, string][]>(() =>
  ticket
    ? [
        ["pending", t("Jobs.Pending"), ""],
        ["mine", t("Jobs.Mine"), ""],
        ["processed", t("Jobs.Processed"), ""],
        ["cc", t("Jobs.Copied"), ""]
      ]
    : ["scripts", "projects"].includes(section)
      ? [
          ["scripts", t("Jobs.Script"), "script"],
          ["projects", t("Jobs.Playbook"), "project"]
        ]
      : ["inventories", "variable-sets", "credentials"].includes(section)
        ? [
            ["inventories", t("Jobs.Inventory"), "inventory"],
            ["variable-sets", t("Jobs.Variables"), "variableset"],
            ["credentials", t("Jobs.Credentials"), "credential"]
          ]
        : section === "executions"
          ? [["executions", t("Jobs.History"), "jobexecution"]]
          : [["job-templates", t("Jobs.Manage"), "jobtemplate"]]
);
const tabs = computed(() =>
  entries.value
    .filter(([, , model]) => ticket || permissions.value.has(`ops.view_${model}`))
    .map(([value, label, model]) => ({ value, label, model }))
);
const requested = url.searchParams.get("tab") || (section === "my-tickets" ? "mine" : section);
const filter = ref(tabs.value.find((item) => item.value === requested)?.value || tabs.value[0]?.value || "");
const history = section === "executions";
const current = computed(() => tabs.value.find((item) => item.value === filter.value));
const editable = computed(() => !ticket && !history && props.space && spaceAllows(props.space, "edit"));
const canRun = computed(
  () =>
    filter.value === "job-templates" &&
    props.space &&
    spaceAllows(props.space, "run") &&
    !user.currentUser?.org?.is_root &&
    permissions.value.has("ops.add_jobexecution")
);
const organization = orgId.value;
const headers = props.task.space ? jobHeaders(props.task.space) : undefined;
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
    path: ticket ? "/api/v1/tickets/tickets/" : `/api/v1/ops/${history ? "job-executions" : filter.value}/`,
    orgId: organization,
    headers,
    query: { ...params, ...(ticket ? filters[filter.value] : {}), order: "-date_created" }
  });
}, filter);
const { activeTab } = useWorkspaceTabs();
watch(
  () => activeTab.value?.task === props.task,
  (active) => {
    if (active) refresh();
  }
);
function detail(row: Row) {
  return ticket ? ticketPath(row, row.org_id) : `/jobs/${filter.value}/${encodeURIComponent(row.id)}`;
}
function status(row: Row) {
  if (history)
    return t(!row.is_finished ? "Workbench.Running" : row.is_success ? "Workbench.Succeeded" : "Workbench.Failed");
  return row.state?.label || row.type?.label || row.module?.label || row.comment;
}
const review = shallowRef<Row>();
const run = shallowRef<Row>();
const busy = ref(false);
const { addErrorToast } = useErrorToast();
async function execute() {
  if (!run.value || busy.value || !canRun.value) return;
  const key = scope.value;
  const job = run.value.id;
  busy.value = true;
  try {
    const data = await apiRequest<{ parameters?: unknown[] }>({
      method: "GET",
      path: "/api/v1/ops/variables/form-data/",
      orgId: organization,
      headers,
      query: { job }
    });
    if (!key || scope.value !== key || run.value?.id !== job) return;
    if (data.parameters?.length) {
      run.value = undefined;
      emit("expand", { ...props.task, path: `/jobs/job-templates?parameters=${encodeURIComponent(job)}` });
      return;
    }
    const result = await apiRequest<{ task_id: string }>({
      method: "POST",
      path: "/api/v1/ops/job-executions/",
      orgId: organization,
      headers,
      body: { job, parameters: {} }
    });
    run.value = undefined;
    if (scope.value === key) await openTask(`/jobs/executions/${result.task_id}?workspace=${props.task.space}`);
  } catch (error) {
    if (scope.value === key) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    busy.value = false;
  }
}
onBeforeUnmount(() => {
  run.value = undefined;
});
</script>
<template>
  <div v-if="tabs.length > 1" class="flex flex-wrap gap-1">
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
        :aria-label="t('Jobs.Search')"
        :placeholder="t('Jobs.Search')"
      />
      <UButton
        v-if="ticket"
        icon="i-lucide-plus"
        :label="t('Jobs.OpenTicket')"
        @click="emit('expand', { path: '/tickets/my-tickets?create=1' })"
      />
      <UButton
        v-else-if="editable && permissions.has(`ops.add_${current?.model}`)"
        icon="i-lucide-plus"
        :label="t('Workbench.Create')"
        @click="openTask(`/jobs/${filter}/create`)"
      />
    </template>
    <table class="workbench-table">
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>
            <button
              type="button"
              class="block max-w-80 cursor-pointer truncate text-left font-medium text-primary hover:underline"
              @click="openTask(detail(row))"
            >
              {{ row.title || row.name || row.job?.name || row.job_template?.name || row.job_type || row.id }}
            </button>
          </td>
          <td v-if="ticket">{{ row.applicant?.name }}</td>
          <td class="max-w-48 truncate text-muted">
            {{ status(row) }}
            <UBadge
              v-if="filter === 'job-templates' && row.has_unpublished_changes"
              class="ml-1"
              color="warning"
              variant="subtle"
              :label="t('Jobs.Unpublished')"
            />
          </td>
          <td class="text-xs text-muted">{{ row.date_updated || row.date_created }}</td>
          <td>
            <div class="flex justify-end gap-1">
              <UButton
                v-if="ticket && row.my_tasks?.length"
                size="xs"
                variant="soft"
                :label="t('Jobs.Approval')"
                @click="review = row"
              />
              <UButton
                v-if="
                  editable &&
                  (filter === 'scripts' || filter === 'projects') &&
                  permissions.has('ops.view_jobtemplate') &&
                  permissions.has('ops.add_jobtemplate')
                "
                size="xs"
                variant="soft"
                icon="i-lucide-plus"
                :label="t('Jobs.CreateJob')"
                @click="
                  openTask(
                    `/jobs/job-templates/create?${filter === 'scripts' ? 'script' : 'project'}=${encodeURIComponent(row.id)}`
                  )
                "
              />
              <UButton
                v-if="canRun"
                size="xs"
                icon="i-lucide-play"
                variant="soft"
                :label="t('Jobs.Run')"
                @click="run = row"
              />
              <UButton
                v-if="editable && permissions.has(`ops.change_${current?.model}`)"
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-pencil"
                :aria-label="t('Jobs.Edit')"
                @click="openTask(`${detail(row)}/update`)"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-chevron-right"
                :aria-label="t('Jobs.Detail')"
                @click="openTask(detail(row))"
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
  <UModal
    :open="!!run"
    :title="t('Jobs.Run')"
    :description="run?.name"
    :dismissible="!busy"
    @update:open="!$event && (run = undefined)"
  >
    <template #footer>
      <UButton
        :label="t('Common.Cancel')"
        :disabled="busy"
        color="neutral"
        variant="outline"
        @click="run = undefined"
      />
      <UButton :label="t('Jobs.Run')" :loading="busy" @click="execute" />
    </template>
  </UModal>
</template>
