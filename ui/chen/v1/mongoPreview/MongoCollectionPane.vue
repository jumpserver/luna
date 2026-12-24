<script setup lang="ts">
import type { GoRows } from "../api";
import type { MongoCollectionMetadata, MongoDocument, MongoPage } from "../mongo/mongoBson";
import type { MongoQueryDraft, MongoQueryExecution, MongoQueryField } from "../mongo/mongoQuery";
import type { MongoSource, MongoWrite } from "../mongo/mongoSource";
import { portalTargetInjectionKey } from "@nuxt/ui/composables/usePortal";
import { useElementBounding } from "@vueuse/core";
import { computed, onBeforeUnmount, provide, reactive, ref, shallowReactive, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import { writeClipboardText } from "~/utils/clipboard";
import { recordExecution } from "../executionHistory";
import GoResultGrid from "../GoResultGrid.client.vue";
import {
  inferFields,
  isUsableFilterPath,
  isWritableMongoId,
  MongoOperationError,
  operationError,
  parseDoc,
  sameMongoId
} from "../mongo/mongoBson";
import MongoCollectionSections from "../mongo/MongoCollectionSections.vue";
import MongoDocumentEditor from "../mongo/MongoDocumentEditor.vue";
import MongoDocumentResults from "../mongo/MongoDocumentResults.vue";
import { fieldValue } from "../mongo/mongoDocumentTree";
import MongoExplainPanel from "../mongo/MongoExplainPanel.vue";
import MongoPipelineDraft from "../mongo/MongoPipelineDraft.vue";
import { describeMongoQuery, emptyMongoQuery, mongoFieldLabels, mongoQueryInvalidField } from "../mongo/mongoQuery";
import MongoQueryBar from "../mongo/MongoQueryBar.vue";
import { createBsonComparator } from "../mongo/mongoSort";
import { newChenRequestId } from "../requestId";
import { resultColumnId } from "../resultGrid";
import MongoCollectionDetails from "./MongoCollectionDetails.vue";
import MongoQueryLibrary from "./MongoQueryLibrary.vue";

const props = withDefaults(
  defineProps<{
    database: string;
    collection: string;
    canCopy: boolean;
    canPaste: boolean;
    connected: boolean;
    active?: boolean;
    paused?: boolean;
    source: MongoSource;
  }>(),
  { active: true }
);
const emit = defineEmits<{ dirty: [value: boolean] }>();
const { t } = useI18n();
const disconnected = computed(() => !props.connected && !props.paused);
const toast = useToast();
const empty = emptyMongoQuery;
const lastSubmitted = shallowRef<{ query: MongoQueryDraft; remember: boolean }>();
const draft = reactive({ ...empty });
const applied = ref({ ...empty });
const history = shallowRef<MongoQueryExecution[]>([]);
watch(
  () => props.canCopy,
  (allowed) => {
    if (!allowed) history.value = [];
  },
  { flush: "sync" }
);
const optionsOpen = ref(false);
const authorized = ref(false);
const observed = ref<string[]>([]);
const sampledFields = ref<string[]>([]);
const fields = computed(() => [...new Set([...observed.value, ...sampledFields.value])].sort());
const metadata = shallowRef<MongoCollectionMetadata>();
const collectionTotal = ref<number>();
const metadataError = ref("");
let metadataRequest: AbortController | undefined;
const planPanel = ref<InstanceType<typeof MongoExplainPanel>>();
const queryBar = ref<InstanceType<typeof MongoQueryBar>>();
async function loadMetadata() {
  metadataRequest?.abort();
  if (!props.connected || !authorized.value) return;
  const controller = new AbortController();
  metadataRequest = controller;
  metadata.value = undefined;
  metadataError.value = "";
  try {
    const value = await props.source.metadata(props.database, props.collection, controller.signal);
    if (!controller.signal.aborted) metadata.value = value;
  } catch (cause) {
    if (!controller.signal.aborted) metadataError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (metadataRequest === controller) metadataRequest = undefined;
  }
}
function explainDraft() {
  const explain = props.source.explain;
  const snapshot = { ...draft };
  if (explain && !mongoQueryInvalidField(snapshot))
    planPanel.value?.open((signal) => explain(props.database, props.collection, snapshot, signal));
}
const detailSections = ["schema", "indexes", "validation"] as const;
const canUseField = computed(
  () => props.connected && props.active && authorized.value && props.canCopy && props.canPaste
);
function clearDiscovery() {
  metadataRequest?.abort();
  metadata.value = undefined;
  collectionTotal.value = undefined;
  metadataError.value = "";
  authorized.value = false;
  observed.value = [];
  sampledFields.value = [];
}
const mode = ref<"list" | "json" | "grid">("list");
const jsonExpanded = ref(false);
const page = shallowRef<MongoPage>();
const failed = shallowRef<{ code: string; message: string; field?: MongoQueryField }>();
const busy = ref(false);
const index = ref(0);
const cursors = ref<(string | undefined)[]>([undefined]);
const resultTools = ref<HTMLElement>();
const overlays = ref<HTMLElement>();
// Keep grid dialogs and searchable popovers inside this collection's clipboard permission boundary.
provide(
  portalTargetInjectionKey,
  computed(() => overlays.value ?? false)
);
const pageSize = ref(25);
let running: AbortController | undefined;
const queryKeys = Object.keys(empty) as MongoQueryField[];
const hasFilter = computed(() => !!applied.value.filter.trim() && applied.value.filter.replace(/\s/g, "") !== "{}");
const hasWindow = computed(() => Number(applied.value.skip) > 0 || Number(applied.value.limit) > 0);
const dirty = computed(() => queryKeys.some((field) => draft[field] !== applied.value[field]));
const canReset = computed(() => !!failed.value || queryKeys.some((field) => !!draft[field] || !!applied.value[field]));
const errorField = computed(() => {
  const field = failed.value?.field;
  return field && lastSubmitted.value?.query[field] === draft[field] ? field : undefined;
});

interface EditingDocument {
  original?: MongoDocument;
  mode: "fields" | "json";
  path: string[];
  key: number;
  editable: boolean;
}
const editing = shallowRef<EditingDocument>();
const editingExisting = computed(() => !!editing.value?.original);
const editHint = computed(() => (editingExisting.value ? t("Chen.Mongo.EditHint") : undefined));
const writing = ref(false);
const editorDirty = ref(false);
const pipelineDirty = ref(false);
const pending = ref(false);
const editorHost = shallowRef<HTMLElement | null>(null);
const editNotice = ref("");
const deleteOpen = ref(false);
const deleting = ref(false);
const deleteError = ref("");
let nextEditor = 0;
watch(
  () => editorDirty.value || pipelineDirty.value || writing.value || pending.value || deleteOpen.value || dirty.value,
  (value) => emit("dirty", value),
  { flush: "sync" }
);
function acknowledgeWrite() {
  if (writing.value || busy.value || !props.connected || !props.active) return;
  pending.value = false;
  deleteError.value = "";
}
function locateEditor(element: unknown) {
  editorHost.value = element instanceof HTMLElement ? element : null;
}
const editingRow = computed(() => {
  const original = editing.value?.original;
  return original
    ? (page.value?.documents.findIndex((doc) => JSON.stringify(doc._id) === JSON.stringify(original._id)) ?? -1)
    : -1;
});
const projected = computed(() => {
  const text = applied.value.projection.trim();
  return !!text && !/^\{\s*\}$/.test(text);
});
function canWrite(action: MongoWrite["operation"]) {
  return (
    !!props.source.write &&
    props.connected &&
    props.active &&
    !!page.value &&
    authorized.value &&
    (!props.source.writeActions || props.source.writeActions.includes(action)) &&
    metadata.value?.allowedWrites?.includes(action === "replace" ? "update" : action) === true
  );
}
const paneElement = ref<HTMLElement>();
const cellAnchor = shallowRef<HTMLElement>();
const bounds = useElementBounding(paneElement);
const cellBounds = useElementBounding(cellAnchor);
const tableEditorPosition = computed(() => {
  if (!cellAnchor.value || mode.value !== "grid" || !editing.value?.original || !bounds.width.value) return undefined;
  const width = Math.min(520, bounds.width.value);
  const maxHeight = Math.min(370, bounds.height.value * 0.55);
  const left = Math.min(Math.max(0, cellBounds.left.value - bounds.left.value), bounds.width.value - width);
  const below = cellBounds.bottom.value - bounds.top.value;
  const top =
    below + maxHeight <= bounds.height.value ? below : Math.max(0, cellBounds.top.value - bounds.top.value - maxHeight);
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${maxHeight}px` };
});
function editDocument(row = -1, path: string[] = [], cell?: HTMLElement) {
  if (editing.value || busy.value || writing.value || pending.value) return;
  const original = row >= 0 ? page.value?.documents[row] : undefined;
  const editable = canWrite(row < 0 ? "insert" : mode.value === "json" ? "replace" : "update");
  if (
    row < 0
      ? !editable
      : !original || projected.value || !Object.hasOwn(original, "_id") || (!editable && !canWrite("delete"))
  )
    return;
  if (original && !isWritableMongoId(original._id!)) {
    editNotice.value = t("Chen.Mongo.UnorderedId");
    return;
  }
  cellAnchor.value = cell;
  editing.value = {
    original,
    editable,
    path,
    key: ++nextEditor,
    mode: mode.value === "json" || !original ? "json" : "fields"
  };
  deleteError.value = "";
  editNotice.value = "";
  editorDirty.value = !original;
}
function cancelEdit() {
  editing.value = undefined;
  cellAnchor.value = undefined;
  editorHost.value = null;
  deleteOpen.value = false;
  deleteError.value = "";
  editorDirty.value = false;
}
async function saveDocument(change: MongoWrite, signal: AbortSignal) {
  const original = editing.value?.original;
  if (
    !editing.value ||
    writing.value ||
    pending.value ||
    busy.value ||
    !canWrite(change.operation) ||
    !props.source.write ||
    (change.operation === "insert"
      ? !!original
      : projected.value || !original || !sameMongoId(original._id!, change.id)) ||
    (change.operation === "delete" ? !deleteOpen.value : deleteOpen.value || !editing.value.editable)
  )
    throw Error(t("Chen.Mongo.Unavailable"));
  // A retry for an approval uses this key inside the source. No new write
  // may start after an ambiguous outcome until the user verifies it.
  const requestId = `${Date.now()}-${newChenRequestId()}`;
  writing.value = true;
  try {
    return await props.source.write(props.database, props.collection, change, signal, requestId);
  } catch (cause) {
    if (
      !(cause instanceof MongoOperationError) ||
      [
        "write_outcome_unknown",
        "write_committed",
        "write_in_progress",
        "write_request_expired",
        "idempotency_conflict"
      ].includes(cause.code)
    ) {
      pending.value = true;
      deleteOpen.value = false;
    }
    throw cause;
  } finally {
    writing.value = false;
  }
}
const lifetime = new AbortController();
async function refreshEditedDocument(row: number, doc: MongoDocument) {
  const documents = page.value?.documents;
  if (!documents || row < 0) return;
  documents[row] = doc;
  if (!props.active || !props.connected) return;

  // Keep the row in place even if the edit changed a filter or sort field.
  const result = await props.source
    .find({
      database: props.database,
      collection: props.collection,
      filter: JSON.stringify({ _id: { $eq: doc._id } }),
      pageSize: 1,
      signal: lifetime.signal
    })
    .catch(() => undefined);
  if (lifetime.signal.aborted || documents !== page.value?.documents || documents[row] !== doc) return;
  const refreshed = result?.documents[0];
  if (!refreshed || !sameMongoId(doc._id!, refreshed._id!)) {
    toast.add({ title: t("Chen.GoSavedRefreshFailed"), color: "warning" });
    return;
  }
  documents[row] = refreshed;
  toast.add({ title: t("Chen.Mongo.Saved"), color: "success" });
}
async function saved(doc?: MongoDocument) {
  if (lifetime.signal.aborted) return;
  const existing = editingExisting.value;
  const row = editingRow.value;
  cancelEdit();
  if (doc && existing) return refreshEditedDocument(row, doc);
  // Inserts and deletes can change the page size and the following cursor.
  clearDiscovery();
  page.value = undefined;
  editNotice.value = doc ? t("Chen.Mongo.Saved") : t("Chen.Mongo.Deleted");
  if (!props.active || !props.connected) return;
  await load(false, { ...applied.value }, true);
  const refreshed = page.value as MongoPage | undefined;
  if (
    doc &&
    refreshed &&
    !projected.value &&
    !refreshed.skippedOversize &&
    !refreshed.documents.some((row) => sameMongoId(doc._id!, row._id!))
  ) {
    editNotice.value = t("Chen.Mongo.OutsidePage");
  }
}
async function removeDocument() {
  const original = editing.value?.original;
  if (
    !original ||
    deleting.value ||
    writing.value ||
    pending.value ||
    !deleteOpen.value ||
    !canWrite("delete") ||
    !Object.hasOwn(original, "_id")
  )
    return;
  deleting.value = true;
  try {
    await saveDocument({ operation: "delete", id: original._id! }, lifetime.signal);
    await saved();
  } catch (cause) {
    deleteError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    deleting.value = false;
  }
}
function stop() {
  running?.abort();
  running = undefined;
  busy.value = false;
}
async function load(remember = false, submitted = { ...applied.value }, afterWrite = false): Promise<void> {
  if (writing.value || !props.connected || !props.active) return;
  stop();
  if (!afterWrite) editNotice.value = "";
  page.value = undefined;
  failed.value = undefined;
  const controller = new AbortController();
  running = controller;
  lastSubmitted.value = { query: submitted, remember };
  busy.value = true;
  const entry: MongoQueryExecution | undefined =
    remember && props.canCopy
      ? { id: newChenRequestId(), query: { ...submitted }, status: "running", started: Date.now() }
      : undefined;
  const historyId = (item: MongoQueryExecution) => item.id;

  let status: MongoQueryExecution["status"] = "failed";
  try {
    const result = await props.source.find({
      database: props.database,
      collection: props.collection,
      ...submitted,
      onDispatch: () => {
        if (entry && props.canCopy) history.value = recordExecution(history.value, entry, historyId);
      },
      cursor: cursors.value[index.value],
      pageSize: pageSize.value,
      signal: controller.signal
    });
    if (controller.signal.aborted) return;
    if (afterWrite && index.value > 0 && !result.documents.length && !result.skippedOversize && !result.hasMore) {
      index.value =
        result.total == null ? 0 : Math.min(index.value - 1, Math.max(0, Math.ceil(result.total / pageSize.value) - 1));
      return load(false, submitted, true);
    }
    applied.value = submitted;
    // A new array resets the document tree. Track row replacements without proxying BSON values.
    page.value = { ...result, documents: shallowReactive(result.documents) };
    authorized.value = true;
    // A filter or a sparse index hint can restrict matches. Skip and limit only affect total.
    if (!hasFilter.value && !submitted.hint.trim()) {
      const count = result.matchedTotal ?? (hasWindow.value ? undefined : result.total);
      if (count != null) collectionTotal.value = count;
    }
    if (!metadata.value && !metadataRequest) void loadMetadata();
    observed.value = [...new Set([...inferFields(result.documents), ...observed.value])].slice(0, 100);
    status = "succeeded";
  } catch (error) {
    if (controller.signal.aborted) return;
    failed.value =
      error instanceof MongoOperationError
        ? { code: error.code, field: error.field, message: operationError(error, t) }
        : {
            code: "unavailable",
            message: error instanceof Error ? error.message : t("Chen.Mongo.ReadError")
          };
    if (failed.value.code === "forbidden" || failed.value.code === "not_found") clearDiscovery();
  } finally {
    if (entry && history.value.some((item) => item.id === entry.id)) {
      history.value = recordExecution(
        history.value,
        { ...entry, status: controller.signal.aborted ? "canceled" : status },
        historyId
      );
    }
    if (running === controller) {
      running = undefined;
      busy.value = false;
    }
  }
}
function run(reset = false) {
  if (!props.connected || !props.active || busy.value || editingExisting.value || writing.value) return;
  if (reset) {
    Object.assign(draft, empty);
  }
  if (mongoQueryInvalidField(draft)) return;
  index.value = 0;
  cursors.value = [undefined];
  void load(!reset, { ...draft });
}
function cancelQuery() {
  if (!busy.value) return;
  stop();
  failed.value = { code: "cancelled", message: t("Chen.Cancelled") };
}
function retryQuery(firstPage = false) {
  if (!props.connected || !lastSubmitted.value || busy.value || writing.value) return;
  if (firstPage) {
    index.value = 0;
    cursors.value = [undefined];
  }
  void load(lastSubmitted.value.remember, lastSubmitted.value.query);
}
function changePageSize(size: unknown) {
  if (!props.connected || editingExisting.value || writing.value || busy.value) return;
  if (size !== 10 && size !== 25 && size !== 50) return;
  if (size === pageSize.value) return;
  pageSize.value = size;
  index.value = 0;
  cursors.value = [undefined];
  void load();
}
function turn(step: number) {
  if (!props.connected || busy.value || !page.value || editingExisting.value || writing.value) return;
  if (step === 1) {
    if (!page.value.hasMore || !page.value.nextCursor) return;
    cursors.value[index.value + 1] = page.value.nextCursor;
  } else if (!index.value) return;
  index.value += step;
  void load();
}
watch(
  [
    () => props.database,
    () => props.collection,
    () => props.connected,
    () => props.active,
    () => props.paused,
    writing
  ],
  ([db, coll, connected, active], previous) => {
    const changed = db !== previous?.[0] || coll !== previous?.[1];
    if (changed) {
      Object.assign(draft, empty);
      applied.value = { ...empty };
      optionsOpen.value = false;
      mode.value = "list";
    }
    if (!connected) deleteOpen.value = false;
    if (changed || disconnected.value) {
      if (changed) {
        pending.value = false;
        cancelEdit();
        index.value = 0;
        cursors.value = [undefined];
      }
      clearDiscovery();
      history.value = [];
      lastSubmitted.value = undefined;
      stop();
      page.value = undefined;
      failed.value = undefined;
    } else if (props.paused) {
      // Cancel an in-flight query without replaying it when the administrator resumes the session.
      cancelQuery();
      metadataRequest?.abort();
      metadataRequest = undefined;
      return;
    }
    if (!connected || !active || props.paused || busy.value || failed.value) return;
    if (!page.value) void load();
    else if (!metadata.value && !metadataRequest && !metadataError.value) void loadMetadata();
  },
  { immediate: true }
);
onBeforeUnmount(() => {
  lifetime.abort();
  stop();
  metadataRequest?.abort();
});
function restoreQuery(query: MongoQueryDraft) {
  if (!authorized.value || !props.connected || !props.active || !props.canPaste) return;
  Object.assign(draft, empty, query);
  optionsOpen.value = queryKeys.some((field) => field !== "filter" && !!draft[field]);
}
function insertFilter(value: string) {
  if (authorized.value && props.active && props.connected && props.canPaste) draft.filter = value;
}
function addField({ path, value }: { path: string; value: unknown }) {
  if (!canUseField.value) return;
  try {
    const current = parseDoc("filter", draft.filter);
    const term = { [path]: { $eq: value } };
    const combined = Object.keys(current).length ? { $and: [current, term] } : term;
    const text = JSON.stringify(combined);
    parseDoc("filter", text);
    draft.filter = text;
  } catch (error) {
    toast.add({
      title: t("Chen.Mongo.CheckFilter"),
      description: operationError(error, t),
      color: "warning"
    });
  }
}
function copyGate(e: Event) {
  if (!props.connected || !props.canCopy || (e.type === "cut" && !props.canPaste)) {
    e.preventDefault();
    e.stopPropagation();
  }
}
function pasteGate(e: Event) {
  if (!props.connected || !props.canPaste) {
    e.preventDefault();
    e.stopPropagation();
  }
}
async function copyDocument(doc: unknown) {
  if (!props.connected || !props.canCopy) return;
  try {
    await writeClipboardText(JSON.stringify(doc, null, 2));
    toast.add({ title: t("Chen.SelectionCopied"), color: "success" });
  } catch {
    toast.add({ title: t("Common.CopyFailed"), color: "error" });
  }
}
function fieldKeys(doc: MongoDocument) {
  return Object.keys(doc);
}
const grid = computed<GoRows>(() => {
  const documents = page.value?.documents ?? [];
  const columns = [...new Set(documents.flatMap(fieldKeys))].slice(0, 100);
  return {
    id: JSON.stringify([props.database, props.collection, applied.value, index.value]),
    offset: page.value?.offset ?? 0,
    rows: documents.map((doc) => columns.map((key) => (Object.hasOwn(doc, key) ? doc[key] : "—"))),
    columns: columns.map((name) => ({ name, data_type: "bson" })),
    total_rows: (page.value?.offset ?? 0) + documents.length,
    truncated: false
  };
});
const compareBsonValues = createBsonComparator();
function compareGridCells(left: number, right: number, key: string) {
  // Read the documents so a missing field stays distinct from a literal "—".
  const docs = page.value?.documents;
  return compareBsonValues(fieldValue(docs?.[left], key), fieldValue(docs?.[right], key));
}
function gridCellActions(row: number, column: number) {
  const doc = page.value?.documents[row];
  const key = grid.value.columns[column]?.name;
  if (!doc || !key || !Object.hasOwn(doc, key) || key.includes(".")) return [];
  const value = doc[key]!;
  const condition = { path: key, value };
  let usable = canUseField.value;
  if (usable) {
    try {
      parseDoc("filter", JSON.stringify({ [key]: { $eq: value } }));
    } catch {
      usable = false;
    }
  }
  return [
    {
      label: t("Chen.Mongo.AddFilter"),
      icon: "i-lucide-list-filter-plus",
      disabled: !usable,
      onSelect: () => {
        if (usable) addField(condition);
      }
    }
  ];
}

// Keep exact EJSON in the cell, tooltip and clipboard. Give scalar wrappers enough room to read the value.
const initialGridView = computed(() => ({
  filter: "",
  columns: grid.value.columns.map((column, ordinal) => {
    const value = page.value?.documents.find((doc) => Object.hasOwn(doc, column.name))?.[column.name];
    const wrapped =
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      Object.keys(value)[0]?.startsWith("$");
    return {
      colId: resultColumnId(ordinal),
      width: wrapped ? Math.min(340, Math.max(130, JSON.stringify(value).length * 7 + 22)) : 130
    };
  })
}));
</script>

<template>
  <section
    ref="paneElement"
    class="relative flex h-full min-h-0 min-w-0 flex-col text-default"
    data-mongo-collection-pane
    @copy.capture="copyGate"
    @cut.capture="copyGate"
    @dragstart.capture="copyGate"
    @paste.capture="pasteGate"
    @drop.capture="pasteGate"
  >
    <MongoCollectionSections
      :document-count="collectionTotal ?? metadata?.documentCount"
      :index-count="metadata?.indexCount"
    >
      <template #documents="{ active: selected }">
        <MongoQueryBar
          ref="queryBar"
          v-model:options-open="optionsOpen"
          :draft="draft"
          :fields="fields"
          :connected="connected"
          :active="active && selected"
          :can-copy="canCopy"
          :can-paste="canPaste"
          :busy="busy"
          :succeeded="!!page && !busy && !failed && !dirty"
          :can-run="active && connected && !editingExisting && !writing"
          :can-reset="canReset && !editingExisting && !writing"
          :unavailable-reason="editHint"
          :error-field="errorField"
          @edit="(field, value) => (draft[field] = value)"
          @run="run()"
          @stop="cancelQuery"
          @reset="run(true)"
        >
          <template #library>
            <MongoQueryLibrary
              :history="history"
              :available="authorized && selected && active && connected"
              :can-restore="canPaste"
              @restore="restoreQuery"
              @clear="history = []"
            />
          </template>
          <template #tools>
            <slot
              name="favorites"
              :filter="draft.filter"
              :insert="insertFilter"
              :available="selected && active && connected && authorized"
            />
            <UButton
              v-if="source.explain"
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :label="t('Chen.MongoEditor.Explain')"
              :disabled="!connected || busy || !!mongoQueryInvalidField(draft)"
              @click="explainDraft"
            />
          </template>
        </MongoQueryBar>
        <div
          class="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-default px-2.5 py-1"
        >
          <UButton
            v-if="source.write"
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-lucide-plus"
            :label="t('Chen.MongoEditor.InsertDocument')"
            :disabled="!canWrite('insert') || !!editing || busy || pending"
            data-mongo-insert
            @click="editDocument()"
          />
          <span
            v-if="projected && page"
            class="inline-flex shrink-0 items-center gap-1 text-xs text-muted"
            :title="t('Chen.Mongo.ClearProject')"
          >
            <UIcon name="i-lucide-lock-keyhole" class="size-3" />
            {{ t("Chen.Mongo.Projection") }}
          </span>
          <div class="ml-auto" />
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-refresh-cw"
            data-mongo-refresh
            :disabled="!page || busy || !connected || writing"
            :aria-label="t('Chen.Mongo.Refresh')"
            :title="t('Chen.Mongo.Refresh')"
            @click="load()"
          />
          <UButton
            v-if="mode === 'json'"
            size="xs"
            variant="ghost"
            color="neutral"
            :disabled="!page?.documents.length"
            :aria-pressed="jsonExpanded"
            :icon="jsonExpanded ? 'i-lucide-fold-vertical' : 'i-lucide-unfold-vertical'"
            :label="jsonExpanded ? t('Chen.GoV1CollapseAll') : t('Chen.Mongo.Expand')"
            @click="jsonExpanded = !jsonExpanded"
          />
          <div v-show="mode === 'list'" ref="resultTools" class="flex shrink-0 items-center" />
          <div
            role="group"
            :aria-label="t('Chen.Mongo.View')"
            class="flex items-center gap-0.5 rounded-md border border-default p-0.5"
          >
            <UButton
              v-for="v in ['list', 'json', 'grid'] as const"
              :key="v"
              size="xs"
              color="neutral"
              :variant="mode === v ? 'soft' : 'ghost'"
              :aria-pressed="mode === v"
              :data-mongo-view="v"
              :icon="v === 'list' ? 'i-lucide-list-tree' : v === 'json' ? 'i-lucide-braces' : 'i-lucide-table-2'"
              :label="v === 'list' ? t('Chen.MongoEditor.List') : v === 'json' ? 'JSON' : t('Chen.Table')"
              @click="mode = v"
            />
          </div>
        </div>
        <p v-if="editNotice" role="status" class="shrink-0 px-3 py-1.5 text-xs text-muted">{{ editNotice }}</p>
        <div
          v-if="pending && connected"
          role="alert"
          class="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-warning"
        >
          {{ t("Chen.Mongo.Verify") }}
          <UButton
            size="xs"
            color="warning"
            variant="outline"
            :disabled="busy || writing || !connected"
            :label="t('Chen.Mongo.Verified')"
            @click="acknowledgeWrite"
          />
        </div>
        <Teleport :to="editorHost || 'body'" :disabled="!editorHost || mode === 'grid' || editingRow < 0">
          <div
            v-if="editing"
            :inert="paused"
            :style="tableEditorPosition"
            :class="{ 'absolute z-10 rounded-md border shadow-md': tableEditorPosition }"
            class="max-h-[45vh] shrink-0 overflow-auto border-b border-default bg-default px-3 py-2"
            @dblclick.stop
          >
            <MongoDocumentEditor
              v-if="editing.editable"
              :key="editing.key"
              :original="editing.original"
              :mode="editing.mode"
              :path="editing.path"
              :connected="
                !busy &&
                !deleteOpen &&
                canWrite(!editing.original ? 'insert' : editing.mode === 'json' ? 'replace' : 'update')
              "
              :pending="pending"
              :save="saveDocument"
              @dirty="editorDirty = $event"
              @saved="saved"
              @cancel="cancelEdit"
            />
            <UButton
              v-else
              size="xs"
              color="neutral"
              variant="ghost"
              :disabled="pending || writing"
              :label="t('Common.Cancel')"
              @click="cancelEdit"
            />
            <UButton
              v-if="editing.original && canWrite('delete')"
              :disabled="writing || pending || busy"
              size="xs"
              color="error"
              variant="ghost"
              :label="t('Chen.Mongo.Delete')"
              @click="deleteOpen = true"
            />
          </div>
        </Teleport>
        <ChenWorkspaceModal
          v-if="connected"
          v-model:open="deleteOpen"
          :title="t('Chen.Mongo.ConfirmDelete')"
          :dismissible="!deleting"
        >
          <template #body>
            <code>{{ JSON.stringify(editing?.original?._id) }}</code>
            <p v-if="deleteError" role="alert" class="text-error">{{ deleteError }}</p>
          </template>
          <template #footer>
            <UButton
              variant="ghost"
              color="neutral"
              :label="t('Common.Cancel')"
              :disabled="deleting"
              @click="deleteOpen = false"
            />
            <UButton
              color="error"
              :disabled="pending || writing || !canWrite('delete')"
              :loading="deleting"
              :label="t('Common.Delete')"
              @click="removeDocument"
            />
          </template>
        </ChenWorkspaceModal>
        <div
          v-if="!disconnected && failed?.field && !busy"
          data-mongo-state
          role="alert"
          class="mx-2.5 mt-2 flex items-start gap-2 rounded-md border border-error/30 bg-error/10 px-3 py-2 text-sm text-error"
        >
          <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-4 shrink-0" />
          <div class="min-w-0">
            <div class="mb-1 flex flex-wrap items-center gap-2">
              <strong class="font-medium">
                {{ failed.code === "timeout" ? t("Chen.Mongo.Timeout") : t("Chen.Mongo.Failed") }}
              </strong>
              <UButton
                size="xs"
                color="error"
                variant="link"
                class="p-0 underline underline-offset-2"
                icon="i-lucide-arrow-up-right"
                :label="mongoFieldLabels(t)[failed.field]"
                data-mongo-locate-error
                @click="queryBar?.focusField(failed.field!)"
              />
            </div>
            <p class="wrap-anywhere">{{ failed.message }}</p>
          </div>
        </div>
        <div
          v-else-if="disconnected || busy || failed"
          class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-5 text-center"
          :role="failed ? 'alert' : 'status'"
          data-mongo-state
        >
          <UIcon
            :name="
              disconnected
                ? 'i-lucide-unplug'
                : busy
                  ? 'i-lucide-loader-circle'
                  : failed?.code === 'forbidden'
                    ? 'i-lucide-lock-keyhole'
                    : 'i-lucide-circle-alert'
            "
            class="size-5 text-muted"
            :class="{ 'motion-safe:animate-spin': connected && busy }"
          />
          <p class="text-sm" aria-live="polite">
            {{
              disconnected
                ? t("Chen.Mongo.Disconnected")
                : busy
                  ? t("Chen.Mongo.Loading")
                  : failed?.code === "timeout"
                    ? `${t("Chen.Mongo.Timeout")} · ${failed.message}`
                    : failed?.message
            }}
          </p>
          <!-- The session banner owns reconnecting; a disconnected pane only reports it. -->
          <UButton
            v-if="connected && (failed?.code === 'unavailable' || failed?.code === 'cancelled' || failed?.code === 'timeout')"
            size="xs"
            color="neutral"
            variant="outline"
            :label="t('Chen.Mongo.Retry')"
            data-mongo-retry
            @click="retryQuery()"
          />
          <UButton
            v-else-if="connected && failed?.code === 'invalid_cursor'"
            size="xs"
            color="neutral"
            variant="outline"
            :label="t('Chen.Mongo.First')"
            @click="retryQuery(true)"
          />
        </div>
        <div v-else-if="page" class="flex min-h-0 min-w-0 flex-1 flex-col">
          <p
            v-if="page.skippedOversize"
            class="flex shrink-0 items-center gap-1.5 border-b border-default px-3 py-1.5 text-xs text-warning"
            role="status"
            data-mongo-oversize
          >
            <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />
            {{ t("Chen.Mongo.Skipped", { count: page.skippedOversize }) }}
          </p>
          <div
            v-if="!page.documents.length"
            role="status"
            class="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-5 text-center"
            data-mongo-empty
          >
            <UIcon :name="hasFilter ? 'i-lucide-search-x' : 'i-lucide-folder-open'" class="size-5 text-muted" />
            <p class="text-sm">
              {{
                page.skippedOversize || index > 0 || (page.total ?? 0) > 0
                  ? t("Chen.Mongo.NoPreview")
                  : hasFilter || hasWindow
                    ? t("Chen.Mongo.NoMatches")
                    : t("Chen.Mongo.Empty")
              }}
            </p>
            <UButton
              v-if="hasFilter || hasWindow"
              size="xs"
              color="neutral"
              variant="outline"
              :label="t('Chen.Mongo.Reset')"
              :disabled="!connected || editingExisting || writing"
              @click="run(true)"
            />
          </div>
          <div v-else-if="mode === 'json'" class="min-h-0 flex-1 overflow-auto" data-mongo-json-documents>
            <article v-for="(doc, i) in page.documents" :key="i" class="border-b border-default px-3 py-1.5">
              <pre
                tabindex="0"
                :class="jsonExpanded ? 'whitespace-pre-wrap break-all' : 'truncate'"
                class="cursor-text font-ui-mono text-xs leading-5"
                @keydown.f2.prevent="editDocument(i)"
                @dblclick="editDocument(i)"
                >{{ JSON.stringify(doc, null, jsonExpanded ? 2 : undefined) }}</pre>
              <div v-if="editingRow === i" :ref="locateEditor" />
            </article>
          </div>
          <div v-else-if="mode === 'grid'" class="min-h-0 min-w-0 flex-1" data-mongo-grid>
            <GoResultGrid
              :key="grid.id"
              :rows="grid"
              :cell-actions="gridCellActions"
              :compare-cells="compareGridCells"
              :initial-view="initialGridView"
              :can-copy="canCopy && connected"
              :active="active && selected"
              :page-size-control="false"
              display-mode="query"
              @open-cell="(row, col, cell) => editDocument(row, [grid.columns[col]?.name ?? ''], cell)"
            />
          </div>
          <MongoDocumentResults
            v-if="page.documents.length"
            v-show="mode === 'list'"
            :documents="page.documents"
            :offset="page.offset"
            :can-copy="canCopy && connected"
            :can-filter-path="canUseField ? isUsableFilterPath : undefined"
            :toolbar-target="resultTools"
            :editing-row="mode === 'list' ? editingRow : -1"
            @edit="editDocument"
            @copy="copyDocument"
            @filter="addField"
          >
            <template #editor><div :ref="locateEditor" /></template>
          </MongoDocumentResults>
          <footer
            class="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-t border-default bg-[var(--workspace-surface-footer)] px-2.5 py-1 text-xs"
            data-mongo-footer
          >
            <span class="tabular-nums text-muted" data-mongo-count>
              {{ page.documents.length ? page.offset + 1 : 0 }}–{{
                page.documents.length ? page.offset + page.documents.length : 0
              }}
              / {{ page.total ?? "—" }}
              <span v-if="page.matchedTotal != null && page.matchedTotal !== page.total">
                · {{ t("Chen.Mongo.Matched") }} {{ page.matchedTotal }}
              </span>
            </span>
            <UPopover v-if="dirty" :content="{ align: 'start', side: 'top' }">
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-list-filter"
                :label="t('Chen.Mongo.Applied')"
                data-mongo-applied
              />
              <template #content>
                <div class="max-w-[min(26rem,85vw)] p-3 text-xs">
                  <p class="mb-2 text-muted">
                    {{ t("Chen.Mongo.AppliedHelp") }}
                  </p>
                  <pre class="max-h-52 overflow-auto font-ui-mono whitespace-pre-wrap break-all">{{
                    describeMongoQuery(applied, t)
                  }}</pre>
                </div>
              </template>
            </UPopover>
            <div class="ml-auto flex items-center gap-1">
              <span class="text-muted">{{ t("Chen.Mongo.PerPage") }}</span>
              <USelect
                size="xs"
                class="mr-1 w-16"
                :model-value="pageSize"
                :items="[10, 25, 50]"
                :aria-label="t('Chen.Mongo.PageSize')"
                data-mongo-page-size
                :disabled="!connected || editingExisting || writing"
                @update:model-value="changePageSize"
              />
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-chevron-left"
                :aria-label="t('Chen.PreviousPage')"
                :title="t('Chen.PreviousPage')"
                :disabled="!connected || index === 0 || editingExisting || writing"
                data-mongo-prev
                @click="turn(-1)"
              />
              <span class="min-w-5 text-center tabular-nums" data-mongo-page>{{ index + 1 }}</span>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-chevron-right"
                :aria-label="t('Chen.NextPage')"
                :title="t('Chen.NextPage')"
                :disabled="!connected || !page.hasMore || editingExisting || writing"
                data-mongo-next
                @click="turn(1)"
              />
            </div>
          </footer>
        </div>
        <MongoExplainPanel ref="planPanel" :connected="connected && active && selected" />
      </template>
      <template #aggregations="{ active: selected }">
        <MongoPipelineDraft
          :connected="connected"
          :paused="paused"
          :active="selected && active"
          :execute="source.pipeline && ((request, signal) => source.pipeline!(database, collection, request, signal))"
          :explain="source.explain && ((request, signal) => source.explain!(database, collection, request, signal))"
          @dirty="pipelineDirty = $event"
        />
      </template>
      <template v-for="section in detailSections" :key="section" #[section]="{ active: selected }">
        <MongoCollectionDetails
          :section="section"
          :database="database"
          :collection="collection"
          :active="active && selected && connected"
          :connected="!disconnected"
          :metadata="metadata"
          :read-sample="source.sample"
          :error-message="metadataError"
          @retry="loadMetadata"
          @sampled="sampledFields = $event"
        />
      </template>
    </MongoCollectionSections>
    <div ref="overlays" class="contents" />
  </section>
</template>
