<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { runStatusKey } from "./resultPresentation";
import type { ProgramRunRecord } from "./programRunRecord";
defineProps<{ records: ProgramRunRecord[]; canCopy: boolean }>();
const emit = defineEmits<{ select: [record: ProgramRunRecord] }>();
const { t } = useI18n();
</script>
<template>
  <div class="min-h-0 flex-1 space-y-2 overflow-auto p-2 text-xs" :class="{ 'select-none': !canCopy }" @copy.capture="(event) => !canCopy && event.preventDefault()">
    <p v-if="!records.length" class="text-muted">{{ t("Chen.GoV1HistoryEmpty") }}</p>
    <div v-for="record in records" :key="record.key" class="flex flex-wrap items-center gap-2 border-b border-default py-1">
      <time>{{ new Date(record.startedAt).toLocaleTimeString() }}</time>
      <span>{{ t(record.sourceKey) }}</span><span :title="record.consoleId">{{ t('Chen.RunSession') }} {{ record.consoleId.slice(0, 8) }}</span><strong>{{ record.target }}</strong><span>{{ t(runStatusKey(record.status, record.error?.code)) }}</span>
      <UButton size="xs" variant="ghost" :label="t('Chen.RunSnapshot')" @click="emit('select', record)" />
      <slot name="actions" :record="record" />
    </div>
  </div>
</template>
