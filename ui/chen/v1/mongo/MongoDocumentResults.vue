<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import MongoDocumentNode from "./MongoDocumentNode.vue";
import {
  bsonScalar,
  documentKeys,
  expansionPlan,
  fieldValue,
  initialFieldCount,
  maxPageDocuments,
  pathKey,
  record
} from "./mongoDocumentTree";

const props = withDefaults(
  defineProps<{
    documents: readonly unknown[];
    state?: "ready" | "loading" | "error" | "unavailable";
    message?: string;
    offset?: number;
    canCopy?: boolean;
    canFilterPath?: (path: string[]) => boolean;
    editingRow?: number;
    toolbarTarget?: HTMLElement | null;
  }>(),
  { state: "ready", offset: 0, canCopy: false }
);
const emit = defineEmits<{
  edit: [row: number, path: string[]];
  copy: [doc: unknown];
  filter: [condition: { path: string; value: unknown }];
}>();
const { t } = useI18n();
const opened = ref(new Set<string>());
const limits = ref(new Map<string, number>());
const requestedBulk = ref(false);
const plan = computed(() => expansionPlan(props.state === "ready" ? props.documents : []));
const allOpen = computed(
  () => plan.value.opened.size > 0 && [...plan.value.opened].every((key) => opened.value.has(key))
);
const actionLabel = computed(() => (allOpen.value ? t("Tree.CollapseAll") : t("Tree.ExpandAll")));
const visible = computed(() => (props.state === "ready" ? props.documents.slice(0, maxPageDocuments) : []));
const status = computed(
  () =>
    props.message ||
    {
      loading: t("Chen.MongoDetails.LoadingDocuments"),
      unavailable: t("Chen.MongoDetails.ReadUnavailable"),
      error: t("Chen.MongoDetails.ReadFailed"),
      ready: t("Chen.MongoDetails.NoDocuments")
    }[props.state]
);
const scroll = ref<HTMLElement>();
watch(
  [() => props.documents, () => props.state, () => props.offset],
  () => {
    opened.value = new Set(visible.value.length ? [pathKey(0, [])] : []);
    limits.value = new Map();
    requestedBulk.value = false;
    if (scroll.value) scroll.value.scrollTop = 0;
  },
  { immediate: true, flush: "sync" }
);

