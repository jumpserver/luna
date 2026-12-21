<script setup lang="ts">
import type { ProgramRunRecord } from "./programRunRecord";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { writeClipboardText } from "~/utils/clipboard";
import { locateInvocationArgument } from "./programRunRecord";
import { additionalRunOutcome, runStatusKey, runTime } from "./resultPresentation";

const props = defineProps<{ record: ProgramRunRecord; canCopy: boolean; reusable?: boolean; runnable?: boolean; historical?: boolean; liveGrid?: boolean }>();
const emit = defineEmits<{ reuse: []; rerun: []; locate: [index: number]; grid: [] }>();
const { t } = useI18n();
const toast = useToast();
async function copySession() {
  if (!props.canCopy) return;
  try {
    await writeClipboardText(props.record.consoleId);
    toast.add({ title: t("Common.CopySuccess"), color: "success" });
  } catch {
    toast.add({ title: t("Common.CopyFailed"), color: "error" });
  }
}
const selected = ref("");
watch(() => props.record.key, () => { selected.value = ""; });
const set = computed(() => props.record.sets.find((s) => s.id === selected.value) || props.record.sets[0]);
const outcome = computed(() => additionalRunOutcome(props.record.status, props.record.outcome));
const argumentIndex = computed(() => locateInvocationArgument(props.record));
const scalar = computed(() => props.record.scalar &&
  set.value?.titleKey === "Chen.ProgramResult.function_return" && set.value.page?.columns.length === 1);
