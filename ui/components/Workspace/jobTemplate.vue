<script setup lang="ts">
import type { JobOption, JobRecord } from "~/utils/jobTemplate";
import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import {
  advancedTargets,
  jobDraft,
  jobModules,
  jobPayload,
  resourceId,
  sameJobDraft,
  targetPreview
} from "~/utils/jobTemplate";

const props = defineProps<{
  task: TaskTarget;
  space: JobSpace;
  route: { id: string; edit: boolean; script: string; project: string };
}>();
const emit = defineEmits<{ expand: [] }>();
const { t } = useI18n();
const { addErrorToast } = useErrorToast();
const { permissions, spaceName } = useWorkbench();
const { id } = props.route;
const title = computed(() => (id ? t("Jobs.EditJob") : t("Jobs.CreateJob")));
type Picker = "assets" | "scripts" | "projects" | "inventories";
const picker = ref<Picker>();
const {
  spaceKey,
  options,
  current,
  allowed,
  saved,
  form,
  dirty,
  failed,
  loading,
  busy,
  load,
  submit,
  canPublish,
  publishOpen,
  publish,
  discardOpen,
  finishDiscard
} = useJobEditor(props, {
  resource: "job-templates",
  title,
  draft: (record?: JobRecord) => jobDraft(record, props.route),
  same: sameJobDraft,
  blockReload: computed(() => !!picker.value)
});

