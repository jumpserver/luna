<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { usePaneResize } from "../usePaneResize";
import { operationError } from "./mongoBson";
import { record } from "./mongoDocumentTree";

const props = defineProps<{ connected: boolean }>();
const { t } = useI18n();
const shown = ref(false);
const collapsed = ref(false);
const raw = ref(false);
const busy = ref(false);
const error = ref("");
const value = shallowRef<unknown>();
const panelId = useId();
const editorShare = ref(62);
const panel = ref<HTMLElement>();
const resize = usePaneResize({
  axis: "y",
  value: editorShare,
  min: 15,
  max: 82,
  defaultValue: 62,
  step: 4,
  pixelsPerUnit: () => (panel.value?.parentElement?.clientHeight || 0) / 100,
  enabled: computed(() => shown.value && !collapsed.value)
});
let controller: AbortController | undefined;

async function open(run: (signal: AbortSignal) => Promise<unknown>) {
  if (!props.connected) return;
  controller?.abort();
  const request = new AbortController();
  controller = request;
  shown.value = true;
  collapsed.value = false;
  raw.value = false;
  error.value = "";
  value.value = undefined;
  busy.value = true;
  try {
    const plan = await run(request.signal);
    if (!request.signal.aborted) value.value = plan;
  } catch (cause) {
    if (!request.signal.aborted) error.value = operationError(cause, t);
  } finally {
    if (controller === request) {
      controller = undefined;
      busy.value = false;
    }
  }
}
function close() {
  controller?.abort();
  controller = undefined;
  shown.value = false;
  busy.value = false;
  value.value = undefined;
  error.value = "";
}
watch(
  () => props.connected,
  (connected) => {
    if (!connected) close();
  },
  { flush: "sync" }
);
onBeforeUnmount(close);
defineExpose({ open, close });

