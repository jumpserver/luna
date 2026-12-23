<script setup lang="ts">
import type { MongoDocument, MongoValue } from "./mongoBson";
import type { MongoWrite, MongoWriteReceipt } from "./mongoSource";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { blocked, isDoc, MongoOperationError, operationError, own, parseQueryValue, tag } from "./mongoBson";

const props = defineProps<{
  original?: MongoDocument;
  initial?: MongoDocument;
  mode: "fields" | "json";
  path?: string[];
  connected: boolean;
  pending?: boolean;
  save: (change: MongoWrite, signal: AbortSignal) => Promise<MongoWriteReceipt>;
}>();
const emit = defineEmits<{ saved: [document: MongoDocument]; cancel: []; dirty: [value: boolean] }>();
const { t } = useI18n();
const id = useId();
const host = ref<HTMLElement>();
const clone = (doc: MongoDocument): MongoDocument => JSON.parse(JSON.stringify(doc));
function freshId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  new DataView(bytes.buffer).setUint32(0, Math.floor(Date.now() / 1000), false);
  return { $oid: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
}
const existing = !!props.original;
const base = props.original ? clone(props.original) : clone({ _id: freshId(), ...props.initial });
const originalText = JSON.stringify(base, null, 2);
const text = ref(originalText);
const kinds = [
  "String",
  "Boolean",
  "Int32",
  "Int64",
  "Double",
  "Decimal128",
  "ObjectId",
  "Date",
  "Null",
  "Object",
  "Array",
  "EJSON"
] as const;
type Kind = (typeof kinds)[number];
const wrapping = {
  Int32: "$numberInt",
  Int64: "$numberLong",
  Double: "$numberDouble",
  Decimal128: "$numberDecimal",
  ObjectId: "$oid",
  Date: "$date"
} as const;
function typeOf(value: MongoValue): Kind {
  if (value === null) return "Null";
  if (Array.isArray(value)) return "Array";
  if (isDoc(value)) {
    const key = tag(value);
    if (key) return kinds.find((k) => k in wrapping && wrapping[k as keyof typeof wrapping] === key) ?? "EJSON";
    // Unknown canonical BSON wrappers must stay editable as EJSON without renaming the wrapper.
    return Object.keys(value).some((k) => k.startsWith("$")) ? "EJSON" : "Object";
  }
  return typeof value === "number" ? "Double" : typeof value === "boolean" ? "Boolean" : "String";
}
function toText(value: MongoValue, type: Kind): string {
  if (type === "String") return String(value);
  if (type === "Null") return "null";
  if (type === "Boolean") return String(value);
  if (type in wrapping && isDoc(value)) {
    const v = value[wrapping[type as keyof typeof wrapping]];
    if (type === "Date" && isDoc(v) && typeof v.$numberLong === "string") {
      // Canonical EJSON carries epoch milliseconds; edit it as the ISO text the list shows and readValue accepts.
      const date = new Date(Number(v.$numberLong));
      return Number.isNaN(date.getTime()) ? v.$numberLong : date.toISOString();
    }
    return typeof v === "string" ? v : JSON.stringify(v);
  }
  return JSON.stringify(value, null, 2);
}
interface Row {
  id: number;
  originalKey?: string;
  key: string;
  type: Kind;
  input: string;
  originalType?: Kind;
  originalInput?: string;
  removed: boolean;
}
const scope: string[] = [];
type Container = MongoDocument | MongoValue[];
const container = (value: MongoValue): value is Container => Array.isArray(value) || (isDoc(value) && !tag(value));
function parentOf(doc: MongoDocument): Container {
  let cur: Container = doc;
  for (const step of scope) {
    const next: MongoValue | undefined = Array.isArray(cur) ? cur[Number(step)] : cur[step];
    if (next === undefined || !container(next)) throw Error(t("Chen.MongoEditor.ParentMissing"));
    cur = next;
  }
  return cur;
}
let source: Container = base;
const requested = props.path ?? [];
for (const step of requested.slice(0, -1)) {
  if (
    !own(source, step) ||
    (!scope.length && step === "_id") ||
    !step ||
    step.includes(".") ||
    step.startsWith("$") ||
    blocked.has(step)
  )
    break;
  const next: MongoValue | undefined = Array.isArray(source) ? source[Number(step)] : source[step];
  if (next === undefined || !container(next)) break;
  scope.push(step);
  source = next;
}
let seq = 0;
const rows = ref<Row[]>(
  Object.entries(source).map(([key, value]) => {
    const type = typeOf(value);
    const input = toText(value, type);
    return { id: ++seq, originalKey: key, key, type, input, originalType: type, originalInput: input, removed: false };
  })
);
const preselected = rows.value.find((r) => r.key === requested[scope.length]);
const visibleCount = ref(Math.max(32, preselected ? rows.value.indexOf(preselected) + 1 : 0));
function focus(row: Row) {
  void nextTick(() =>
    host.value?.querySelector<HTMLElement>(`[data-field-row="${row.id}"] [data-field-value]`)?.focus()
  );
}
watch(
  host,
  () => {
    if (props.mode === "fields" && preselected) focus(preselected);
  },
  { flush: "post" }
);
const locked = (row: Row) =>
  existing &&
  ((!scope.length && row.originalKey === "_id") ||
    (row.originalKey !== undefined &&
      (!row.originalKey ||
        row.originalKey.includes(".") ||
        row.originalKey.startsWith("$") ||
        blocked.has(row.originalKey))));