const advanced = computed(() => advancedTargets(saved.value));
const labels = computed(() => ({
  assets: t("Jobs.Assets"),
  scripts: t("Jobs.Script"),
  projects: t("Jobs.Playbook"),
  inventories: t("Jobs.Inventory")
}));
const kinds = computed(
  () =>
    [
      {
        value: "script",
        label: t("Jobs.Script"),
        icon: "i-lucide-file-code",
        enabled: permissions.value.has("ops.view_script")
      },
      {
        value: "project",
        label: t("Jobs.Playbook"),
        icon: "i-lucide-folder-code",
        enabled: permissions.value.has("ops.view_project")
      },
      { value: "inline", label: t("Jobs.Command"), icon: "i-lucide-terminal", enabled: true }
    ] as const
);
const canInventory = computed(() => permissions.value.has("ops.view_inventory"));
const policies = computed(() => [
  { label: t("Jobs.Skip"), value: "skip" },
  { label: t("Jobs.First"), value: "privileged_first" },
  { label: t("Jobs.Only"), value: "privileged_only" }
]);
const modes = computed(() => [
  { value: "inherit", label: t("Jobs.Inherit") },
  { value: "uniform", label: t("Jobs.Uniform") },
  ...(advanced.value ? [{ value: "custom", label: t("Jobs.Custom") }] : [])
]);
const sourceKind = computed(() => (form.value.source === "project" ? "projects" : "scripts"));
const selected = computed(() => ({
  scripts: form.value.script,
  projects: form.value.project,
  inventories: form.value.inventory
}));
const names = reactive(new Map<string, string>());
function label(kind: Exclude<Picker, "assets">) {
  const key = selected.value[kind];
  return names.get(key) || key || labels.value[kind];
}
const assets = computed(() =>
  form.value.assets.map((key) => ({
    id: key,
    name: names.get(key) || saved.value?.target_refs?.assets?.[key]?.name || key
  }))
);
const selection = computed(() => {
  const kind = picker.value;
  if (!kind) return [];
  if (kind === "assets") return assets.value;
  const key = selected.value[kind];
  return key ? [{ id: key, name: label(kind) }] : [];
});
watch(
  [saved, allowed],
  ([record, access]) => {
    if (!access) return;
    for (const item of Object.values(record?.target_refs?.assets || {})) names.set(item.id, item.name);
    for (const item of [record?.inventory, record?.project, record?.playbook, record?.script]) {
      if (item && typeof item === "object") names.set(item.id, item.name);
    }
    for (const [kind, key] of Object.entries(selected.value)) {
      if (
        !key ||
        names.has(key) ||
        !permissions.value.has(`ops.view_${kind === "inventories" ? "inventory" : kind.slice(0, -1)}`)
      )
        continue;
      void apiRequest<JobOption>({
        ...options,
        method: "GET",
        path: `/api/v1/ops/${kind}/${encodeURIComponent(key)}/`,
        query: { fields: "id,name" }
      })
        .then((row) => {
          if (current() && row.name) names.set(key, row.name);
        })
        .catch(() => {});
    }
  },
  { immediate: true }
);
function choose(rows: JobOption[]) {
  const kind = picker.value;
  picker.value = undefined;
  for (const row of rows) names.set(row.id, row.name);
  if (kind === "assets") {
    form.value.assets = rows.map((row) => row.id);
    return;
  }
  const item = rows[0];
  if (!kind || !item || item.id === selected.value[kind]) return;
  if (kind === "scripts") form.value.script = item.id;
  if (kind === "projects") {
    form.value.project = item.id;
    form.value.entry = "";
  }
  if (kind === "inventories") {
    form.value.inventory = item.id;
    form.value.group = "";
    form.value.credentials = [];
  }
}
const sourcePin = computed(() =>
  form.value.source === "script"
    ? form.value.script === resourceId(saved.value?.script) && saved.value?.script_revision
    : form.value.project === resourceId(saved.value?.project || saved.value?.playbook) && saved.value?.project_revision
);
const inventoryPin = computed(() =>
  form.value.inventory === resourceId(saved.value?.inventory) ? saved.value?.inventory_revision : null
);
interface ProjectLayout {
  default?: string;
  entries: { name: string }[];
}
const layout = shallowRef<ProjectLayout>();
const entries = computed(() => layout.value?.entries?.map((item) => item.name) || []);
const entry = computed({
  get: () => form.value.entry || layout.value?.default || undefined,
  set: (name: string | undefined) => {
    form.value.entry = name === layout.value?.default ? "" : name || "";
  }
});
interface Bindings {
  variable_sets: JobOption[];
  credentials: JobOption[];
  groups: string[];
}
const bindings = shallowRef<Bindings>();
const groupOptions = computed(() => [
  { label: t("Jobs.AllHosts"), value: "*" },
  ...(bindings.value?.groups || []).map((name) => ({ label: name, value: name }))
]);
const projectKey = computed(() =>
  allowed.value && form.value.source === "project" && permissions.value.has("ops.view_project")
    ? form.value.project
    : ""
);
const inventoryKey = computed(() =>
  allowed.value && form.value.useInventory && canInventory.value ? form.value.inventory : ""
);
const projectBusy = ref(false);
const inventoryBusy = ref(false);
watch(
  projectKey,
  async (key, _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    layout.value = undefined;
    projectBusy.value = !!key;
    if (!key) return;
    try {
      const data = await apiRequest<ProjectLayout>({
        ...options,
        method: "GET",
        path: `/api/v1/ops/projects/${encodeURIComponent(key)}/layout/`
      });
      if (stale || !current()) return;
      layout.value = data;
      if (
        !form.value.entry &&
        !data.default &&
        data.entries?.length &&
        key !== resourceId(saved.value?.project || saved.value?.playbook)
      )
        form.value.entry = data.entries[0]!.name;
    } catch (error) {
      if (!stale && current()) addErrorToast({ title: t("Common.OperationFailed"), error });
    } finally {
      if (!stale) projectBusy.value = false;
    }
  },
  { immediate: true }
);
watch(
  [inventoryKey, inventoryPin],
  async ([key, version], _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    bindings.value = undefined;
    inventoryBusy.value = !!key;
    if (!key) return;
    try {
      const result = await apiRequest<Bindings>({
        ...options,
        method: "GET",
        path: `/api/v1/ops/inventories/${encodeURIComponent(key)}/bindings/`,
        query: { revision: version || "latest" }
      });
      if (!stale && current()) bindings.value = result;
    } catch (error) {
      if (!stale && current()) addErrorToast({ title: t("Common.OperationFailed"), error });
    } finally {
      if (!stale) inventoryBusy.value = false;
    }
  },
  { immediate: true }
);
const contentReady = computed(() => {
  const f = form.value;
  if (!id && !kinds.value.some((item) => item.value === f.source && item.enabled)) return false;
  if (f.source === "inline") return !!f.args.trim() && f.args.length <= 65536 && jobModules.includes(f.module);
  if (f.source === "project")
    return (
      !!f.project &&
      !projectBusy.value &&
      (f.project === resourceId(saved.value?.project || saved.value?.playbook) || !!entry.value)
    );
  return !!f.script;
});
const targetsReady = computed(
  () =>
    !!form.value.runas.trim() &&
    (form.value.useInventory
      ? !!form.value.inventory &&
        !inventoryBusy.value &&
        (!!bindings.value || form.value.inventory === resourceId(saved.value?.inventory))
      : advanced.value || form.value.assets.length > 0)
);
const canSave = computed(
  () =>
    dirty.value &&
    !busy.value &&
    !saved.value?.instant &&
    !!form.value.name.trim() &&
    contentReady.value &&
    targetsReady.value &&
    Number.isInteger(form.value.timeout) &&
    form.value.timeout >= -1
);
function save() {
  if (canSave.value) void submit(jobPayload(form.value, saved.value));
}
interface Host {
  name: string;
  address?: string;
  account?: string;
  error?: string;
}
interface Preview {
  hosts: Host[];
  excluded: Host[];
  runnable: number;
  excluded_count: number;
  truncated?: boolean;
}
const preview = shallowRef<Preview>();
const checking = ref(false);
const request = computed(() => targetPreview(form.value, saved.value));
watch(request, () => {
  preview.value = undefined;
});
async function checkTargets() {
  if (!allowed.value || checking.value || !contentReady.value || !targetsReady.value) return;
  const body = request.value;
  checking.value = true;
  try {
    const result = await apiRequest<Preview>({
      ...options,
      method: "POST",
      path: "/api/v1/ops/job-templates/preview-targets/",
      body
    });
    if (current() && request.value === body) preview.value = result;
  } catch (error) {
    if (current()) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    checking.value = false;
  }
}
</script>
<template>
  <div v-if="!allowed" class="workbench-empty h-full">{{ t("AccountOverview.NoPermission") }}</div>
  <div v-else-if="failed" class="workbench-empty h-full">
    <UButton :label="t('UserProfile.Retry')" icon="i-lucide-refresh-cw" @click="load" />
  </div>
  <div v-else-if="loading || (id && !saved)" class="workbench-empty h-full"><AppLoadingDots /></div>
  <div v-else class="workbench-content">
    <header class="workbench-header flex-wrap">
      <UIcon name="i-lucide-calendar-clock" class="size-4 text-muted" />
      <h1 class="font-semibold">{{ title }}</h1>
      <span class="max-w-1/3 truncate text-xs text-muted">{{ spaceName(spaceKey) }}</span>
      <UBadge
        v-if="saved?.latest_revision"
        color="neutral"
        variant="subtle"
        :label="t('Jobs.PublishedVersion', { version: `v${saved.latest_revision.version}` })"
      />
      <UBadge v-if="saved?.has_unpublished_changes" color="warning" variant="subtle" :label="t('Jobs.Unpublished')" />
      <UButton
        class="ml-auto"
        color="neutral"
        variant="outline"
        icon="i-lucide-settings-2"
        :label="t('Jobs.Advanced')"
        :disabled="dirty || busy"
        @click="emit('expand')"
      />
    </header>
    <div :inert="busy" class="flex flex-col gap-3">
      <div class="grid gap-3 @min-[520px]:grid-cols-2">
        <UFormField :label="t('Jobs.Name')" required>
          <UInput v-model="form.name" autofocus class="w-full" :maxlength="128" />
        </UFormField>
        <UFormField :label="t('Snippets.Comment')">
          <UInput v-model="form.comment" class="w-full" :maxlength="1024" />
        </UFormField>
      </div>
      <section class="workbench-section flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-1">
          <h2 class="mr-2 font-medium">{{ t("Jobs.Content") }}</h2>
          <template v-for="item in kinds" :key="item.value">
            <UButton
              v-if="item.enabled || form.source === item.value"
              :color="form.source === item.value ? 'primary' : 'neutral'"
              :variant="form.source === item.value ? 'soft' : 'ghost'"
              :aria-pressed="form.source === item.value"
              :label="item.label"
              :icon="item.icon"
              @click="form.source = item.value"
            />
          </template>
          <USelect
            v-if="form.source === 'inline'"
            v-model="form.module"
            :aria-label="t('Jobs.Module')"
            class="ml-auto w-36"
            :items="jobModules"
          />
        </div>
        <div v-if="form.source === 'inline'" class="h-48 overflow-hidden rounded-md border border-default">
          <ScriptEditor v-model="form.args" :module="form.module" :read-only="busy" @save="save" />
        </div>
        <div v-else class="flex flex-wrap items-center gap-2">
          <UButton
            class="min-w-40 flex-1 justify-between"
            color="neutral"
            variant="outline"
            trailing-icon="i-lucide-chevron-down"
            :aria-label="labels[sourceKind]"
            :label="label(sourceKind)"
            :disabled="!kinds.find((item) => item.value === form.source)?.enabled"
            @click="picker = sourceKind"
          />
          <UBadge
            v-if="selected[sourceKind]"
            variant="subtle"
            color="neutral"
            :label="sourcePin ? `v${sourcePin}` : t('Jobs.Latest')"
          />
          <USelect
            v-if="form.source === 'project'"
            v-model="entry"
            :items="entries"
            :aria-label="t('Jobs.Entry')"
            :placeholder="t('Jobs.Entry')"
            :loading="projectBusy"
            :disabled="!entries.length"
            class="min-w-36 flex-1"
          />
        </div>
      </section>
      <section class="workbench-section flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-1">
          <h2 class="mr-2 font-medium">{{ t("Jobs.Targets") }}</h2>
          <template v-if="!advanced">
            <UButton
              v-for="option in [false, true]"
              :key="String(option)"
              :disabled="option && !canInventory"
              :color="form.useInventory === option ? 'primary' : 'neutral'"
              :variant="form.useInventory === option ? 'soft' : 'ghost'"
              :aria-pressed="form.useInventory === option"
              :label="option ? t('Jobs.UseInventory') : t('Jobs.InlineTargets')"
              @click="form.useInventory = option"
            />
          </template>
          <UButton
            class="ml-auto"
            color="neutral"
            variant="outline"
            icon="i-lucide-scan-search"
            :label="t('Jobs.TargetPreview')"
            :loading="checking"
            :disabled="!contentReady || !targetsReady"
            @click="checkTargets"
          />
        </div>
        <p v-if="advanced" class="text-xs text-muted">{{ t("Jobs.AdvancedHelp") }}</p>
        <template v-if="form.useInventory">
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              class="min-w-40 flex-1 justify-between"
              color="neutral"
              variant="outline"
              trailing-icon="i-lucide-chevron-down"
              :aria-label="t('Jobs.Inventory')"
              :label="label('inventories')"
              :disabled="advanced || !canInventory"
              @click="picker = 'inventories'"
            />
            <UBadge
              v-if="form.inventory"
              variant="subtle"
              color="neutral"
              :label="inventoryPin ? `v${inventoryPin}` : t('Jobs.Latest')"
            />
            <USelect
              v-if="form.source !== 'project' && bindings?.groups?.length && !advanced"
              :model-value="form.group || '*'"
              :items="groupOptions"
              :aria-label="t('Jobs.TargetGroup')"
              class="min-w-32 flex-1"
              @update:model-value="form.group = $event === '*' ? '' : $event"
            />
          </div>
          <p v-if="bindings?.variable_sets?.length" class="text-xs text-muted">
            {{ t("Jobs.Variables") }} · {{ bindings.variable_sets.map((item) => item.name).join(" · ") }}
          </p>
          <div v-if="bindings?.credentials?.length" class="flex flex-wrap gap-3">
            <span class="text-xs text-muted">{{ t("Jobs.EnvironmentCredentials") }}</span>
            <UCheckbox
              v-for="c in bindings.credentials"
              :key="c.id"
              :label="c.name"
              :disabled="advanced"
              :model-value="form.credentials.includes(c.id)"
              @update:model-value="
                form.credentials = $event ? [...form.credentials, c.id] : form.credentials.filter((key) => key !== c.id)
              "
            />
          </div>
        </template>
        <div v-else class="flex flex-wrap items-center gap-1.5">
          <UButton
            v-if="!advanced"
            icon="i-lucide-plus"
            :label="t('Jobs.Assets')"
            color="neutral"
            variant="outline"
            @click="picker = 'assets'"
          />
          <UButton
            v-for="row in assets"
            :key="row.id"
            size="xs"
            color="neutral"
            variant="subtle"
            :disabled="advanced"
            :label="row.name"
            :trailing-icon="advanced ? undefined : 'i-lucide-x'"
            @click="form.assets = form.assets.filter((key) => key !== row.id)"
          />
        </div>
        <div class="grid gap-3 @min-[620px]:grid-cols-3">
          <UFormField :label="t('Jobs.AccountMode')">
            <USelect v-model="form.account" :items="modes" :disabled="advanced" class="w-full" />
          </UFormField>
          <UFormField :label="t('Jobs.DefaultAccount')" required>
            <UInput v-model="form.runas" class="w-full" :maxlength="128" autocomplete="off" />
          </UFormField>
          <UFormField :label="t('Jobs.Fallback')">
            <USelect v-model="form.policy" :items="policies" class="w-full" />
          </UFormField>
        </div>
        <div v-if="preview" class="max-h-48 overflow-auto text-xs">
          <p class="mb-1 font-medium">
            {{ t("Jobs.Runnable") }} · {{ preview.runnable }} · {{ t("Jobs.Excluded") }} · {{ preview.excluded_count }}
          </p>
          <div
            v-for="(host, index) in [...preview.hosts, ...preview.excluded]"
            :key="index"
            class="flex flex-wrap gap-2 py-0.5"
          >
            <span>{{ host.name }}</span>
            <span class="text-muted">{{ host.address }}</span>
            <span>{{ host.account }}</span>
            <span class="text-error">{{ host.error }}</span>
          </div>
          <span v-if="preview.truncated">…</span>
        </div>
      </section>
      <details class="workbench-section">
        <summary class="cursor-pointer font-medium">{{ t("Jobs.Options") }}</summary>
        <div class="mt-2 grid gap-3 @min-[520px]:grid-cols-2">
          <UFormField :label="t('Jobs.Timeout')">
            <UInput v-model.number="form.timeout" class="w-full" type="number" :min="-1" />
          </UFormField>
          <UFormField v-if="form.source !== 'project'" :label="t('Jobs.Directory')">
            <UInput v-model="form.chdir" class="w-full" :maxlength="1024" />
          </UFormField>
        </div>
        <p v-if="saved?.variable_sets?.length" class="mt-2 text-xs text-muted">
          {{ t("Jobs.Variables") }} · {{ saved.variable_sets.map((row) => row.name).join(" · ") }}
        </p>
        <p v-if="saved?.credentials?.length" class="mt-2 text-xs text-muted">
          {{ t("Jobs.Credentials") }} · {{ saved.credentials.map((row) => row.name).join(" · ") }}
        </p>
      </details>
    </div>
    <footer class="flex flex-wrap items-center gap-2">
      <span v-if="saved?.is_periodic" class="text-xs text-muted">
        {{ t("Jobs.Timer") }} · {{ saved.periodic_display }}
      </span>
      <UButton
        class="ml-auto"
        icon="i-lucide-save"
        :label="id ? t('Jobs.SaveDraft') : t('Jobs.CreatePublish')"
        :disabled="!canSave"
        :loading="busy && !publishOpen"
        @click="save"
      />
      <UButton
        v-if="saved?.has_unpublished_changes"
        icon="i-lucide-upload"
        :label="t('Jobs.Publish')"
        :disabled="!canPublish || busy"
        @click="publishOpen = true"
      />
    </footer>
    <WorkspaceJobPicker
      v-if="picker"
      :kind="picker"
      :space="spaceKey"
      :title="labels[picker]"
      :selection="selection"
      @choose="choose"
      @close="picker = undefined"
    />
  </div>
  <WorkspaceJobEditorDialogs
    v-model:publish-open="publishOpen"
    :name="`${form.name} · ${spaceName(spaceKey)}`"
    :busy="busy"
    :discard-open="discardOpen"
    :discard-message="t('Jobs.DiscardJob')"
    @discard="finishDiscard"
    @publish="publish"
  />
</template>
