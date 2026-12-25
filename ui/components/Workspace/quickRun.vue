<script setup lang="ts">
import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { refDebounced } from "@vueuse/core";
import { apiRequest } from "~/composables/useApiRequest";
import { scriptModules } from "~/utils/jobScript";
import { jobModules } from "~/utils/jobTemplate";
import { commandAccess, jobHeaders, spaceAllows } from "~/utils/workbenchRoutes";
interface Asset {
  id: string;
  name: string;
  address?: string;
  accounts?: string[];
}
type Host = Asset & { ip?: string; error?: string };
const props = defineProps<{ task: TaskTarget; space: JobSpace }>();
const emit = defineEmits<{ expand: [target: TaskTarget] }>();
const { t } = useI18n();
const { permissions, scope, openTask, orgId } = useWorkbench();
const { addErrorToast } = useErrorToast();
const toast = useToast();
const key = scope.value;
const team = props.task.space !== "personal";
const organization = orgId.value;
const headers = jobHeaders(props.task.space!);
const canCommand = computed(() => commandAccess(permissions.value));
const canUpload = computed(() => permissions.value.has("rbac.view_filemanager"));
const mode = ref(
  canUpload.value &&
    (!canCommand.value || new URL(props.task.path, "https://luna.invalid").searchParams.get("tab") === "file")
    ? "file"
    : "command"
);
const upload = computed(() => mode.value === "file");
const desktop = isDesktopRuntime();
const accepted = computed(
  () => props.space.capabilities?.ops?.quick_run && (upload.value ? canUpload.value : canCommand.value)
);
const selected = ref(new Map<string, Asset>((props.task.assets || []).map((item) => [item.id, item])));
const { search, page, limit, count, rows, loading, failed, refresh } = useWorkbenchList<Asset>(
  (params) =>
    !accepted.value
      ? Promise.resolve({ count: 0, results: [] })
      : apiRequest({
          method: "GET",
          path: team ? "/api/v1/workspaces/pool-assets/" : "/api/v1/perms/users/self/assets/",
          query: {
            ...params,
            ...(team ? { action: upload.value ? "upload" : "execute" } : { fields: "id,name,address" })
          },
          orgId: organization,
          headers
        }),
  mode
);
const runas = ref("");
const policy = ref("skip");
const moduleName = ref("shell");
const command = ref("");
const destination = ref("");
const files = shallowRef<File[]>([]);
watch(mode, () => {
  files.value = [];
});
const busy = ref(false);
const script = ref("");
const saveOpen = ref(false);
const policies = computed(() => [
  { label: t("Jobs.Skip"), value: "skip" },
  { label: t("Jobs.First"), value: "privileged_first" },
  { label: t("Jobs.Only"), value: "privileged_only" }
]);
const assets = computed(() => [...selected.value.keys()]);
const accountQuery = refDebounced(runas, 250);
const hints = shallowRef<string[]>([]);
const hintId = useId();
watch(
  [assets, accountQuery, upload],
  async ([ids, query, file], _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    hints.value = [];
    if (!ids.length || !accepted.value) return;
    const matches = await apiRequest<{ username: string }[]>({
      method: "POST",
      path: "/api/v1/ops/username-hints/",
      orgId: organization,
      headers,
      body: { assets: ids, nodes: [], query, ...(file ? { action: "upload" } : {}) }
    }).catch(() => []);
    if (!stale) hints.value = matches.map((item) => item.username);
  },
  { immediate: true }
);
const confirmation = shallowRef<{ runnable: Host[]; error: Host[] }>();
const request = computed(() => ({
  assets: assets.value,
  nodes: [],
  runas: runas.value.trim(),
  runas_policy: policy.value,
  module: upload.value ? "shell" : moduleName.value,
  ...(upload.value ? { type: "upload_file" } : {})
}));
watch([request, command, files, destination], () => {
  confirmation.value = undefined;
});
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
const valid = () => !disposed && scope.value === key;
async function perform(action: () => Promise<void>) {
  if (!valid() || !accepted.value || busy.value) return;
  busy.value = true;
  try {
    await action();
  } catch (error) {
    if (valid()) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    busy.value = false;
  }
}
function preview() {
  return perform(async () => {
    const input = request.value;
    const data = await apiRequest<{ runnable: Host[]; error: Host[] }>({
      method: "POST",
      path: "/api/v1/ops/classified-hosts/",
      orgId: organization,
      headers,
      body: input
    });
    if (!valid() || request.value !== input) return;
    const expected = new Set(input.assets);
    confirmation.value = { runnable: data.runnable.filter((row) => expected.delete(row.id)), error: data.error };
  });
}
function execute() {
  return perform(async () => {
    const ids = confirmation.value?.runnable.map((row) => row.id);
    if (!ids?.length) return;
    const file = upload.value;
    const entries = files.value;
    const body = {
      ...request.value,
      assets: ids,
      instant: !file,
      is_periodic: false,
      timeout: file ? -1 : 60,
      args: file ? JSON.stringify({ dst_path: destination.value }) : command.value
    };
    const job = await apiRequest<{ id: string; task_id: string }>({
      method: "POST",
      path: "/api/v1/ops/job-templates/",
      orgId: organization,
      headers,
      body
    });
    let task = job.task_id;
    if (file && scope.value === key) {
      const form = new FormData();
      for (const entry of entries) form.append("files", entry);
      form.append("job_id", job.id);
      try {
        const result = await apiRequest<{ task_id: string }>({
          method: "POST",
          path: "/api/v1/ops/job-templates/upload/",
          orgId: organization,
          headers,
          timeoutMs: 3600000,
          body: form
        });
        task = result.task_id;
      } catch (error) {
        if (scope.value === key)
          await apiRequest({
            method: "POST",
            path: "/api/v1/ops/job-templates/cancel-upload/",
            orgId: organization,
            headers,
            body: { job_id: job.id }
          }).catch(() => {});
        throw error;
      }
    }
    confirmation.value = undefined;
    if (valid() && task) await openTask(`/jobs/executions/${task}?workspace=${props.task.space}`);
  });
}
function save() {
  return perform(async () => {
    await apiRequest({
      method: "POST",
      path: "/api/v1/ops/scripts/",
      orgId: organization,
      headers,
      body: { name: script.value.trim(), module: moduleName.value, args: command.value }
    });
    saveOpen.value = false;
    if (valid()) toast.add({ title: t("Workbench.Succeeded"), color: "success" });
  });
}
</script>
<template>
  <div v-if="!accepted" class="workbench-empty">{{ t("Jobs.Denied") }}</div>
  <fieldset v-else class="grid min-w-0 gap-3 @min-[740px]:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]" :disabled="busy">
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
          class="min-w-20 flex-1"
          icon="i-lucide-search"
          :placeholder="t('Sidebar.SearchAssets')"
          :aria-label="t('Sidebar.SearchAssets')"
        />
      </template>
      <div class="max-h-44 overflow-y-auto @min-[740px]:max-h-96">
        <UCheckbox
          v-for="row in rows"
          :key="row.id"
          class="rounded-md px-1 py-1 hover:bg-(--app-hover-soft)"
          :ui="{ wrapper: 'min-w-0', label: 'truncate font-normal text-sm', description: 'truncate text-xs' }"
          :label="row.name"
          :description="[row.address, row.accounts?.join(', ')].filter(Boolean).join(' · ')"
          :model-value="selected.has(row.id)"
          @update:model-value="$event ? selected.set(row.id, row) : selected.delete(row.id)"
        />
      </div>
    </WorkspacePagedList>
    <div class="workbench-section flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="canCommand"
          icon="i-lucide-terminal"
          :label="t('Jobs.Command')"
          :color="upload ? 'neutral' : 'primary'"
          :variant="upload ? 'ghost' : 'soft'"
          @click="mode = 'command'"
        />
        <UButton
          v-if="canUpload"
          icon="i-lucide-upload"
          :label="t('Jobs.Transfer')"
          :color="upload ? 'primary' : 'neutral'"
          :variant="upload ? 'soft' : 'ghost'"
          @click="desktop ? emit('expand', { ...task, path: '/jobs/quick-job?tab=file' }) : (mode = 'file')"
        />
        <span class="ml-auto text-xs text-muted">{{ t("Workbench.Selected", { count: selected.size }) }}</span>
      </div>
      <div v-if="selected.size" class="flex max-h-24 flex-wrap gap-1 overflow-auto">
        <UButton
          v-for="row in selected.values()"
          :key="row.id"
          color="neutral"
          size="xs"
          variant="subtle"
          :label="row.name"
          trailing-icon="i-lucide-x"
          @click="selected.delete(row.id)"
        />
      </div>
      <div class="grid gap-3 @min-[480px]:grid-cols-2">
        <UFormField :label="t('Jobs.RunAs')">
          <UInput v-model="runas" class="w-full" :list="hintId" autocomplete="off" />
          <datalist :id="hintId"><option v-for="item in hints" :key="item" :value="item" /></datalist>
        </UFormField>
        <UFormField :label="t('Jobs.Policy')"><USelect v-model="policy" class="w-full" :items="policies" /></UFormField>
      </div>
      <template v-if="upload">
        <UInput
          type="file"
          multiple
          :aria-label="t('Jobs.Transfer')"
          @change="files = Array.from(($event.target as HTMLInputElement).files || [])"
        />
        <UFormField :label="t('Jobs.Destination')">
          <UInput v-model="destination" class="w-full" placeholder="/tmp/" />
        </UFormField>
      </template>
      <template v-else>
        <UFormField :label="t('Jobs.Module')">
          <USelect v-model="moduleName" :items="jobModules" class="w-full" />
        </UFormField>
        <UTextarea
          v-model="command"
          :rows="10"
          :aria-label="t('Jobs.Command')"
          class="w-full grow items-stretch"
          :ui="{
            base: 'font-ui-mono text-[length:var(--app-code-font-size)]! leading-relaxed @max-[740px]:max-h-[6lh]'
          }"
          spellcheck="false"
        />
      </template>
      <div class="mt-auto flex flex-wrap justify-end gap-2">
        <UButton
          v-if="
            !upload &&
            scriptModules.includes(moduleName) &&
            permissions.has('ops.add_script') &&
            spaceAllows(space, 'edit')
          "
          color="neutral"
          variant="outline"
          :disabled="!command.trim()"
          :label="t('Jobs.SaveScript')"
          @click="saveOpen = true"
        />
        <UButton
          v-if="!desktop || !upload"
          icon="i-lucide-play"
          :label="t('Jobs.Run')"
          :loading="busy"
          :disabled="!selected.size || !runas.trim() || (upload ? !files.length : !command.trim())"
          @click="preview"
        />
      </div>
    </div>
  </fieldset>
  <UModal
    :open="!!confirmation"
    :title="t('Workbench.QuickRun')"
    :dismissible="!busy"
    @update:open="!$event && (confirmation = undefined)"
  >
    <template #body>
      <div v-if="confirmation" class="space-y-3">
        <p>
          {{ runas }} · {{ upload ? t("Jobs.Transfer") : moduleName }} ·
          {{ t("Workbench.Selected", { count: selected.size }) }}
        </p>
        <pre
          class="max-h-44 overflow-auto whitespace-pre-wrap rounded-md bg-(--app-surface-input) p-3 font-ui-mono text-sm"
          >{{ upload ? `${files.map((file) => file.name).join(", ")} → /tmp/${destination}` : command }}</pre>
        <p>{{ t("Jobs.Runnable") }} · {{ confirmation.runnable.length }}</p>
        <div class="max-h-48 overflow-auto">
          <p v-for="row in confirmation.runnable" :key="row.id">{{ row.name }} {{ row.ip }}</p>
        </div>
        <p v-if="selected.size !== confirmation.runnable.length" class="text-error">
          {{ t("Jobs.Excluded") }} · {{ selected.size - confirmation.runnable.length }}
        </p>
        <p v-for="row in confirmation.error" :key="row.id" class="text-error">{{ row.name }} · {{ row.error }}</p>
      </div>
    </template>
    <template #footer>
      <UButton
        :label="t('Common.Cancel')"
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="confirmation = undefined"
      />
      <UButton
        :label="t('Common.Confirm')"
        :loading="busy"
        :disabled="!confirmation?.runnable.length"
        @click="execute"
      />
    </template>
  </UModal>
  <UModal v-model:open="saveOpen" :title="t('Jobs.SaveScript')">
    <template #body>
      <UInput v-model="script" class="w-full" :placeholder="t('Jobs.Name')" :aria-label="t('Jobs.Name')" />
    </template>
    <template #footer>
      <UButton :label="t('Jobs.CreatePublish')" :disabled="!script.trim()" :loading="busy" @click="save" />
    </template>
  </UModal>
</template>
