<script setup lang="ts">
import type {
  MongoPipelineExecute,
  MongoPipelineExplain,
  MongoPipelinePage,
  MongoPipelineRequest,
  MongoPipelineStage
} from "./mongoPipeline";
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { operationError } from "./mongoBson";
import MongoDocumentResults from "./MongoDocumentResults.vue";
import MongoExplainPanel from "./MongoExplainPanel.vue";
import { parsePipelineText, pipelineText, stageIsValid } from "./mongoPipeline";
import { isMongoFieldInvalid } from "./mongoQuery";

const props = withDefaults(
  defineProps<{
    connected: boolean;
    paused?: boolean;
    active?: boolean;
    execute?: MongoPipelineExecute;
    explain?: MongoPipelineExplain;
  }>(),
  { active: true }
);
const emit = defineEmits<{ dirty: [value: boolean] }>();
const { t } = useI18n();
const id = useId();
const host = ref<HTMLElement>();
const explainPanel = ref<InstanceType<typeof MongoExplainPanel>>();
const mode = ref<"stages" | "text">("stages");
const text = ref("[]");
let serial = 0;
const rows = ref<(MongoPipelineStage & { id: number })[]>([]);
const selected = ref(0);
const previewOn = ref(true);
const optionsOpen = ref(false);
const collationPlaceholder = '{ "locale": "simple" }';
const options = reactive({ collation: "", maxTimeMS: "", allowDiskUse: false });
const optionsError = computed(() => {
  if (isMongoFieldInvalid("collation", options.collation)) return "collation";
  if (isMongoFieldInvalid("maxTimeMS", options.maxTimeMS)) return "maxTimeMS";
  return undefined;
});
const optionCount = computed(
  () =>
    Number(!!options.collation.trim()) +
    Number(!!options.maxTimeMS.trim() && Number(options.maxTimeMS) !== 60000) +
    Number(options.allowDiskUse)
);
const parsed = computed(() => (mode.value === "text" ? parsePipelineText(text.value) : rows.value));
// A built pipeline is work the tab close review must protect, like an unapplied filter.
watch(
  () =>
    (mode.value === "text" ? !["", "[]"].includes(text.value.replace(/\s/g, "")) : rows.value.length > 0) ||
    !!options.collation.trim() ||
    !!options.maxTimeMS.trim() ||
    options.allowDiskUse,
  (value) => emit("dirty", value),
  { immediate: true }
);
const pipelineProblem = computed(() => {
  if (!parsed.value) return t("Chen.MongoEditor.PipelineFormat");
  const index = parsed.value.findIndex((row) => row.enabled && !stageIsValid(row.text));
  return index < 0 ? "" : t("Chen.MongoEditor.StageFormat", { index: index + 1 });
});
const selectedIndex = computed(() =>
  Math.max(
    0,
    rows.value.findIndex((row) => row.id === selected.value)
  )
);
function add() {
  rows.value.push({ id: ++serial, text: '{ "$match": {} }', enabled: true });
  selected.value = serial;
  void nextTick(() =>
    host.value?.querySelector<HTMLTextAreaElement>(`[data-stage-id="${selected.value}"] textarea`)?.focus()
  );
}
function remove(i: number) {
  const removed = rows.value.splice(i, 1)[0];
  if (removed?.id === selected.value) selected.value = rows.value[Math.min(i, rows.value.length - 1)]?.id ?? 0;
}
function move(i: number, step: number) {
  const target = i + step;
  if (target < 0 || target >= rows.value.length) return;
  const [row] = rows.value.splice(i, 1);
  if (row) rows.value.splice(target, 0, row);
}
function toMode(next: "stages" | "text") {
  if (next === mode.value) return;
  if (next === "text") {
    // Text can preserve incomplete enabled stages too. The user can finish them in either editor.
    text.value = pipelineText(rows.value, true);
  } else {
    if (!parsed.value) return;
    const index = selectedIndex.value;
    rows.value = parsed.value.map((row) => ({ ...row, id: ++serial }));
    selected.value = rows.value[Math.min(index, rows.value.length - 1)]?.id ?? 0;
  }
  mode.value = next;
}
function asRequest(preview: boolean): MongoPipelineRequest | undefined {
  if (!parsed.value || optionsError.value) return;
  const included = preview && mode.value === "stages" ? parsed.value.slice(0, selectedIndex.value + 1) : parsed.value;
  if (included.some((row) => row.enabled && !stageIsValid(row.text))) return;
  return { pipeline: pipelineText(included, false), ...options, preview };
}
const disabledStage = computed(() => mode.value === "stages" && rows.value[selectedIndex.value]?.enabled === false);
const previewRequest = computed(() => (disabledStage.value ? undefined : asRequest(true)));
const fullRequest = computed(() => asRequest(false));
const canExecute = computed(() => props.connected && props.active && !!props.execute && !!fullRequest.value);
function errorOption(cause: unknown) {
  const field = cause && typeof cause === "object" && "field" in cause ? cause.field : undefined;
  if (field === "maxTimeMS" || field === "collation") return field;
}
const previewField = ref<ReturnType<typeof errorOption>>();
const preview = shallowRef<MongoPipelinePage>();
const previewBusy = ref(false);
const previewError = ref("");
watch(
  [previewRequest, previewOn, () => props.active, () => props.connected, () => props.execute, () => props.paused],
  ([request, enabled, active, connected, execute], _, cleanup) => {
    previewBusy.value = false;
    if (props.paused) return;
    preview.value = undefined;
    previewField.value = undefined;
    previewError.value = "";
    if (!active || !enabled || !connected || !execute || !request) return;
    const controller = new AbortController();
    previewBusy.value = true;
    const timer = setTimeout(async () => {
      try {
        const result = await execute(request, controller.signal);
        if (!controller.signal.aborted) preview.value = result;
      } catch (cause) {
        if (!controller.signal.aborted) {
          previewError.value = operationError(cause, t);
          previewField.value = errorOption(cause);
        }
      } finally {
        if (!controller.signal.aborted) previewBusy.value = false;
      }
    }, 350);
    cleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  },
  { immediate: true }
);