function protect(event: ClipboardEvent) {
  if (!props.canCopy) event.preventDefault();
}
function cell(value: unknown) {
  if (value === null) return "NULL";
  if (value === "") return "''";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
</script>

<template>
  <section class="min-h-0 flex-1 space-y-2 overflow-auto p-3 text-xs" :class="{ 'select-none': !canCopy }" @copy.capture="protect" @cut.capture="protect">
    <header class="flex flex-wrap items-center gap-2 text-muted">
      <UBadge
        :color="record.status === 'failed' ? 'error' : record.status === 'succeeded' ? 'success' : record.status === 'unknown' ? 'warning' : 'neutral'"
        variant="soft"
        size="sm"
        :label="t(runStatusKey(record.status, record.error?.code))"
      />
      <strong class="text-highlighted">{{ t(historical ? "Chen.RunSnapshotTitle" : record.sourceKey) }}</strong>
      <span v-if="record.target" class="min-w-0 truncate" :title="record.target">{{ record.target }}</span>
      <time class="border-l border-default pl-2 tabular-nums">{{ runTime(record.startedAt) }}</time>
      <span v-if="outcome">{{ t(`Chen.ProgramOutcome.${outcome}`) }}</span>
      <span class="border-l border-default pl-2">{{ t(record.manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}</span>
      <span class="inline-flex items-center gap-1 border-l border-default pl-2" :title="record.consoleId">
        {{ t("Chen.RunSession") }} <code>{{ record.consoleId.slice(0, 8) }}</code>
        <UButton
          v-if="canCopy"
          icon="i-lucide-copy"
          variant="ghost"
          color="neutral"
          size="xs"
          :aria-label="`${t('Common.Copy')} ${t('Chen.RunSession')}`"
          :title="record.consoleId"
          @click="copySession"
        />
      </span>
    </header>
    <p v-if="record.transactionNotice">{{ t(record.transactionNotice) }} <span v-if="record.priorCommitted">{{ t("Chen.Transaction.PriorCommitted") }}</span></p>
    <p v-if="record.auditStatus === 'failed'" role="alert" class="text-error">{{ t('Chen.GoV1Audit') }} · {{ t('Chen.GoV1Audit_failed') }}</p>
    <p v-if="record.effectsNotice" class="text-warning">{{ t(record.effectsNotice) }}</p>
    <pre v-if="record.error" role="alert" class="rounded-md bg-error/5 px-3 py-2 font-ui-mono whitespace-pre-wrap wrap-anywhere text-error">{{ chenErrorText(record.error, t) }}</pre>
    <UButton v-if="argumentIndex >= 0 && reusable" size="xs" variant="soft" :label="t('Chen.RunLocateArgument')" @click="emit('locate', argumentIndex)" />
    <template v-if="record.status === 'succeeded'">
      <p v-if="record.sets.length === 1 && set" class="font-medium">{{ t(set.titleKey) }}</p>
      <nav v-if="record.sets.length > 1" :aria-label="t('Chen.GoV1Result')" class="flex flex-wrap gap-1">
        <UButton
          v-for="item in record.sets"
          :key="item.id"
          size="xs"
          :aria-pressed="item.id === set?.id"
          :variant="item.id === set?.id ? 'soft' : 'ghost'"
          :label="t(item.titleKey) + (item.ordinal ? ` ${item.ordinal}` : '')"
          @click="selected = item.id"
        />
      </nav>
      <template v-if="set?.page">
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left">
            <thead><tr><th v-for="(column, i) in set.page.columns" :key="i" class="border-b border-default px-2 py-1">{{ scalar ? t("Chen.ProgramResult.function_return") : column.name }}</th></tr></thead>
            <tbody><tr v-for="(row, r) in set.page.rows" :key="r"><td v-for="(value, c) in row" :key="c" class="whitespace-pre-wrap border-b border-default px-2 py-1" :class="{ 'text-muted': value === null || value === '' }" :title="value === '' ? t('Chen.GoV1GridEmptyString') : undefined">{{ cell(value) }}</td></tr></tbody>
          </table>
        </div>
        <p>{{ set.page.total_rows === 0 ? t("Chen.GoV1EmptyRows") : t("Chen.RunSnapshotRows", { shown: set.page.rows.length, total: set.page.total_rows }) }}</p>
      </template>
      <p v-else-if="set?.error" role="alert" class="text-error">{{ set.error }}</p>
      <p v-else-if="set">{{ t("Chen.GoV1FetchingRows") }}</p>
      <p v-else>{{ t("Chen.GoV1NoResultSet") }}</p>
      <p v-for="(count, i) in record.affected" :key="i">{{ t("Chen.GoV1RowsAffected") }} · {{ count }}</p>
      <p v-if="record.truncated">{{ t("Chen.ProgramTruncated") }}</p>
    </template>
    <details :key="record.key" class="group space-y-1">
      <summary class="flex cursor-pointer list-none items-center gap-1 font-medium text-muted hover:text-highlighted">
        <UIcon name="i-lucide-chevron-right" class="size-3.5 group-open:rotate-90" aria-hidden="true" />
        {{ t("Chen.RunDetails") }}
      </summary>
      <p v-if="historical">{{ t(record.sourceKey) }}</p>
      <p v-for="(arg, i) in record.draft?.arguments" :key="i">
        {{ record.argumentLabels?.[i] }} =
        {{ arg.mode === "default" ? "DEFAULT" : arg.mode === "null" ? "NULL" : cell(arg.value ?? "") }}
      </p>
      <p v-if="record.auditStatus && record.auditStatus !== 'failed'">
        {{ t("Chen.GoV1Audit") }} · {{ t(`Chen.GoV1Audit_${record.auditStatus}`) }}
      </p>
      <p v-if="record.driverAffected?.length">
        {{ t("Chen.GoV1RowsAffected") }} · {{ record.driverAffected.join(" / ") }}
      </p>
      <pre class="whitespace-pre-wrap break-words">{{ record.sql }}</pre>
      <ol v-if="record.steps.length" class="list-decimal space-y-1 pl-5">
        <li v-for="(step, i) in record.steps" :key="i">
          <pre class="whitespace-pre-wrap">{{ step.sql }}</pre>
          <span v-if="step.status">{{ t(`Chen.ProgramStep.${step.status}`) }}</span>
          <span v-if="step.durability">
            · {{ t(`Chen.ProgramOutcome.${step.durability === "pending" ? "staged" : step.durability}`) }}
          </span>
          <span v-if="step.affected !== undefined">· {{ t("Chen.GoV1RowsAffected") }} {{ step.affected }}</span>
        </li>
      </ol>
    </details>
    <UButton v-if="liveGrid" size="xs" variant="ghost" icon="i-lucide-table" :label="t('Chen.DataView')" @click="emit('grid')" />
    <div v-if="reusable" class="flex flex-wrap gap-2">
      <UButton size="xs" variant="soft" :label="t('Chen.RunReuseArguments')" @click="emit('reuse')" />
      <UButton size="xs" variant="outline" :disabled="!runnable" :label="t('Chen.RunAgain')" @click="emit('rerun')" />
    </div>
  </section>
</template>