const summary = computed(() => {
  const stages: { stage: string; index?: string; depth: number }[] = [];
  const metrics: { key: string; value: string }[] = [];
  const metricKeys = ["nReturned", "totalDocsExamined", "totalKeysExamined", "executionTimeMillis"];
  function walk(plan: unknown, depth: number) {
    if (!record(plan) || depth > 24 || stages.length >= 256) return;
    if (typeof plan.stage === "string")
      stages.push({ stage: plan.stage, index: typeof plan.indexName === "string" ? plan.indexName : undefined, depth });
    for (const key of [
      "queryPlan",
      "inputStage",
      "inputStages",
      "outerStage",
      "innerStage",
      "thenStage",
      "elseStage",
      "shards"
    ]) {
      const child = plan[key];
      if (Array.isArray(child))
        child
          .slice(0, 64)
          .forEach((entry) => walk(record(entry) && entry.winningPlan ? entry.winningPlan : entry, depth + 1));
      else if (record(child)) walk(child, depth + 1);
    }
  }
  function planner(source: Record<string, unknown>) {
    const stats = source.executionStats;
    walk(
      record(source.queryPlanner) ? source.queryPlanner.winningPlan : record(stats) ? stats.executionStages : undefined,
      0
    );
    if (record(stats) && !metrics.length) {
      for (const key of metricKeys) {
        const amount = stats[key];
        if (typeof amount === "number" || typeof amount === "string") metrics.push({ key, value: String(amount) });
        else if (record(amount)) {
          const scalar = amount.$numberInt ?? amount.$numberLong ?? amount.$numberDouble;
          if (typeof scalar === "string") metrics.push({ key, value: scalar });
        }
      }
    }
  }
  if (record(value.value)) {
    planner(value.value);
    if (Array.isArray(value.value.stages))
      for (const stage of value.value.stages) {
        if (!record(stage)) continue;
        if (record(stage.$cursor)) planner(stage.$cursor);
        else {
          const key = Object.keys(stage).find((key) => key.startsWith("$"));
          if (key) stages.push({ stage: key, depth: 0 });
        }
      }
  }
  return { stages, metrics };
});
const useRaw = computed(() => raw.value || (!summary.value.stages.length && !summary.value.metrics.length));
</script>
<template>
  <section
    v-if="shown"
    ref="panel"
    data-mongo-explain-panel
    :aria-label="t('Chen.MongoEditor.Explain')"
    class="absolute inset-x-0 bottom-0 z-20 flex min-h-0 flex-col border-t border-default bg-[var(--workspace-surface-panel)]"
    :style="{ height: collapsed ? 'var(--workspace-sub-tab-height)' : `${100 - editorShare}%` }"
  >
    <div
      v-if="!collapsed"
      role="separator"
      tabindex="0"
      aria-orientation="horizontal"
      :aria-label="t('Chen.ResizeSqlEditorResults')"
      :aria-valuenow="editorShare"
      :aria-valuemin="15"
      :aria-valuemax="82"
      class="absolute -top-1 inset-x-0 z-10 h-2 cursor-row-resize touch-none focus-visible:ring-inset focus-visible:ring-primary"
      @pointerdown="resize.begin"
      @pointermove="resize.move"
      @pointerup="resize.end"
      @pointercancel="resize.end"
      @lostpointercapture="resize.end"
      @keydown="resize.keydown"
      @dblclick="resize.reset"
    />
    <header
      class="flex h-(--workspace-sub-tab-height) shrink-0 items-center gap-2 border-b border-default px-2.5 text-xs"
    >
      <UIcon name="i-lucide-route" class="size-4 text-primary" />
      <strong class="font-semibold">{{ t("Chen.MongoEditor.Explain") }}</strong>
      <span v-if="record(value) && value.previewSimulation === true" class="text-muted">
        {{ t("Chen.MongoDetails.SimulatedPlan") }}
      </span>
      <span class="mr-auto" />
      <UButton
        v-if="!collapsed && !busy && !error && (summary.stages.length || summary.metrics.length)"
        size="xs"
        variant="ghost"
        color="neutral"
        :aria-pressed="raw"
        :label="raw ? t('Chen.MongoDetails.PlanSummary') : 'JSON'"
        @click="raw = !raw"
      />
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        :icon="collapsed ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
        :aria-label="collapsed ? t('Chen.MongoDetails.ExpandPlan') : t('Chen.MongoDetails.CollapsePlan')"
        :aria-expanded="!collapsed"
        :aria-controls="panelId"
        @click="collapsed = !collapsed"
      />
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-lucide-x"
        :aria-label="t('Common.Close')"
        @click="close"
      />
    </header>
    <div v-show="!collapsed" :id="panelId" class="min-h-0 flex-1 overflow-auto p-3 text-xs">
      <p v-if="busy" role="status">{{ t("Chen.MongoDetails.LoadingPlan") }}</p>
      <p v-else-if="error" role="alert" class="whitespace-pre-wrap break-words text-error">{{ error }}</p>
      <pre v-else-if="useRaw" class="font-ui-mono whitespace-pre-wrap break-words">{{
        JSON.stringify(value, null, 2)
      }}</pre>
      <template v-else>
        <dl v-if="summary.metrics.length" class="mb-2 flex flex-wrap gap-x-4 gap-y-1">
          <div v-for="m in summary.metrics" :key="m.key" class="flex gap-1.5">
            <dt class="text-muted">{{ m.key }}</dt>
            <dd class="font-ui-mono">{{ m.value }}</dd>
          </div>
        </dl>
        <ul class="font-ui-mono">
          <li
            v-for="(stage, i) in summary.stages"
            :key="i"
            class="py-0.5"
            :style="{ paddingInlineStart: `${stage.depth * 12}px` }"
          >
            {{ stage.stage }}
            <span v-if="stage.index" class="text-muted">{{ stage.index }}</span>
          </li>
        </ul>
      </template>
    </div>
  </section>
</template>