type RunStatus = "idle" | "running" | "success" | "error" | "cancelled" | "timeout";
const status = ref<RunStatus>("idle");
const result = shallowRef<MongoPipelinePage>();
const applied = shallowRef<MongoPipelineRequest>();
const previousRun = computed(() => {
  const last = applied.value;
  const draft = fullRequest.value;
  return (
    last &&
    (!draft ||
      last.pipeline !== draft.pipeline ||
      last.collation !== draft.collation ||
      last.maxTimeMS !== draft.maxTimeMS ||
      last.allowDiskUse !== draft.allowDiskUse)
  );
});
const rawError = ref("");
const fieldError = ref<{ field: "collation" | "maxTimeMS"; value: string }>();
const activeOptionError = computed(
  () =>
    optionsError.value ||
    previewField.value ||
    (fieldError.value && options[fieldError.value.field] === fieldError.value.value
      ? fieldError.value.field
      : undefined)
);
const optionsLabel = computed(() => {
  const title = t("Chen.MongoEditor.Options");
  if (activeOptionError.value) {
    const field =
      activeOptionError.value === "collation" ? t("Chen.MongoEditor.Collation") : t("Chen.MongoEditor.MaxTime");
    return `${title} · ${field}`;
  }
  return optionCount.value ? `${title} ${optionCount.value}` : title;
});
function openOptions() {
  optionsOpen.value = !optionsOpen.value;
  if (optionsOpen.value && activeOptionError.value)
    void nextTick(() =>
      host.value?.querySelector<HTMLElement>(`[data-pipeline-option="${activeOptionError.value}"]`)?.focus()
    );
}

