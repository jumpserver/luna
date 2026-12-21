<script setup lang="ts">
import type { ProgramRunRecord } from "./programRunRecord";
import { useI18n } from "vue-i18n";
import { runStatusKey, runTime } from "./resultPresentation";
defineProps<{ records: ProgramRunRecord[]; canCopy: boolean }>();
const emit = defineEmits<{ select: [record: ProgramRunRecord] }>();
const { t } = useI18n();
</script>
<template>
  <div class="min-h-0 flex-1 space-y-2 overflow-auto p-2 text-xs" :class="{ 'select-none': !canCopy }" @copy.capture="(event) => !canCopy && event.preventDefault()">
    <p v-if="!records.length" class="text-muted">{{ t("Chen.GoV1HistoryEmpty") }}</p>
    <div v-for="record in records" :key="record.key" class="flex flex-wrap items-center gap-2 border-b border-default py-1">
      <time>{{ runTime(record.startedAt) }}</time>
      <span>{{ t(record.sourceKey) }}</span><span :title="record.consoleId">{{ t('Chen.RunSession') }} {{ record.consoleId.slice(0, 8) }}</span><strong>{{ record.target }}</strong><span>{{ t(runStatusKey(record.status, record.error?.code)) }}</span>
      <UButton size="xs" variant="ghost" :label="t('Chen.RunSnapshot')" @click="emit('select', record)" />
      <slot name="actions" :record="record" />
      <code v-if="record.sql" class="block w-full truncate font-ui-mono text-muted" :title="record.sql">{{ record.sql }}</code>
    </div>
  </div>
</template>