const changed = (r: Row) =>
  r.removed || r.key !== r.originalKey || r.type !== r.originalType || r.input !== r.originalInput;
const dirty = computed(
  () => !existing || (props.mode === "json" ? text.value !== originalText : rows.value.some(changed))
);
watch(dirty, (v) => emit("dirty", v), { immediate: true });
const error = ref("");
const errorCode = ref("");
const errorRow = ref<number>();
const busy = ref(false);
const writeErrorLabels: Record<string, () => string> = {
  duplicate_key: () => t("Chen.MongoEditor.DuplicateKey"),
  validation_failed: () => t("Chen.MongoEditor.ValidationFailed"),
  invalid_id: () => t("Chen.MongoEditor.InvalidId"),
  document_conflict: () => t("Chen.MongoEditor.DocumentConflict"),
  not_found: () => t("Chen.MongoEditor.TargetMissing"),
  forbidden: () => t("Chen.MongoEditor.WriteDenied"),
  timeout: () => t("Chen.MongoEditor.Timeout"),
  unavailable: () => t("Chen.MongoEditor.Unavailable"),
  write_committed: () => t("Chen.MongoEditor.WriteCommitted"),
  write_in_progress: () => t("Chen.MongoEditor.WriteInProgress"),
  write_outcome_unknown: () => t("Chen.MongoEditor.WriteUnknown"),
  write_request_expired: () => t("Chen.MongoEditor.RequestExpired"),
  idempotency_conflict: () => t("Chen.MongoEditor.RequestConflict")
};
const errorSummary = computed(() =>
  Object.hasOwn(writeErrorLabels, errorCode.value) ? writeErrorLabels[errorCode.value]?.() : ""
);
watch(
  () => props.pending,
  (pending, previous) => {
    if (previous && !pending) {
      error.value = "";
      errorCode.value = "";
    }
  }
);
let controller: AbortController | undefined;
function add() {
  const row: Row = { id: ++seq, key: "", type: "String", input: "", removed: false };
  rows.value.push(row);
  visibleCount.value = rows.value.length;
  void nextTick(() =>
    host.value?.querySelector<HTMLInputElement>(`[data-field-row="${row.id}"] [data-field-key]`)?.focus()
  );
}
function remove(row: Row) {
  if (locked(row) || Array.isArray(source)) return;
  if (row.originalKey === undefined) rows.value = rows.value.filter((r) => r.id !== row.id);
  else row.removed = !row.removed;
}
function changeType(row: Row, kind: Kind) {
  row.type = kind;
  if (kind === row.originalType && row.originalInput !== undefined) row.input = row.originalInput;
  else if (kind === "Null") row.input = "null";
  else if (kind === "Boolean") row.input = row.input === "false" ? "false" : "true";
  else if (kind === "Object" || kind === "Array") row.input = kind === "Object" ? "{}" : "[]";
  else if (kind === "ObjectId" && !/^[\da-f]{24}$/i.test(row.input)) row.input = freshId().$oid;
  else if (kind === "Date" && !row.input.trim()) row.input = new Date().toISOString();
}
function readValue(r: Row): MongoValue {
  if (r.originalKey !== undefined && r.type === r.originalType && r.input === r.originalInput) {
    return (Array.isArray(source) ? source[Number(r.originalKey)] : source[r.originalKey])!;
  }
  const v = r.input.trim();
  const invalid = () => {
    throw Error(t("Chen.MongoEditor.InvalidFieldValue", { type: r.type, field: r.key }));
  };
  switch (r.type) {
    case "String":
      return r.input;
    case "Null":
      return null;
    case "Boolean":
      if (v === "true" || v === "false") return v === "true";
      return invalid();
    case "ObjectId":
      if (!/^[\da-f]{24}$/i.test(v)) return invalid();
      return { $oid: v.toLowerCase() };
    case "Int32":
    case "Int64": {
      if (!/^[+-]?\d{1,20}$/.test(v)) return invalid();
      const n = BigInt(v);
      const edge = 1n << BigInt(r.type === "Int32" ? 31 : 63);
      if (n < -edge || n >= edge) return invalid();
      return { [wrapping[r.type]]: n.toString() };
    }
    case "Date": {
      if (/^-?\d{1,19}$/.test(v)) return { $date: { $numberLong: v } };
      const parts = /^(\d{4}|[+-]\d{6})[-/](\d{1,2})[-/](\d{1,2})(?=$|[Tt ])/.exec(v);
      const date = new Date(v);
      if (!parts || Number.isNaN(date.getTime())) return invalid();
      // Check the entered day before applying the time zone. Date silently rolls February 30 into March.
      const month = Number(parts[2]) - 1;
      const calendar = new Date(0);
      calendar.setUTCFullYear(Number(parts[1]), month, Number(parts[3]));
      if (calendar.getUTCMonth() !== month) return invalid();
      return { $date: date.toISOString() };
    }
    case "Double":
    case "Decimal128":
      if (!v || !/^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?Infinity|NaN)$/.test(v)) return invalid();
      return { [wrapping[r.type]]: v };
    default: {
      if (!v) return invalid();
      const value = parseQueryValue("filter", v, true);
      if ((r.type === "Array" && !Array.isArray(value)) || (r.type === "Object" && !isDoc(value))) return invalid();
      return value;
    }
  }
}
function collect(): { document: MongoDocument; write: MongoWrite } {
  if (props.mode === "json") {
    if (!text.value.trim()) throw Error(t("Chen.MongoEditor.EnterDocument"));
    const document = parseQueryValue("filter", text.value, true);
    if (!isDoc(document)) throw Error(t("Chen.MongoEditor.DocumentObject"));
    if (
      existing &&
      (!own(base, "_id") || !own(document, "_id") || JSON.stringify(document._id) !== JSON.stringify(base._id))
    )
      throw Error(t("Chen.MongoEditor.ImmutableId"));
    return {
      document,
      write: existing ? { operation: "replace", id: base._id!, document } : { operation: "insert", document }
    };
  }
  const document = clone(base);
  const dest = parentOf(document);
  const keys = new Set<string>();
  const set: MongoDocument = Object.create(null);
  const unset: MongoDocument = Object.create(null);
  const path = (key: string) => [...scope, key].join(".");
  // Delete old sibling names first so renaming a / b or reusing a removed name is deterministic.
  for (const row of rows.value) {
    if (row.originalKey !== undefined && (row.removed || row.originalKey !== row.key) && !Array.isArray(dest)) {
      delete dest[row.originalKey];
      unset[path(row.originalKey)] = "";
    }
  }
  for (const r of rows.value) {
    if (r.removed) continue;
    errorRow.value = r.id;
    if (keys.has(r.key)) throw Error(t("Chen.MongoEditor.DuplicateField"));
    keys.add(r.key);
    if (!changed(r)) continue;
    if (
      !r.key ||
      r.key.includes("\0") ||
      blocked.has(r.key) ||
      (existing && (r.key.includes(".") || r.key.startsWith("$")))
    )
      throw Error(t("Chen.MongoEditor.InvalidFieldName"));
    if (existing && !scope.length && r.key === "_id") throw Error(t("Chen.MongoEditor.ImmutableId"));
    const value = readValue(r);
    if (Array.isArray(dest)) dest[Number(r.key)] = value;
    else Object.defineProperty(dest, r.key, { value, writable: true, configurable: true, enumerable: true });
    set[path(r.key)] = value;
    delete unset[path(r.key)];
  }
  errorRow.value = undefined;
  if (!existing) return { document, write: { operation: "insert", document } };
  if (!own(base, "_id")) throw Error(t("Chen.MongoEditor.MissingId"));
  const update: MongoDocument = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  return { document, write: { operation: "update", id: base._id!, update } };
}
async function saveDraft() {
  if (props.pending || busy.value || !props.connected || !dirty.value) return;
  error.value = "";
  errorCode.value = "";
  errorRow.value = undefined;
  const request = new AbortController();
  controller = request;
  try {
    const { document, write } = collect();
    busy.value = true;
    const result = await props.save(write, request.signal);
    if (request.signal.aborted) return;
    if (!existing && result.id !== undefined) document._id = result.id;
    emit("dirty", false);
    emit("saved", document);
  } catch (cause) {
    if (!request.signal.aborted) {
      if (cause instanceof MongoOperationError) errorCode.value = cause.code;
      error.value = operationError(cause, t);
    }
  } finally {
    if (controller === request) {
      busy.value = false;
      controller = undefined;
    }
  }
}
onBeforeUnmount(() => controller?.abort());
</script>
<template>
  <section
    ref="host"
    data-mongo-document-editor
    class="min-w-0 rounded-md border border-primary/50 bg-[var(--workspace-surface-main)] p-2 text-xs"
  >
    <header class="mb-2 flex flex-wrap items-center gap-2">
      <strong class="mr-auto font-semibold">
        {{ existing ? t("Chen.MongoEditor.EditDocument") : t("Chen.MongoEditor.InsertDocument") }}
      </strong>
      <span v-if="scope.length && mode === 'fields'" class="font-ui-mono text-muted">{{ scope.join(".") }}</span>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('Common.Cancel')"
        :disabled="busy || pending"
        @click="emit('cancel')"
      />
      <UButton
        size="xs"
        data-mongo-document-save
        :label="t('Common.Save')"
        :loading="busy"
        :disabled="!connected || pending || busy || !dirty"
        @click="saveDraft"
      />
    </header>
    <UTextarea
      v-if="mode === 'json'"
      :id="id"
      v-model="text"
      :aria-label="t('Chen.MongoEditor.DocumentEjson')"
      class="w-full font-ui-mono"
      :rows="7"
      autoresize
      :maxrows="20"
      :disabled="busy"
      :class="{ 'border-s-2 border-primary': dirty }"
      data-document-json
      spellcheck="false"
    />
    <template v-else>
      <div
        v-for="r in rows.slice(0, visibleCount)"
        :key="r.id"
        :data-field-row="r.id"
        class="field-line"
        :class="{
          'bg-primary/5': changed(r),
          'opacity-60': r.removed,
          'outline-1 outline-error': !!error && errorRow === r.id
        }"
      >
        <UInput
          v-model="r.key"
          size="xs"
          class="min-w-0 font-ui-mono"
          data-field-key
          :aria-label="t('Chen.MongoEditor.FieldName')"
          :disabled="busy || locked(r) || r.removed || Array.isArray(source)"
          :placeholder="t('Chen.MongoEditor.FieldName')"
        />
        <USelect
          :model-value="r.type"
          :items="[...kinds]"
          size="xs"
          :aria-label="t('Chen.MongoEditor.BsonType')"
          class="min-w-0"
          :disabled="busy || locked(r) || r.removed"
          @update:model-value="changeType(r, $event)"
        />
        <UTextarea
          v-model="r.input"
          :rows="1"
          autoresize
          :maxrows="5"
          size="xs"
          class="min-w-0 font-ui-mono"
          :disabled="busy || locked(r) || r.removed || r.type === 'Null'"
          :aria-label="t('Chen.MongoEditor.FieldValue', { field: r.key })"
          data-field-value
          spellcheck="false"
        />
        <UButton
          :icon="r.removed ? 'i-lucide-undo-2' : 'i-lucide-minus'"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="r.removed ? t('Chen.MongoEditor.RestoreField') : t('Chen.MongoEditor.RemoveField')"
          :disabled="busy || locked(r) || Array.isArray(source)"
          @click="remove(r)"
        />
      </div>
      <UButton
        v-if="visibleCount < rows.length"
        size="xs"
        variant="ghost"
        :label="t('Chen.MongoEditor.MoreFields')"
        @click="visibleCount += 32"
      />
      <UButton
        v-if="!Array.isArray(source)"
        icon="i-lucide-plus"
        size="xs"
        variant="ghost"
        color="neutral"
        :label="t('Chen.MongoEditor.AddField')"
        :disabled="busy"
        @click="add"
      />
    </template>
    <div v-if="error" role="alert" class="mt-1 min-w-0 text-error">
      <strong v-if="errorSummary" class="block font-medium">{{ errorSummary }}</strong>
      <p v-if="errorCode !== 'write_outcome_unknown'" class="max-h-32 overflow-auto whitespace-pre-wrap break-words">
        {{ error }}
      </p>
    </div>
  </section>
</template>
<style scoped>
[data-mongo-document-editor] {
  container-type: inline-size;
}
.field-line {
  display: grid;
  grid-template-columns: minmax(5rem, 0.8fr) 6.75rem minmax(6rem, 1.7fr) auto;
  align-items: start;
  gap: 0.25rem;
  padding: 0.125rem 0;
}
@container (max-width:26rem) {
  .field-line {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  }
  .field-line > :nth-child(3) {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
</style>
