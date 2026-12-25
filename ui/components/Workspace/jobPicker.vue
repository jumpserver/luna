<script setup lang="ts">
import type { JobOption } from "~/utils/jobTemplate";
import { apiRequest } from "~/composables/useApiRequest";
import { jobHeaders } from "~/utils/workbenchRoutes";

const props = defineProps<{
  kind: "scripts" | "projects" | "inventories" | "assets";
  title: string;
  space: string;
  selection: JobOption[];
}>();
const emit = defineEmits<{ choose: [items: JobOption[]]; close: [] }>();
const { t } = useI18n();
const { orgId } = useWorkbench();
const organization = orgId.value;
const assets = props.kind === "assets";
const team = props.space !== "personal";
const selected = ref(new Map(props.selection.map((item) => [item.id, item])));
const { search, page, limit, count, rows, loading, failed, refresh } = useWorkbenchList<JobOption>(
  (params) =>
    apiRequest({
      method: "GET",
      path: assets
        ? team
          ? "/api/v1/workspaces/pool-assets/"
          : "/api/v1/perms/users/self/assets/"
        : `/api/v1/ops/${props.kind}/`,
      orgId: organization,
      headers: jobHeaders(props.space),
      query: {
        ...params,
        ...(assets && team ? { action: "execute" } : { fields: assets ? "id,name,address" : "id,name" })
      }
    }),
  undefined,
  10
);
</script>
<template>
  <UModal
    :open="true"
    :title="title"
    :ui="{ body: 'p-0 sm:p-0', footer: 'justify-end' }"
    @update:open="!$event && emit('close')"
  >
    <template #body>
      <WorkspacePagedList
        v-model:page="page"
        :loading="loading"
        :failed="failed"
        :count="count"
        :limit="limit"
        :empty="!rows.length"
        @refresh="refresh"
      >
        <template #actions>
          <UInput
            v-model="search"
            class="flex-1"
            autofocus
            icon="i-lucide-search"
            :placeholder="t('Jobs.Search')"
            :aria-label="t('Jobs.Search')"
          />
        </template>
        <div class="flex flex-col gap-1">
          <template v-for="row in rows" :key="row.id">
            <UCheckbox
              v-if="assets"
              class="rounded-md p-1 hover:bg-elevated"
              :model-value="selected.has(row.id)"
              :label="row.name"
              :description="row.address"
              @update:model-value="$event ? selected.set(row.id, row) : selected.delete(row.id)"
            />
            <UButton
              v-else
              block
              class="justify-start"
              color="neutral"
              :variant="selected.has(row.id) ? 'soft' : 'ghost'"
              :label="row.name"
              :trailing-icon="selected.has(row.id) ? 'i-lucide-check' : undefined"
              @click="emit('choose', [row])"
            />
          </template>
        </div>
      </WorkspacePagedList>
    </template>
    <template v-if="assets" #footer>
      <span class="mr-auto text-xs text-muted">{{ t("Workbench.Selected", { count: selected.size }) }}</span>
      <UButton color="neutral" variant="outline" :label="t('Common.Cancel')" @click="emit('close')" />
      <UButton :label="t('Common.Confirm')" @click="emit('choose', [...selected.values()])" />
    </template>
  </UModal>
</template>
