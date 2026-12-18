<script setup lang="ts">
import type { MongoCollectionMetadata } from "../mongo/mongoBson";
import type { MongoSource } from "../mongo/mongoSource";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps<{
  section: "schema" | "indexes" | "validation";
  database: string;
  collection: string;
  active: boolean;
  connected: boolean;
  metadata?: MongoCollectionMetadata;
  readSample: MongoSource["sample"];
  errorMessage?: string;
}>();
const emit = defineEmits<{ sampled: [fields: string[]]; retry: [] }>();
const { t } = useI18n();
const sample = shallowRef<Awaited<ReturnType<MongoSource["sample"]>>>();
const search = ref("");
const error = ref("");
const sampling = ref(false);
let controller: AbortController | undefined;
const layout = ref<"overview" | "tree">("overview");
const selected = ref("");
const collapsed = ref(new Set<string>());
const branches = computed(
  () =>
    new Set(
      (sample.value?.fields ?? []).flatMap((path) => {
        const parts = path.split(".");
        return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("."));
      })
    )
);
const fields = computed(() => {
  const text = search.value.trim().toLowerCase();
  const all = sample.value?.schema ?? [];
  const matching = all.filter(
    (field) => field.path.toLowerCase().includes(text) || field.types.some((type) => type.toLowerCase().includes(text))
  );
  if (layout.value === "overview") return matching;
  const visible = new Set<string>();
  for (const field of matching) {
    const ancestors = field.path.split(".");
    for (let i = 0; i < ancestors.length; i++) {
      const path = ancestors.slice(0, i + 1).join(".");
      visible.add(path);
      if (!text && collapsed.value.has(path)) break;
    }
  }
  return all
    .filter((f) => visible.has(f.path))
    .sort((a, b) => {
      const x = a.path.split(".");
      const y = b.path.split(".");
      for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]!.localeCompare(y[i]!);
      return x.length - y.length;
    });
});
const detail = computed(() => fields.value.find((field) => field.path === selected.value));
function toggleBranch(path: string) {
  if (collapsed.value.has(path)) collapsed.value.delete(path);
  else collapsed.value.add(path);
}
const ratio = (count: number, total: number) => (total ? Math.round((count / total) * 100) : 0);

