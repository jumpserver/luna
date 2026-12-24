<script setup lang="ts">
import type { ProgramRunRecord } from "./programRunRecord";
import { useResizeObserver } from "@vueuse/core";
import { computed, ref, useId, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { writeClipboardText } from "~/utils/clipboard";
import { locateInvocationArgument } from "./programRunRecord";
import { resultDisplayText, resultValueText } from "./resultGrid";
import { additionalRunOutcome, runStatusKey, runTime } from "./resultPresentation";

const props = defineProps<{ record: ProgramRunRecord; canCopy: boolean; reusable?: boolean; runnable?: boolean; historical?: boolean; liveGrid?: boolean; compact?: boolean }>();
const emit = defineEmits<{ reuse: []; rerun: []; locate: [index: number]; grid: [] }>();
const { t } = useI18n();
const toast = useToast();
async function copyText(text: string) {
  if (!props.canCopy) return;
  try {
    await writeClipboardText(text);
    toast.add({ title: t("Common.CopySuccess"), color: "success" });
  } catch {
    toast.add({ title: t("Common.CopyFailed"), color: "error" });
  }
}
const selected = ref("");
const detailsId = useId();
const detailsOpen = ref(false);
const expanded = ref(false);
watch(() => props.record.key, () => {
  selected.value = "";
  detailsOpen.value = false;
  expanded.value = false;
});
const currentInvocation = computed(() => props.record.source === "invoke" && !props.historical);
const set = computed(() => props.record.sets.find((s) => s.id === selected.value) || props.record.sets[0]);
const outcome = computed(() => additionalRunOutcome(props.record.status, props.record.outcome));
const argumentIndex = computed(() => locateInvocationArgument(props.record));
const scalar = computed(() => props.record.scalar &&
  set.value?.titleKey === "Chen.ProgramResult.function_return" && set.value.page?.columns.length === 1);
const singleScalar = computed(() => props.record.sets.length === 1 && scalar.value);
const multipleSteps = computed(() => props.record.steps.length > 1);
const compactResult = computed(() => {
  const { record } = props;
  if (!props.compact || !currentInvocation.value || !singleScalar.value || !record.draft) return undefined;
  const row = set.value?.page?.rows[0];
  if (!row) return undefined;
  const name = record.target.slice(record.target.indexOf(".") + 1);
  const args = record.draft.arguments.map((arg) => {
    if (arg.mode === "default") return "DEFAULT";
    if (arg.mode === "null") return "NULL";
    return arg.value === "DEFAULT" ? '"DEFAULT"' : resultDisplayText(arg.value ?? "");
  });
  return { call: `${name}(${args.join(", ")})`, value: row[0] };
});
const callText = useTemplateRef<HTMLElement>("callText");
const returnText = useTemplateRef<HTMLElement>("returnText");
const clipped = ref(false);
function measure() {
  if (expanded.value) return;
  clipped.value = [callText.value, returnText.value].some((el) =>
    el && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)
  );
}
useResizeObserver([callText, returnText], measure);
watch([compactResult, expanded], measure, { flush: "post" });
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
  <section
    class="space-y-2 p-3 text-xs"
    :class="[{ 'select-none': !canCopy }, compactResult ? 'min-w-0' : 'min-h-0 flex-1 overflow-auto']"
    @copy.capture="protect"
    @cut.capture="protect"
  >
    <header class="flex flex-wrap items-center gap-2 text-muted">
      <h3 v-if="compactResult" class="font-medium text-highlighted">{{ t("Chen.GoV1PreviousResult") }}</h3>
      <UBadge
        :color="record.status === 'failed' ? 'error' : record.status === 'succeeded' ? 'success' : record.status === 'unknown' ? 'warning' : 'neutral'"
        variant="soft"
        size="sm"
        :label="t(runStatusKey(record.status, record.error?.code))"
      />
      <template v-if="!currentInvocation">
        <strong class="font-medium text-highlighted">{{ t(historical ? "Chen.RunSnapshotTitle" : record.sourceKey) }}</strong>
        <span v-if="record.target" class="min-w-0 truncate" :title="record.target">{{ record.target }}</span>
      </template>
      <time class="tabular-nums">{{ runTime(record.startedAt) }}</time>
      <span v-if="outcome">{{ t(`Chen.ProgramOutcome.${outcome}`) }}</span>
    </header>
    <p v-if="record.transactionNotice">{{ t(record.transactionNotice) }} <span v-if="record.priorCommitted">{{ t("Chen.Transaction.PriorCommitted") }}</span></p>
    <p v-if="record.auditStatus === 'failed'" role="alert" class="text-error">{{ t('Chen.GoV1Audit') }} · {{ t('Chen.GoV1Audit_failed') }}</p>
    <p v-if="record.auditStatus === 'pending'" class="text-muted">{{ t('Chen.GoV1Audit_pending') }}</p>
    <p v-if="record.effectsNotice" class="text-warning">{{ t(record.effectsNotice) }}</p>
    <pre v-if="record.error" role="alert" class="rounded-md bg-error/5 px-3 py-2 font-ui-mono whitespace-pre-wrap wrap-anywhere text-error">{{ chenErrorText(record.error, t) }}</pre>
    <UButton v-if="argumentIndex >= 0 && reusable" size="xs" variant="soft" :label="t('Chen.RunLocateArgument')" @click="emit('locate', argumentIndex)" />
    <template v-if="record.status === 'succeeded'">
      <p v-if="record.sets.length === 1 && set && !scalar" class="font-medium">{{ t(set.titleKey) }}</p>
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
      <div v-if="compactResult" class="flex min-w-0 items-start gap-1">
        <code class="flex min-w-0 items-baseline gap-x-2 font-ui-mono text-sm leading-6" :class="{ 'flex-wrap': expanded }">
          <span
            ref="callText"
            :title="record.target"
            :class="expanded ? 'whitespace-pre-wrap wrap-anywhere' : 'max-h-[1lh] min-w-[8ch] overflow-hidden text-ellipsis whitespace-pre'"
          >{{ compactResult.call }}</span>
          <span class="text-muted">→</span>
          <strong
            ref="returnText"
            class="font-semibold text-highlighted"
            :class="expanded ? 'whitespace-pre-wrap wrap-anywhere' : 'max-h-[1lh] min-w-[3ch] overflow-hidden text-ellipsis whitespace-pre'"
            :title="compactResult.value === '' ? t('Chen.GoV1GridEmptyString') : t('Chen.ProgramResult.function_return')"
          >{{ resultDisplayText(compactResult.value) }}</strong>
        </code>
        <UButton
          v-if="canCopy"
          size="xs"
          color="neutral"
          variant="ghost"
          class="shrink-0"
          icon="i-lucide-copy"
          :aria-label="t('Chen.GoV1GridCopyValue')"
          :title="t('Chen.GoV1GridCopyValue')"
          @click="copyText(resultValueText(compactResult.value))"
        />
        <UButton
          v-if="clipped"
          size="xs"
          color="neutral"
          variant="ghost"
          class="shrink-0"
          :icon="expanded ? 'i-lucide-chevrons-up' : 'i-lucide-chevrons-down'"
          :aria-expanded="expanded"
          :aria-label="t(expanded ? 'Chen.GoV1Collapse' : 'Chen.GoV1Expand')"
          :title="t(expanded ? 'Chen.GoV1Collapse' : 'Chen.GoV1Expand')"
          @click="expanded = !expanded"
        />
      </div>
      <template v-else-if="set?.page">
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left">
            <thead><tr><th v-for="(column, i) in set.page.columns" :key="i" scope="col" class="border-b border-default px-2 py-1 font-medium text-highlighted">{{ scalar ? t("Chen.ProgramResult.function_return") : column.name }}</th></tr></thead>
            <tbody><tr v-for="(row, r) in set.page.rows" :key="r"><td v-for="(value, c) in row" :key="c" class="whitespace-pre-wrap border-b border-default px-2 py-1" :class="{ 'text-muted': value === null || value === '' }" :title="value === '' ? t('Chen.GoV1GridEmptyString') : undefined">{{ cell(value) }}</td></tr></tbody>
          </table>
        </div>
        <p v-if="set.page.total_rows === 0" class="text-muted">{{ t("Chen.GoV1EmptyRows") }}</p>
        <p
          v-else-if="!singleScalar || set.page.total_rows !== 1 || set.page.rows.length !== 1 || set.page.truncated || record.truncated"
          class="text-muted"
        >
          {{ t("Chen.RunSnapshotRows", { shown: set.page.rows.length, total: set.page.total_rows }) }}
        </p>
      </template>
      <p v-else-if="set?.error" role="alert" class="text-error">{{ set.error }}</p>
      <p v-else-if="set">{{ t("Chen.GoV1FetchingRows") }}</p>
      <p v-else>{{ t("Chen.GoV1NoResultSet") }}</p>
      <p v-for="(count, i) in record.affected" :key="i">{{ t("Chen.GoV1RowsAffected") }} · {{ count }}</p>
      <p v-if="record.truncated || set?.page?.truncated" class="text-warning">{{ t("Chen.ProgramTruncated") }}</p>
    </template>
    <div class="flex flex-wrap items-center gap-2">
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        :icon="detailsOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        :label="t('Chen.RunDetails')"
        :aria-expanded="detailsOpen"
        :aria-controls="detailsId"
        @click="detailsOpen = !detailsOpen"
      />
      <UButton v-if="liveGrid" size="xs" color="neutral" variant="ghost" icon="i-lucide-table" :label="t('Chen.DataView')" @click="emit('grid')" />
      <div v-if="reusable && !compactResult" class="ml-auto flex flex-wrap justify-end gap-2">
        <UButton size="xs" color="neutral" variant="ghost" :label="t('Chen.RunReuseArguments')" @click="emit('reuse')" />
        <UButton size="xs" variant="soft" icon="i-lucide-play" :disabled="!runnable" :label="t('Chen.RunAgain')" @click="emit('rerun')" />
      </div>
    </div>
    <div v-show="detailsOpen" :id="detailsId" class="space-y-2">
      <div class="flex items-start gap-2 rounded bg-elevated py-2 pr-2 pl-3">
        <div class="min-w-0 flex-1 space-y-2 py-1 wrap-anywhere">
          <pre
            v-if="record.sql && !multipleSteps && record.sql !== record.steps[0]?.sql"
            class="font-ui-mono whitespace-pre-wrap"
          >{{ record.sql }}</pre>
          <ol v-if="record.steps.length" class="space-y-2" :class="multipleSteps ? 'list-decimal pl-5' : 'list-none'">
            <li v-for="(step, i) in record.steps" :key="i">
              <pre class="font-ui-mono whitespace-pre-wrap">{{ step.sql }}</pre>
              <div class="mt-1 flex flex-wrap gap-x-3 text-muted empty:hidden">
                <span v-if="step.status && (multipleSteps || step.status !== record.status)">{{ t(`Chen.ProgramStep.${step.status}`) }}</span>
                <span v-if="step.durability">{{ t(`Chen.ProgramOutcome.${step.durability === "pending" ? "staged" : step.durability}`) }}</span>
                <span v-if="step.affected !== undefined">{{ t("Chen.GoV1RowsAffected") }} {{ step.affected }}</span>
              </div>
            </li>
          </ol>
          <span v-if="!record.sql && !record.steps.length">{{ t(record.sourceKey) }}</span>
        </div>
        <UPopover v-if="detailsOpen" :content="{ align: 'end' }">
          <UButton
            icon="i-lucide-info"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="t('Chen.BasicInfo')"
            :title="t('Chen.BasicInfo')"
          />
          <template #content>
            <dl
              class="grid max-h-[50vh] w-80 max-w-[90vw] grid-cols-[fit-content(35%)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 overflow-auto p-3 text-xs wrap-anywhere"
              :class="{ 'select-none': !canCopy }"
              @copy.capture="protect"
              @cut.capture="protect"
            >
              <template v-if="historical && record.source === 'query'">
                <dt class="text-muted">{{ t("Chen.GoV1Execution") }}</dt>
                <dd>{{ t(record.sourceKey) }}</dd>
              </template>
              <dt class="text-muted">{{ t("Chen.ProgramMode") }}</dt>
              <dd>{{ t(record.manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}</dd>
              <dt class="text-muted">{{ t("Chen.RunSession") }}</dt>
              <dd class="flex min-w-0 items-start gap-1">
                <code class="min-w-0 py-1 font-ui-mono">{{ record.consoleId }}</code>
                <UButton
                  v-if="canCopy"
                  icon="i-lucide-copy"
                  variant="ghost"
                  color="neutral"
                  size="xs"
                  class="shrink-0"
                  :aria-label="`${t('Common.Copy')} ${t('Chen.RunSession')}`"
                  :title="t('Common.Copy')"
                  @click="copyText(record.consoleId)"
                />
              </dd>
              <template v-for="(arg, i) in record.draft?.arguments" :key="i">
                <dt class="font-ui-mono text-muted">{{ record.argumentLabels?.[i] }}</dt>
                <dd class="font-ui-mono whitespace-pre-wrap">{{ arg.mode === "default" ? "DEFAULT" : arg.mode === "null" ? "NULL" : cell(arg.value ?? "") }}</dd>
              </template>
              <template v-if="record.auditStatus === 'recorded'">
                <dt class="text-muted">{{ t("Chen.GoV1Audit") }}</dt>
                <dd>{{ t("Chen.GoV1Audit_recorded") }}</dd>
              </template>
            </dl>
          </template>
        </UPopover>
      </div>
      <p v-if="record.driverAffected?.length" class="tabular-nums">
        {{ t("Chen.GoV1RowsAffected") }} · {{ record.driverAffected.join(" / ") }}
      </p>
    </div>
  </section>
</template>
