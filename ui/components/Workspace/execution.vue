<script setup lang="ts">
import type { TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import { jobHeaders } from "~/utils/workbenchRoutes";
interface Status {
  status: { label: string };
  is_finished: boolean;
  is_success: boolean;
  time_cost?: number;
  summary?: unknown;
}
const props = defineProps<{ task: TaskTarget; id: string }>();
const { currentTask, scope, openTask, orgId } = useWorkbench();
const { t } = useI18n();
const organization = orgId.value;
const headers = jobHeaders(props.task.space!);
const status = shallowRef<Status>();
const output = ref("");
const failed = ref(false);
const retry = ref(0);
const stopping = ref(false);
const confirm = ref(false);
const { addErrorToast } = useErrorToast();
watch(
  [() => currentTask.value === props.task, scope, retry],
  ([active, key], _, onCleanup) => {
    if (!active || !key) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => {
      stale = true;
      clearTimeout(timer);
    });
    async function poll() {
      try {
        const data = await apiRequest<Status>({
          method: "GET",
          path: `/api/v1/ops/job-execution/task-detail/${props.id}/`,
          orgId: organization,
          headers
        });
        if (stale) return;
        status.value = data;
        failed.value = false;
        if (!data.is_finished) {
          timer = setTimeout(poll, 3000);
          return;
        }
        const result = await apiRequest<{ result: unknown }>({
          method: "GET",
          path: `/api/v1/ops/job-execution/result/${props.id}/`,
          orgId: organization,
          headers
        });
        if (stale) return;
        output.value =
          typeof result.result === "string"
            ? result.result
            : JSON.stringify(result.result ?? data.summary ?? {}, null, 2);
      } catch {
        if (!stale) failed.value = true;
      }
    }
    void poll();
  },
  { immediate: true }
);
async function stop() {
  if (stopping.value || status.value?.is_finished) return;
  stopping.value = true;
  try {
    await apiRequest({
      method: "POST",
      path: "/api/v1/ops/job-executions/stop/",
      orgId: organization,
      headers,
      body: { task_id: props.id }
    });
    retry.value++;
    confirm.value = false;
  } catch (error) {
    addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    stopping.value = false;
  }
}
</script>
<template>
  <section class="workbench-section">
    <div class="flex flex-wrap items-center gap-3">
      <UIcon name="i-lucide-terminal" class="size-4 text-muted" />
      <h2 class="font-medium">{{ t("Jobs.Result") }}</h2>
      <UBadge
        v-if="status"
        variant="subtle"
        :color="status.is_finished ? (status.is_success ? 'success' : 'error') : 'primary'"
      >
        {{ status.status?.label }}
      </UBadge>
      <UButton
        v-if="status && !status.is_finished"
        class="ml-auto"
        color="error"
        variant="outline"
        :label="t('Jobs.Stop')"
        @click="confirm = true"
      />
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-history"
        :label="t('Jobs.History')"
        @click="openTask('/jobs/executions')"
      />
    </div>
    <div v-if="failed" class="workbench-empty"><UButton :label="t('UserProfile.Retry')" @click="retry++" /></div>
    <pre
      v-else-if="output"
      class="mt-3 overflow-auto whitespace-pre-wrap break-words rounded-md bg-(--app-surface-input) p-3 font-ui-mono text-[length:var(--app-code-font-size)]"
      >{{ output }}</pre>
    <div v-else class="workbench-empty"><AppLoadingDots /></div>
    <UModal v-model:open="confirm" :title="t('Jobs.Stop')" :description="id" :dismissible="!stopping">
      <template #footer>
        <UButton
          color="neutral"
          variant="outline"
          :label="t('Common.Cancel')"
          :disabled="stopping"
          @click="confirm = false"
        />
        <UButton color="error" :label="t('Jobs.Stop')" :loading="stopping" @click="stop" />
      </template>
    </UModal>
  </section>
</template>
