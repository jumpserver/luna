<script setup lang="ts">
import type { MongoQueryDraft, MongoQueryExecution } from "../mongo/mongoQuery";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import { describeMongoQuery } from "../mongo/mongoQuery";
const props = defineProps<{ history: MongoQueryExecution[]; available: boolean; canRestore: boolean }>();
const emit = defineEmits<{ restore: [query: MongoQueryDraft]; clear: [] }>();
const open = ref(false);
const clearOpen = ref(false);
const { t } = useI18n();

watch(
  () => props.available,
  (available) => {
    if (available) return;
    clearOpen.value = false;
    open.value = false;
  }
);

function clearHistory() {
  if (!clearOpen.value || !props.available || !props.history.length) return;
  clearOpen.value = false;
  emit("clear");
}
</script>
<template>
  <UPopover v-model:open="open" :dismissible="!clearOpen" :content="{ align: 'end' }">
    <UButton
      color="neutral"
      variant="soft"
      size="xs"
      icon="i-lucide-history"
      :disabled="!available"
      :title="t('Chen.GoV1QueryHistory')"
      :aria-label="t('Chen.GoV1QueryHistory')"
      data-mongo-history
    />
    <template #content>
      <div v-if="available" class="w-[min(23rem,90vw)] p-2 text-xs">
        <div class="mb-1 flex items-center gap-2 px-1">
          <b class="flex-1 font-medium">{{ t("Chen.GoV1QueryHistory") }}</b>
          <UButton
            icon="i-lucide-trash-2"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="t('Common.Clear')"
            :title="t('Common.Clear')"
            :disabled="!history.length"
            @click="clearOpen = true"
          />
        </div>
        <p class="mb-2 px-1 text-muted">{{ t("Chen.GoV1HistoryHint") }}</p>
        <p v-if="!history.length" class="p-2 text-muted">{{ t("Chen.GoV1HistoryEmpty") }}</p>
        <div v-else class="max-h-64 overflow-auto">
          <button
            v-for="entry in history"
            :key="entry.id"
            class="block w-full truncate rounded px-2 py-1 text-start font-ui-mono hover:bg-elevated disabled:opacity-50"
            :disabled="!canRestore"
            :title="t('Chen.GoV1RestoreQuery')"
            @click="
              emit('restore', entry.query);
              open = false;
            "
          >
            <span class="flex items-center gap-2 text-xs text-muted">
              {{ t(`Chen.GoV1Status_${entry.status}`) }}
              <time class="ml-auto">{{ new Date(entry.started).toLocaleTimeString() }}</time>
            </span>
            <span class="block max-h-28 overflow-auto whitespace-pre-wrap break-all">
              {{ describeMongoQuery(entry.query, t) }}
            </span>
          </button>
        </div>
      </div>
    </template>
  </UPopover>
  <ChenWorkspaceModal
    v-model:open="clearOpen"
    portal
    :title="t('Chen.GoV1QueryHistory')"
    :description="t('Chen.MongoClearHistoryPrompt')"
    :ui="{ content: 'sm:max-w-md' }"
  >
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" :label="t('Common.Cancel')" @click="clearOpen = false" />
        <UButton color="error" :disabled="!history.length" :label="t('Chen.MongoConfirmClear')" @click="clearHistory" />
      </div>
    </template>
  </ChenWorkspaceModal>
</template>