const pages = ref<{ cursor?: string; offset: number }[]>([{ offset: 0 }]);
const page = ref(0);
const view = ref<"list" | "json">("list");
let running: AbortController | undefined;
function stop() {
  running?.abort();
  running = undefined;
  if (status.value === "running") status.value = "cancelled";
}
async function read(request: MongoPipelineRequest, index: number) {
  if (!props.execute || !props.connected || !props.active || running) return;
  const controller = new AbortController();
  running = controller;
  result.value = undefined;
  rawError.value = "";
  fieldError.value = undefined;
  status.value = "running";
  page.value = index;
  try {
    const data = await props.execute({ ...request, cursor: pages.value[index]?.cursor }, controller.signal);
    if (controller.signal.aborted) return;
    result.value = data;
    status.value = "success";
  } catch (cause) {
    if (controller.signal.aborted) return;
    const message = operationError(cause, t);
    const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
    const field = errorOption(cause);
    if (field) fieldError.value = { field, value: request[field] };
    rawError.value = message;
    status.value =
      /^(?:50|timeout|MaxTimeMSExpired)$/i.test(code) || /exceeded time limit|operation timed out/i.test(message)
        ? "timeout"
        : "error";
  } finally {
    if (running === controller) running = undefined;
  }
}
function run() {
  if (!canExecute.value || !fullRequest.value || running) return;
  applied.value = fullRequest.value;
  pages.value = [{ offset: 0 }];
  void read(applied.value, 0);
}
function turn(step: number) {
  if (!result.value || !applied.value || running) return;
  const index = page.value + step;
  if (index < 0) return;
  if (step > 0) {
    if (!result.value.nextCursor) return;
    pages.value[index] = {
      cursor: result.value.nextCursor,
      offset: /^\d+$/.test(result.value.nextCursor)
        ? Number(result.value.nextCursor)
        : (pages.value[page.value]?.offset ?? 0) + result.value.documents.length + (result.value.skippedOversize ?? 0)
    };
  }
  void read(applied.value, index);
}
function explain() {
  const request = fullRequest.value;
  const execute = props.explain;
  if (!props.connected || !props.active || !request || !execute) return;
  void explainPanel.value?.open((signal) => execute(request, signal));
}
watch([() => props.connected, () => props.paused], ([connected, paused]) => {
  if (connected) return;
  stop();
  if (paused) return;
  result.value = undefined;
  rawError.value = "";
  fieldError.value = undefined;
  status.value = "idle";
});
onBeforeUnmount(stop);
</script>
<template>
  <section ref="host" class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto" data-mongo-pipeline>
    <header :inert="paused" class="flex flex-wrap items-center gap-1.5 border-b border-default px-3 py-1.5 text-xs">
      <strong class="mr-1 font-semibold">{{ t("Chen.MongoEditor.Pipeline") }}</strong>
      <div
        class="inline-flex rounded border border-default p-0.5"
        role="group"
        :aria-label="t('Chen.MongoEditor.EditorMode')"
      >
        <UButton
          v-for="m in ['stages', 'text'] as const"
          :key="m"
          size="xs"
          color="neutral"
          :variant="mode === m ? 'soft' : 'ghost'"
          :aria-pressed="mode === m"
          :disabled="m === 'stages' && !parsed"
          :label="m === 'stages' ? t('Chen.MongoEditor.Stages') : t('Chen.MongoEditor.Text')"
          @click="toMode(m)"
        />
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <UCheckbox v-model="previewOn" size="xs" :label="t('Chen.MongoEditor.AutoPreview')" />
        <UButton
          size="xs"
          :color="activeOptionError ? 'error' : optionCount ? 'success' : 'neutral'"
          variant="ghost"
          :icon="activeOptionError ? 'i-lucide-circle-alert' : undefined"
          :label="optionsLabel"
          :data-state="activeOptionError ? 'error' : optionCount ? 'configured' : 'default'"
          data-mongo-pipeline-options
          :trailing-icon="optionsOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :aria-expanded="optionsOpen"
          @click="openOptions"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :label="t('Chen.MongoEditor.Explain')"
          :disabled="!connected || !explainPanel || !props.explain || !fullRequest || status === 'running'"
          @click="explain"
        />
        <UButton
          size="xs"
          :icon="status === 'running' ? 'i-lucide-square' : 'i-lucide-play'"
          :label="status === 'running' ? t('Chen.Stop') : t('Chen.MongoEditor.Run')"
          :disabled="status !== 'running' && !canExecute"
          data-mongo-pipeline-run
          @click="status === 'running' ? stop() : run()"
        />
      </div>
    </header>
    <div
      v-show="optionsOpen"
      :inert="paused"
      class="flex flex-wrap items-center gap-3 border-b border-default px-3 py-2 text-xs"
    >
      <label class="flex min-w-44 flex-1 items-center gap-2">
        {{ t("Chen.MongoEditor.Collation") }}
        <UInput
          v-model="options.collation"
          size="xs"
          class="flex-1 font-ui-mono"
          :placeholder="collationPlaceholder"
          data-pipeline-option="collation"
          :aria-invalid="activeOptionError === 'collation'"
          :color="activeOptionError === 'collation' ? 'error' : 'neutral'"
        />
      </label>
      <label class="flex items-center gap-2">
        {{ t("Chen.MongoEditor.MaxTime") }}
        <UInput
          v-model="options.maxTimeMS"
          inputmode="numeric"
          class="w-24"
          size="xs"
          placeholder="60000"
          data-pipeline-option="maxTimeMS"
          :aria-invalid="activeOptionError === 'maxTimeMS'"
          :color="activeOptionError === 'maxTimeMS' ? 'error' : 'neutral'"
        />
      </label>
      <UCheckbox v-model="options.allowDiskUse" size="xs" :label="t('Chen.MongoEditor.AllowDiskUse')" />
      <p v-if="optionsError" role="status" class="text-error">
        {{ optionsError === "maxTimeMS" ? t("Chen.MongoEditor.NonNegative") : t("Chen.MongoEditor.CheckSyntax") }}
      </p>
    </div>
    <div class="pipeline-edit">
      <div :inert="paused" class="min-w-0 space-y-2 p-3">
        <template v-if="mode === 'stages'">
          <section
            v-for="(row, i) in rows"
            :key="row.id"
            :data-stage-id="row.id"
            class="rounded border border-default"
            :class="{ 'border-primary': selected === row.id }"
            @focusin="selected = row.id"
          >
            <header class="flex items-center gap-1 bg-elevated/40 px-1.5 py-1 text-xs">
              <UButton
                :label="t('Chen.MongoEditor.Stage', { index: i + 1 })"
                size="xs"
                variant="ghost"
                color="neutral"
                :aria-pressed="selected === row.id"
                @click="selected = row.id"
              />
              <USwitch
                v-model="row.enabled"
                size="xs"
                :aria-label="t('Chen.MongoEditor.EnableStage', { index: i + 1 })"
              />
              <span class="flex-1" />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-arrow-up"
                :aria-label="t('Chen.MongoEditor.MoveStageUp')"
                :disabled="!i"
                @click="move(i, -1)"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-arrow-down"
                :aria-label="t('Chen.MongoEditor.MoveStageDown')"
                :disabled="i === rows.length - 1"
                @click="move(i, 1)"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-trash-2"
                :aria-label="t('Chen.MongoEditor.DeleteStage')"
                @click="remove(i)"
              />
            </header>
            <UTextarea
              v-model="row.text"
              :rows="2"
              autoresize
              :maxrows="8"
              variant="none"
              size="sm"
              class="w-full font-ui-mono"
              :aria-label="`${t('Chen.MongoEditor.Stage', { index: i + 1 })} JSON`"
              :aria-invalid="row.enabled && !stageIsValid(row.text)"
              :disabled="!row.enabled"
              spellcheck="false"
            />
          </section>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-lucide-plus"
            :label="t('Chen.MongoEditor.AddStage')"
            @click="add"
          />
        </template>
        <template v-else>
          <label :for="id" class="text-xs font-medium">{{ t("Chen.MongoEditor.Pipeline") }} (EJSON)</label>
          <UTextarea
            :id="id"
            v-model="text"
            :rows="7"
            autoresize
            :maxrows="14"
            class="w-full font-ui-mono"
            :aria-invalid="!!pipelineProblem"
            data-mongo-pipeline-draft
            spellcheck="false"
            autocomplete="off"
          />
        </template>
        <p v-if="pipelineProblem" role="status" class="text-xs text-error">{{ pipelineProblem }}</p>
      </div>
      <aside v-if="previewOn" class="pipeline-sample min-w-0 p-3 text-xs" data-mongo-pipeline-sample>
        <h3 class="font-semibold">
          {{ mode === "stages" && rows.length ? `${t("Chen.MongoEditor.Stage", { index: selectedIndex + 1 })} · ` : ""
          }}{{ t("Chen.MongoEditor.SamplePreview") }}
        </h3>
        <p class="mb-2 text-muted">
          {{ t("Chen.MongoEditor.SampleLimit") }}
        </p>
        <p v-if="(!connected && !paused) || !execute" class="text-muted">
          {{ t("Chen.MongoEditor.SampleUnavailable") }}
        </p>
        <p v-else-if="disabledStage" role="status" class="text-muted">
          {{ t("Chen.MongoEditor.StageDisabled") }}
        </p>
        <p v-else-if="previewBusy" role="status" class="text-muted">{{ t("Chen.MongoEditor.LoadingSample") }}</p>
        <p v-else-if="previewError" role="alert" class="whitespace-pre-wrap text-error">{{ previewError }}</p>
        <p v-else-if="preview && !preview.documents.length && !preview.skippedOversize" class="text-muted">
          {{ t("Chen.MongoEditor.NoSampleMatches") }}
        </p>
        <pre
          v-else-if="preview?.documents.length"
          class="max-h-56 overflow-auto font-ui-mono whitespace-pre-wrap break-words"
          >{{ JSON.stringify(preview.documents, null, 2) }}</pre>
        <p v-if="preview?.skippedOversize" role="status" class="text-warning">
          {{ t("Chen.Mongo.Skipped", { count: preview.skippedOversize }) }}
        </p>
      </aside>
    </div>
    <div
      v-if="status !== 'idle'"
      class="flex min-h-40 flex-1 flex-col border-t border-default"
      data-mongo-pipeline-results
    >
      <div class="flex flex-wrap items-center gap-1 border-b border-default px-3 py-1.5 text-xs">
        <strong class="font-semibold">{{ t("Chen.MongoEditor.PipelineResults") }}</strong>
        <span v-if="previousRun" class="text-muted" data-mongo-pipeline-previous>
          {{ t("Chen.MongoEditor.PreviousRun") }}
        </span>
        <span class="mr-auto" />
        <template v-if="status === 'success'">
          <UButton
            v-for="v in ['list', 'json'] as const"
            :key="v"
            color="neutral"
            size="xs"
            :variant="view === v ? 'soft' : 'ghost'"
            :label="v === 'json' ? 'JSON' : t('Chen.MongoEditor.List')"
            :aria-pressed="view === v"
            @click="view = v"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-chevron-left"
            :aria-label="t('Chen.PreviousPage')"
            :disabled="!connected || page === 0"
            @click="turn(-1)"
          />
          <span>{{ page + 1 }}</span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-chevron-right"
            :aria-label="t('Chen.NextPage')"
            :disabled="!connected || !result?.nextCursor"
            @click="turn(1)"
          />
        </template>
      </div>
      <div
        v-if="status !== 'success'"
        :role="status === 'error' || status === 'timeout' ? 'alert' : 'status'"
        class="p-3 text-sm"
      >
        {{
          status === "running"
            ? t("Chen.Running")
            : status === "cancelled"
              ? t("Chen.Cancelled")
              : status === "timeout"
                ? t("Chen.MongoEditor.Timeout")
                : t("Chen.Failed")
        }}
        <pre v-if="rawError" class="mt-1 font-ui-mono text-xs whitespace-pre-wrap break-words text-error">{{
          rawError
        }}</pre>
      </div>
      <template v-else-if="result">
        <p v-if="result.hasMore && !result.nextCursor" class="px-3 py-1 text-xs text-muted">
          {{ t("Chen.MongoEditor.ResultLimit") }}
        </p>
        <p v-if="result.skippedOversize" role="status" class="px-3 py-1 text-xs text-warning">
          {{ t("Chen.Mongo.Skipped", { count: result.skippedOversize }) }}
        </p>
        <p v-if="!result.documents.length && !result.skippedOversize" class="p-3 text-sm">
          {{ t("Chen.MongoEditor.ZeroResults") }}
        </p>
        <pre
          v-else-if="result.documents.length && view === 'json'"
          class="min-h-0 flex-1 overflow-auto p-3 font-ui-mono text-xs whitespace-pre-wrap break-words"
          >{{ JSON.stringify(result.documents, null, 2) }}</pre>
        <MongoDocumentResults
          v-else-if="result.documents.length"
          :documents="result.documents"
          :offset="pages[page]?.offset || 0"
        />
      </template>
    </div>
    <p v-else-if="!execute" class="px-3 py-2 text-xs text-muted">
      {{ t("Chen.MongoEditor.ExecutionUnavailable") }}
    </p>
    <MongoExplainPanel ref="explainPanel" :connected="connected" />
  </section>
</template>
<style scoped>
[data-mongo-pipeline] {
  container-type: inline-size;
}
.pipeline-edit {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(14rem, 0.83fr);
}
.pipeline-edit:not(:has(.pipeline-sample)) {
  grid-template-columns: minmax(0, 1fr);
}
.pipeline-sample {
  border-inline-start: 1px solid var(--ui-border);
}
@container (max-width: 38rem) {
  .pipeline-edit {
    grid-template-columns: minmax(0, 1fr);
  }
  .pipeline-sample {
    border-inline-start: 0;
    border-block-start: 1px solid var(--ui-border);
  }
}
</style>