function cancel() {
  controller?.abort();
  controller = undefined;
  sampling.value = false;
}
async function analyze() {
  if (!props.active || props.section !== "schema" || !props.connected || sampling.value) return;
  const request = new AbortController();
  controller = request;
  sampling.value = true;
  error.value = "";
  try {
    const result = await props.readSample(props.database, props.collection, request.signal);
    if (!request.signal.aborted) {
      sample.value = result;
      if (!result.fields.includes(selected.value)) selected.value = "";
      emit("sampled", result.fields);
    }
  } catch (cause) {
    if (!request.signal.aborted) {
      sample.value = undefined;
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (controller === request) {
      sampling.value = false;
      controller = undefined;
    }
  }
}
watch(
  () => props.active,
  (active) => {
    if (!active) cancel();
  },
  { flush: "sync" }
);
watch(
  [() => props.database, () => props.collection, () => props.connected && !!props.metadata],
  () => {
    cancel();
    sample.value = undefined;
    search.value = "";
    selected.value = "";
    collapsed.value.clear();
    error.value = "";
  },
  { flush: "sync" }
);
onBeforeUnmount(cancel);
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto text-xs" :data-mongo-details="section">
    <p v-if="!connected || (!metadata && section !== 'schema')" role="status" class="p-4 text-muted">
      {{
        errorMessage || (connected ? t("Chen.MongoDetails.MetadataUnavailable") : t("Chen.MongoDetails.Disconnected"))
      }}
      <UButton
        v-if="errorMessage && connected"
        size="xs"
        variant="ghost"
        :label="t('Chen.Retry')"
        @click="emit('retry')"
      />
    </p>
    <template v-else-if="section === 'schema'">
      <div class="flex flex-wrap items-center gap-2 border-b border-default px-3 py-2">
        <UButton
          type="button"
          size="xs"
          variant="soft"
          icon="i-lucide-scan-search"
          :label="sample ? t('Chen.MongoDetails.Resample') : t('Chen.MongoDetails.AnalyzeFields')"
          :loading="sampling"
          :disabled="!active || sampling"
          data-mongo-sample
          @click="analyze"
        />
        <span class="text-muted" role="status">
          {{
            sample
              ? t("Chen.MongoDetails.SampleCount", { documents: sample.sampled, fields: sample.fields.length })
              : t("Chen.MongoDetails.SampleHint")
          }}
        </span>
        <div
          v-if="sample?.schema.length"
          class="inline-flex rounded border border-default p-0.5"
          role="group"
          :aria-label="t('Chen.MongoDetails.FieldLayout')"
        >
          <UButton
            v-for="option in ['overview', 'tree'] as const"
            :key="option"
            size="xs"
            color="neutral"
            :variant="layout === option ? 'soft' : 'ghost'"
            :label="option === 'tree' ? t('Chen.MongoDetails.Tree') : t('Chen.GoOverviewTitle')"
            :aria-pressed="layout === option"
            @click="layout = option"
          />
        </div>
        <UInput
          v-if="sample?.schema.length"
          v-model="search"
          type="search"
          size="xs"
          icon="i-lucide-search"
          class="ml-auto w-56 max-w-full"
          :placeholder="t('Chen.MongoDetails.SearchPath')"
          :aria-label="t('Chen.MongoDetails.SearchPath')"
        />
      </div>
      <p v-if="error" role="alert" class="px-3 py-2 text-error">{{ error }}</p>
      <div v-if="fields.length && sample" class="schema-browser" :class="{ 'with-detail': detail }">
        <div class="min-w-0 overflow-auto">
          <table data-mongo-schema-table class="w-full text-start">
            <thead class="border-b border-default text-muted">
              <tr>
                <th scope="col" class="px-3 py-2 text-start font-medium">{{ t("Chen.MongoDetails.FieldPath") }}</th>
                <th scope="col" class="px-2 py-2 text-start font-medium">{{ t("Chen.MongoDetails.BsonType") }}</th>
                <th scope="col" class="px-2 py-2 text-end font-medium">{{ t("Chen.MongoDetails.Presence") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="field in fields"
                :key="field.path"
                class="border-b border-default"
                :class="{ 'bg-elevated': field.path === detail?.path }"
              >
                <td class="px-2 py-1">
                  <div
                    class="flex items-center"
                    :style="{
                      paddingInlineStart: layout === 'tree' ? `${(field.path.split('.').length - 1) * 12}px` : undefined
                    }"
                  >
                    <UButton
                      v-if="layout === 'tree' && branches.has(field.path)"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="collapsed.has(field.path) && !search ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
                      :aria-expanded="!!search || !collapsed.has(field.path)"
                      :disabled="!!search"
                      :aria-label="
                        collapsed.has(field.path)
                          ? t('Chen.MongoDetails.ExpandField', { path: field.path })
                          : t('Chen.MongoDetails.CollapseField', { path: field.path })
                      "
                      @click="toggleBranch(field.path)"
                    />
                    <span v-else-if="layout === 'tree'" class="w-5 shrink-0" />
                    <button
                      type="button"
                      :data-schema-field="field.path"
                      :title="field.path"
                      :aria-pressed="field.path === detail?.path"
                      class="rounded px-1 py-0.5 text-start font-ui-mono break-all hover:text-primary focus-visible:ring-1 focus-visible:ring-primary"
                      @click="selected = field.path"
                    >
                      {{ layout === "tree" ? field.path.split(".").at(-1) : field.path }}
                    </button>
                  </div>
                </td>
                <td class="px-2 py-1">{{ field.types.join(" / ") }}</td>
                <td class="px-2 py-1 text-end tabular-nums">{{ ratio(field.seen, sample.sampled) }}%</td>
              </tr>
            </tbody>
          </table>
        </div>
        <aside v-if="detail" data-mongo-schema-detail class="schema-detail min-w-0 space-y-3 p-3">
          <header class="flex items-center gap-1">
            <strong class="mr-auto break-all font-ui-mono text-sm">{{ detail.path }}</strong>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-x"
              :aria-label="t('Chen.MongoDetails.CloseField')"
              @click="selected = ''"
            />
          </header>
          <p>
            {{ t("Chen.MongoDetails.FieldPresence") }}
            <b class="tabular-nums">
              {{ detail.seen }} / {{ sample.sampled }} ({{ ratio(detail.seen, sample.sampled) }}%)
            </b>
          </p>
          <div>
            <h4 class="mb-1 font-medium">{{ t("Chen.MongoDetails.BsonCounts") }}</h4>
            <dl>
              <div v-for="entry in detail.typeCounts" :key="entry.type" class="stat-row">
                <dt class="truncate">{{ entry.type }}</dt>
                <dd class="flex items-center gap-2">
                  <progress
                    :value="entry.count"
                    :max="detail.typeCounts.reduce((sum, t) => sum + t.count, 0)"
                    :aria-label="entry.type"
                    class="h-1.5 min-w-4 flex-1 accent-primary"
                  />
                  <span>{{ entry.count }}</span>
                </dd>
              </div>
            </dl>
          </div>
          <div v-if="detail.commonValues?.length" data-schema-values>
            <h4 class="mb-1 font-medium">{{ t("Chen.MongoDetails.ValueCounts") }}</h4>
            <dl>
              <div v-for="entry in detail.commonValues" :key="entry.label" class="flex justify-between gap-2 py-0.5">
                <dt class="break-all font-ui-mono">{{ entry.label }}</dt>
                <dd class="tabular-nums">{{ entry.count }}</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
      <p v-else-if="sample" role="status" class="p-3 text-muted">
        {{ sample.schema.length ? t("Chen.MongoDetails.NoMatchingFields") : t("Chen.MongoDetails.NoSampleFields") }}
      </p>
    </template>
    <table v-else-if="section === 'indexes' && metadata?.indexCount !== undefined" class="w-full text-start">
      <thead class="border-b border-default text-muted">
        <tr>
          <th scope="col" class="px-3 py-2 text-start font-medium">{{ t("Chen.IndexName") }}</th>
          <th scope="col" class="px-3 py-2 text-start font-medium">{{ t("Chen.MongoDetails.IndexKeys") }}</th>
          <th scope="col" class="px-3 py-2 text-start font-medium">{{ t("Chen.Unique") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="index in metadata?.indexes" :key="index.name" class="border-b border-default">
          <td class="px-3 py-1.5 font-ui-mono">{{ index.name }}</td>
          <td class="px-3 py-1.5 font-ui-mono">{{ JSON.stringify(index.key) }}</td>
          <td class="px-3 py-1.5">{{ index.unique ? t("Chen.Yes") : t("Chen.No") }}</td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="section === 'validation' && metadata?.validator" class="p-3">
      <p v-if="metadata.validationLevel || metadata.validationAction" class="mb-2 text-xs text-muted">
        {{
          [
            metadata.validationLevel && `validationLevel · ${metadata.validationLevel}`,
            metadata.validationAction && `validationAction · ${metadata.validationAction}`
          ]
            .filter(Boolean)
            .join(" / ")
        }}
      </p>
      <pre class="font-ui-mono">{{ JSON.stringify(metadata.validator, null, 2) }}</pre>
    </div>
    <p v-else-if="section === 'validation' && metadata?.validator === null" class="p-3 text-muted">
      {{ t("Chen.MongoDetails.NoValidation") }}
    </p>
    <p v-else role="status" class="p-3 text-muted">
      {{ t("Chen.MongoDetails.MetadataDenied") }}
    </p>
  </section>
</template>

<style scoped>
[data-mongo-details="schema"] {
  container-type: inline-size;
}
.schema-browser {
  display: grid;
  align-items: start;
  min-width: 0;
}
.schema-browser.with-detail {
  grid-template-columns: minmax(0, 1fr) minmax(15rem, 0.62fr);
}
.schema-detail {
  border-inline-start: 1px solid var(--ui-border);
}
.stat-row {
  display: grid;
  grid-template-columns: minmax(5rem, 1fr) 1fr;
  gap: 0.5rem;
  align-items: center;
  padding: 0.125rem 0;
}
@container (max-width:42rem) {
  .schema-browser.with-detail {
    grid-template-columns: minmax(0, 1fr);
  }
  .schema-detail {
    order: -1;
    border-inline-start: 0;
    border-block-end: 1px solid var(--ui-border);
  }
}
.stat-row progress {
  appearance: none;
  overflow: hidden;
  border: 0;
  border-radius: 2px;
  background: var(--ui-border);
}
.stat-row progress::-webkit-progress-bar {
  background: var(--ui-border);
}
.stat-row progress::-webkit-progress-value {
  background: var(--ui-primary);
}
.stat-row progress::-moz-progress-bar {
  background: var(--ui-primary);
}
</style>