function toggle(key: string) {
  if (opened.value.has(key)) opened.value.delete(key);
  else opened.value.add(key);
}
function toggleAll() {
  if (!visible.value.length) return;
  if (allOpen.value) {
    opened.value.clear();
    requestedBulk.value = false;
  } else {
    opened.value = new Set(plan.value.opened);
    limits.value = new Map(plan.value.limits);
    requestedBulk.value = true;
  }
}
function more(key: string) {
  limits.value.set(key, (limits.value.get(key) ?? initialFieldCount) + initialFieldCount);
}
function topFields(doc: unknown, key: string) {
  return documentKeys(doc, (limits.value.get(key) ?? 24) + 1);
}
function documentId(doc: unknown) {
  const id = fieldValue(doc, "_id");
  if (id == null) return "";
  const scalar = bsonScalar(id);
  return (scalar ? scalar.text : typeof id === "object" ? (Array.isArray(id) ? "Array" : "Object") : String(id)).slice(
    0,
    90
  );
}
function summary(doc: unknown) {
  const key = documentKeys(doc, 24).find((name) => name !== "_id" && typeof fieldValue(doc, name) === "string");
  return key ? String(fieldValue(doc, key)).slice(0, 90) : "";
}
function edit(event: MouseEvent, row: number) {
  const target = event.target instanceof Element ? event.target.closest("[data-mongo-path]") : null;
  emit("edit", row, target ? JSON.parse(target.getAttribute("data-mongo-path") || "[]") : []);
}
function clipboard(event: Event) {
  if (!props.canCopy || props.state !== "ready") {
    event.preventDefault();
    event.stopPropagation();
  }
}
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    data-mongo-document-results
    @copy.capture="clipboard"
    @cut.capture="clipboard"
    @dragstart.capture="clipboard"
  >
    <Teleport :to="toolbarTarget || 'body'" :disabled="!toolbarTarget">
      <div class="flex shrink-0 items-center" :class="!toolbarTarget && 'min-h-8 border-b border-default px-2'">
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="allOpen ? 'i-lucide-fold-vertical' : 'i-lucide-unfold-vertical'"
          :label="actionLabel"
          :title="actionLabel"
          :aria-label="actionLabel"
          :aria-pressed="allOpen"
          :disabled="state !== 'ready' || !plan.opened.size"
          data-mongo-expand-all
          @click="toggleAll"
        />
      </div>
    </Teleport>
    <p v-if="requestedBulk && plan.limited" role="status" class="px-3 py-1 text-xs text-muted">
      {{ t("Chen.MongoDetails.ExpansionLimit") }}
    </p>
    <div
      v-if="!visible.length"
      class="flex min-h-0 flex-1 items-center justify-center px-4 py-5 text-center text-xs text-muted"
      :role="state === 'error' ? 'alert' : 'status'"
    >
      {{ status }}
    </div>
    <div v-else ref="scroll" class="min-h-0 min-w-0 flex-1 overflow-auto" data-mongo-documents>
      <article
        v-for="(doc, i) in visible"
        :key="i"
        class="group border-b border-default"
        data-mongo-document
        @dblclick="edit($event, i)"
        @keydown.f2.prevent="emit('edit', i, [])"
      >
        <div
          class="flex min-h-8 items-center gap-2 px-2 hover:bg-[var(--app-state-hover)]"
          :class="{ 'bg-[var(--data-grid-row-striped)]': opened.has(pathKey(i, [])) }"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-1 text-left font-ui-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary"
            :aria-expanded="opened.has(pathKey(i, []))"
            :aria-label="t('Chen.MongoDetails.DocumentNumber', { number: offset + i + 1 })"
            data-mongo-document-toggle
            @click="toggle(pathKey(i, []))"
          >
            <UIcon
              :name="opened.has(pathKey(i, [])) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              class="size-3.5 shrink-0 text-muted"
            />
            <span class="min-w-5 shrink-0 text-right tabular-nums text-muted">{{ offset + i + 1 }}</span>
            <span v-if="documentId(doc)" class="shrink-0 text-muted">_id</span>
            <span class="min-w-0 truncate" :class="documentId(doc) ? 'text-[var(--syntax-type)]' : 'text-muted'">
              {{ documentId(doc) || t("Chen.MongoDetails.Document") }}
            </span>
            <span class="ml-1 hidden min-w-0 truncate text-muted sm:inline">{{ summary(doc) }}</span>
          </button>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-copy"
            class="shrink-0"
            :aria-label="t('Chen.MongoDetails.CopyDocument')"
            :title="canCopy ? t('Chen.MongoDetails.CopyDocument') : t('Chen.MongoDetails.CopyDenied')"
            :disabled="!canCopy"
            data-mongo-copy
            @click="canCopy && emit('copy', doc)"
          />
        </div>
        <slot v-if="editingRow === i" name="editor" />
        <div v-if="opened.has(pathKey(i, []))" class="py-1.5 pr-3 pl-8 font-ui-mono" data-mongo-fields>
          <MongoDocumentNode
            v-for="field in topFields(doc, pathKey(i, [])).slice(0, limits.get(pathKey(i, [])) ?? 24)"
            :key="field"
            :name="field"
            :value="fieldValue(doc, field)"
            :row="i"
            :path="[field]"
            :opened-paths="opened"
            :limits="limits"
            :can-filter-path="canFilterPath"
            @toggle="toggle"
            @more="more"
            @filter="emit('filter', $event)"
          />
          <button
            v-if="topFields(doc, pathKey(i, [])).length > (limits.get(pathKey(i, [])) ?? 24)"
            type="button"
            class="rounded px-2 text-xs text-primary focus-visible:ring-2"
            @click="limits.set(pathKey(i, []), (limits.get(pathKey(i, [])) ?? 24) + 24)"
          >
            {{ t("Chen.MongoEditor.MoreFields") }}
          </button>
          <span v-if="!record(doc) && !Array.isArray(doc)" class="text-xs text-muted">
            {{ t("Chen.MongoDetails.NotBson") }}
          </span>
        </div>
      </article>
      <p v-if="documents.length > maxPageDocuments" role="status" class="p-2 text-xs text-muted">
        {{ t("Chen.MongoDetails.PageLimit", { count: maxPageDocuments }) }}
      </p>
    </div>
  </section>
</template>
