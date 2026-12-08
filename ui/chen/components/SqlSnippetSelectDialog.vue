<script setup lang="ts">
import type { ChenSqlSnippet } from "~/chen/composables/useChenSqlSnippets";

import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";

const props = defineProps<{
  open: boolean;
  snippets: ChenSqlSnippet[];
  loading: boolean;
  deletingId: string;
  page: number;
  pageSize: number;
  total: number;
  insertDisabled?: boolean;
  insertHint?: string;
  error?: string;
}>();

const emit = defineEmits<{
  "update:open": [open: boolean];
  insert: [snippet: ChenSqlSnippet];
  delete: [snippet: ChenSqlSnippet];
  pageChange: [page: number];
}>();

const { t } = useI18n();

const deleteDialogOpen = ref(false);
const deleteCandidate = ref<ChenSqlSnippet | null>(null);
const visible = computed({
  get: () => props.open,
  set: (open: boolean) => emit("update:open", open)
});

watch(
  () => props.open,
  (open) => {
    if (!open) {
      deleteDialogOpen.value = false;
      deleteCandidate.value = null;
    }
  }
);

function requestDelete(snippet: ChenSqlSnippet) {
  deleteCandidate.value = snippet;
  deleteDialogOpen.value = true;
}

function cancelDelete() {
  deleteDialogOpen.value = false;
}

function confirmDelete() {
  if (!deleteCandidate.value || props.deletingId || props.loading) return;
  emit("delete", deleteCandidate.value);
  deleteDialogOpen.value = false;
  deleteCandidate.value = null;
}
</script>

<template>
  <ChenWorkspaceModal
    v-model:open="visible"
    :title="t('Chen.SelectSql')"
    :dismissible="false"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <p v-if="error" role="alert" class="mb-3 text-sm text-error">{{ error }}</p>
      <p v-if="insertHint" class="mb-3 text-sm text-muted">{{ insertHint }}</p>
      <div v-if="loading" class="grid min-h-32 place-items-center text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
      </div>

      <div v-else-if="!snippets.length" class="grid min-h-32 place-items-center text-sm text-muted">
        {{ t("Chen.NoSavedSql") }}
      </div>

      <div v-else>
        <div class="max-h-[60vh] overflow-auto rounded-md border border-default">
          <table class="w-full table-fixed text-left text-sm">
            <thead class="sticky top-0 bg-elevated text-muted">
              <tr>
                <th class="w-[45%] px-3 py-2 font-medium">{{ t("Chen.Name") }}</th>
                <th class="px-3 py-2 font-medium">{{ t("Chen.Content") }}</th>
                <th class="w-20 px-3 py-2" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="snippet in snippets" :key="snippet.id" class="hover:bg-elevated/60">
                <td class="truncate px-3 py-2" :title="snippet.name">
                  {{ snippet.name }}
                </td>
                <td class="truncate px-3 py-2 font-mono text-xs text-muted" :title="snippet.args">
                  {{ snippet.args }}
                </td>
                <td class="px-3 py-2">
                  <div class="flex justify-end gap-1">
                    <UTooltip :text="t('Chen.Insert')">
                      <UButton
                        size="xs"
                        variant="ghost"
                        icon="i-lucide-text-cursor-input"
                        :aria-label="t('Chen.Insert')"
                        :disabled="insertDisabled || Boolean(deletingId)"
                        @click="emit('insert', snippet)"
                      />
                    </UTooltip>
                    <UTooltip :text="t('Chen.Delete')">
                      <UButton
                        size="xs"
                        color="error"
                        variant="ghost"
                        icon="i-lucide-trash-2"
                        :aria-label="t('Chen.Delete')"
                        :loading="deletingId === snippet.id"
                        :disabled="Boolean(deletingId)"
                        @click="requestDelete(snippet)"
                      />
                    </UTooltip>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="total > pageSize" class="mt-3 flex items-center justify-between gap-3">
          <span class="text-xs text-muted">{{ t("Chen.SavedSqlCount", { count: total }) }}</span>
          <UPagination
            :disabled="Boolean(deletingId)"
            :page="page"
            :items-per-page="pageSize"
            :total="total"
            size="sm"
            @update:page="emit('pageChange', $event)"
          />
        </div>
      </div>
    </template>
  </ChenWorkspaceModal>

  <ChenWorkspaceModal v-model:open="deleteDialogOpen" :title="t('Chen.DeleteSql')">
    <template #body>
      <p class="text-sm text-muted">{{ t("Chen.DeleteNamedSql", { name: deleteCandidate?.name }) }}</p>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" @click="cancelDelete">{{ t("Common.Cancel") }}</UButton>
        <UButton color="error" @click="confirmDelete">{{ t("Common.Confirm") }}</UButton>
      </div>
    </template>
  </ChenWorkspaceModal>
</template>
