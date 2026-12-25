<script setup lang="ts">
import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import { jobHeaders, spaceAllows, spaceRef } from "~/utils/workbenchRoutes";
interface Template {
  id: string;
  name: string;
  resource_type: { value: string; label: string };
  publisher?: { name: string };
  comment?: string;
  content?: { args?: string; script?: unknown; project?: unknown };
}
const props = defineProps<{ space: JobSpace }>();
const emit = defineEmits<{ expand: [target: TaskTarget] }>();
const { permissions, scope, openTask, spaceName, orgId } = useWorkbench();
const { t } = useI18n();
const space = spaceRef(props.space);
const organization = orgId.value;
const headers = jobHeaders(space);
const base = "/api/v1/ops/library-items/";
const filter = ref("all");
const types = computed(() => [
  { label: t("Common.All"), value: "all" },
  { label: t("Jobs.Script"), value: "script" },
  { label: t("Jobs.Playbook"), value: "project" },
  { label: t("Jobs.Job"), value: "job_template" }
]);
const { search, page, limit, count, rows, loading, failed, refresh } = useWorkbenchList<Template>(
  (params) =>
    apiRequest({
      method: "GET",
      path: base,
      orgId: organization,
      headers,
      query: { ...params, ...(filter.value === "all" ? {} : { resource_type: filter.value }) }
    }),
  filter
);
const canCopy = (item: Template) => {
  const type = item.resource_type.value;
  const required =
    type === "job_template"
      ? ["jobtemplate", ...(item.content?.script ? ["script"] : []), ...(item.content?.project ? ["project"] : [])]
      : [type];
  return spaceAllows(props.space, "edit") && required.every((model) => permissions.value.has(`ops.add_${model}`));
};
const selected = shallowRef<Template>();
const name = ref("");
const busy = ref(false);
const { addErrorToast } = useErrorToast();
async function copy() {
  if (!selected.value || busy.value || !canCopy(selected.value)) return;
  const key = scope.value;
  busy.value = true;
  try {
    const result = await apiRequest<{ id: string; resource_type: string }>({
      method: "POST",
      path: `${base + selected.value.id}/copy/`,
      orgId: organization,
      headers,
      body: { name: name.value.trim() }
    });
    if (scope.value !== key) return;
    selected.value = undefined;
    refresh();
    const path =
      result.resource_type === "job_template"
        ? "job-templates"
        : result.resource_type === "project"
          ? "projects"
          : "scripts";
    await openTask(`/jobs/${path}/${result.id}?workspace=${space}`);
  } catch (error) {
    if (scope.value === key) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    busy.value = false;
  }
}
</script>
<template>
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
        class="min-w-24 max-w-sm flex-1"
        icon="i-lucide-search"
        :placeholder="t('Jobs.Search')"
        :aria-label="t('Jobs.Search')"
      />
      <USelect v-model="filter" :items="types" :aria-label="t('Jobs.Market')" />
    </template>
    <div class="grid gap-3 @min-[540px]:grid-cols-2 @min-[840px]:grid-cols-3">
      <article
        v-for="item in rows"
        :key="item.id"
        class="flex min-w-0 flex-col items-start gap-2 rounded-md border border-default p-3"
      >
        <UBadge color="neutral" variant="subtle">{{ item.resource_type.label }}</UBadge>
        <h2 class="max-w-full truncate font-medium">{{ item.name }}</h2>
        <p class="line-clamp-3 text-sm text-muted">{{ item.comment }}</p>
        <span class="mt-auto text-xs text-muted">{{ item.publisher?.name }}</span>
        <div class="flex flex-wrap gap-1 pt-2">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :label="t('Jobs.Preview')"
            @click="emit('expand', { space, path: `/jobs/library?preview=${item.id}` })"
          />
          <UButton
            v-if="canCopy(item)"
            size="sm"
            variant="soft"
            icon="i-lucide-copy"
            :label="t('Jobs.Copy')"
            @click="
              selected = item;
              name = item.name;
            "
          />
        </div>
      </article>
    </div>
  </WorkspacePagedList>
  <UModal
    :open="!!selected"
    :title="t('Jobs.Copy')"
    :description="spaceName(space)"
    :dismissible="!busy"
    @update:open="!$event && (selected = undefined)"
  >
    <template #body>
      <p v-if="selected?.resource_type.value === 'job_template'" class="mb-3 text-sm text-muted">
        {{ t("Jobs.CopyHelp") }}
      </p>
      <UInput v-model="name" class="w-full" :aria-label="t('Jobs.Name')" />
    </template>
    <template #footer>
      <UButton
        :label="t('Common.Cancel')"
        variant="outline"
        color="neutral"
        :disabled="busy"
        @click="selected = undefined"
      />
      <UButton :label="t('Common.Confirm')" :loading="busy" :disabled="!name.trim()" @click="copy" />
    </template>
  </UModal>
</template>
