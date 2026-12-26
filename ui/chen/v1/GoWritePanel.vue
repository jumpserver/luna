<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { ChenGoApi, GoCopySelection, GoEditColumn, GoEditPlan, GoSession } from "./api";
import type { EditCell } from "./dataEditing";
import type { GoResultLoadingSettings, QueryWorkspaceTab } from "./workspace";
import type { ChenDataViewField } from "~/chen/types";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import DataViewBatchUpdateDialog from "~/chen/components/DataViewBatchUpdateDialog.vue";
import DataViewImportDialog from "~/chen/components/DataViewImportDialog.vue";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { workspaceButtonClass } from "~/shared/theme/workspaceButton";
import { executionActive } from "./api";
import {
  clearEditDraft,
  editChanges,
  editDraftRows,
  editPayloadBytes,
  editRange,
  editRowRef,
  GO_EDIT_LIMIT,
  GO_EDIT_MAX_BYTES,
  hasStagedEdits,
  mergeEditRange,
  stageDeleteRows,
  stageEditCell,
  stageEditCells
} from "./dataEditing";
import GoResultGrid from "./GoResultGrid.client.vue";
import { newChenRequestId } from "./requestId";
import { hasMoreResultRows, resultLoadingLocked } from "./workspace";

const props = defineProps<{
  query: QueryWorkspaceTab;
  session: GoSession;
  api: ChenGoApi;
  visible?: boolean;
  parked?: boolean;
  scalarHeading?: string;
}>();
const emit = defineEmits<{
  apply: [plan: GoEditPlan];
  refresh: [];
  loadingSettings: [settings: GoResultLoadingSettings];
  loadMore: [automatic: boolean];
}>();
const { t } = useI18n();
const toast = useToast();
const error = ref("");
const selected = ref<number[]>([]);
const grid = ref<{
  focusInsert: (row: number) => void;
  stopEditing: (cancel?: boolean) => void;
  snapshotView: () => NonNullable<QueryWorkspaceTab["gridView"]>;
} | null>(null);
const cell = ref<{ row: number; column: GoEditColumn } | null>(null);
const metadataBusy = ref(false);
const previewOpen = ref(false);
const csvOpen = ref(false);
const batchOpen = ref(false);
const draft = computed(() => props.query.edit);
const dirty = computed(() => hasStagedEdits(draft.value));
const count = computed(() => editChanges(draft.value).length);
const policyPending = computed(
  () =>
    props.query.executionEditPlan === draft.value.plan?.plan_id &&
    ["command_review_required", "command_warning_confirmation_required"].includes(
      props.query.execution?.error?.code || ""
    )
);
const cannotDiscard = computed(
  () => props.query.busy || !!props.query.pending || draft.value.busy || executionActive(props.query.execution)
);
const locked = computed(
  () =>
    props.session.state !== "ready" ||
    props.query.console?.state !== "ready" ||
    props.query.busy ||
    props.query.loadingRows ||
    !!props.query.pending ||
    executionActive(props.query.execution) ||
    draft.value.busy ||
    previewOpen.value ||
    draft.value.refreshRequired ||
    policyPending.value
);
const metadata = computed(() => {
  const current = draft.value.metadata;
  return current && current.version === props.query.rows?.id && (current.offset ?? 0) === props.query.rows.offset
    ? current
    : null;
});
const candidate = computed(
  () =>
    !props.query.readOnly &&
    !props.query.resultExecution?.object_plan &&
    !props.query.rows?.query_page?.read_only_reason &&
    !draft.value.transactionStale
);
const supported = computed(() => candidate.value && metadata.value?.supported === true);
const canAttempt = computed(() => candidate.value && !locked.value && !metadata.value);
const tableActions = computed(() =>
  supported.value ? metadata.value?.mode === "table" : canAttempt.value && !!props.query.browseObject
);
const canChange = computed(() => supported.value && !locked.value);
const canInsert = computed(
  () =>
    canChange.value &&
    draft.value.metadata?.mode === "table" &&
    draft.value.metadata.columns.some((column) => column.insertable)
);
const rows = computed(() => editDraftRows(draft.value, props.query.rows!));
const changedCells = computed(() =>
  !dirty.value ? [] : props.query.rows!.rows.flatMap((_, index) => {
    const ref = editRowRef(draft.value, props.query.rows!, index);
    return Object.keys((ref && draft.value.changes[ref]?.values) || {}).map((column) => `${index}:${column}`);
  })
);
const defaultCells = computed(() =>
  draft.value.inserts.flatMap((row, index) =>
    props.query.rows!.columns.flatMap((_, column) =>
      row.values[column] === undefined ? [`${index + props.query.rows!.rows.length}:${column}`] : []
    )
  )
);
const deletedRows = computed(() =>
  !dirty.value ? [] : props.query.rows!.rows.flatMap((_, index) => {
    const ref = editRowRef(draft.value, props.query.rows!, index);
    return ref && draft.value.changes[ref]?.op === "delete" ? [index] : [];
  })
);
const asField = (column: GoEditColumn): ChenDataViewField => ({
  name: column.name,
  sourceColumn: column.name,
  type: column.data_type,
  nullable: column.nullable,
  insertable: column.insertable,
  editable: column.editable
});
const insertFields = computed(() => (draft.value.metadata?.columns || []).map(asField));
const updateFields = computed(() =>
  (draft.value.metadata?.columns || []).filter((column) => column.editable).map(asField)
);
const rowActions = computed<DropdownMenuItem[]>(() =>
  supported.value || canAttempt.value
    ? [
        {
          label: t("Chen.UpdateSelectedRows"),
          icon: "i-lucide-list-restart",
          disabled:
            (!canChange.value && !canAttempt.value) ||
            metadataBusy.value ||
            !selected.value.length ||
            (!canAttempt.value && !updateFields.value.length) ||
            (draft.value.source === "csv" && selected.value.some((row) => row < props.query.rows!.rows.length)),
          onSelect: async () => {
            const selection = selected.value;
            if ((await ensureMetadata(selection)) && selection === selected.value && updateFields.value.length)
              batchOpen.value = true;
          }
        },
        {
          label: t("Chen.DeleteRow"),
          icon: "i-lucide-trash-2",
          disabled:
            (!canChange.value && !canAttempt.value) ||
            metadataBusy.value ||
            !selected.value.length ||
            (draft.value.source === "csv" && selected.value.some((row) => row < props.query.rows!.rows.length)),
          onSelect: deleteRows
        }
      ]
    : []
);
function stageCell(row: number, column: number, value: string | null) {
  if (!canChange.value) return;
  error.value = stageEditCell(draft.value, props.query.rows!, row, column, value) ? "" : t("Chen.GoWriteLimit");
}
function stageFill(cells: EditCell[], skipped: number, fromClipboard: boolean) {
  if (!canChange.value || !props.query.rows || (fromClipboard && !props.session.permissions.can_paste)) return;
  if (cells.length) {
    const result = stageEditCells(draft.value, props.query.rows, cells);
    if (result !== true) {
      error.value = t(result === "size" ? "Chen.GoWritePayloadLimit" : "Chen.GoWriteLimit");
      return;
    }
    error.value = "";
  }
  if (skipped) toast.add({ title: t("Chen.GoFillSkipped", { changed: cells.length, skipped }), color: "warning" });
  if (fromClipboard && cells.some((cell) => cell.row >= props.query.rows!.rows.length))
    toast.add({ title: t("Chen.GoPasteReview"), color: "warning" });
}
let controller: AbortController | undefined;
let loading: Promise<boolean> | undefined;
let resumeMetadata: ((active: boolean) => void) | undefined;

// Keep the original draft protected on close, refresh and rerun while the
// editor or its deferred handoff owns text that has not been validated yet.
function trackInput() {
  const edit = draft.value;
  const signal = controller?.signal;
  edit.pendingInputs++;
  function release() {
    edit.pendingInputs--;
  }
  signal?.addEventListener("abort", release, { once: true });
  return () => {
    if (signal?.aborted) return;
    signal?.removeEventListener("abort", release);
    release();
  };
}

async function stageDeferred(row: number, column: number, value: string, check: Promise<boolean>) {
  const { rows, edit } = props.query;
  const signal = controller?.signal;
  if (!signal || signal.aborted) return;
  const release = trackInput();
  try {
    if ((await check) && !signal.aborted && !props.query.closed && props.query.rows === rows && draft.value === edit)
      stageCell(row, column, value);
  } finally {
    release();
  }
}

async function readMetadata(offset: number, limit: number, current: AbortController) {
  const source = props.query.rows!;
  const consoleId = props.query.console!.id;
  metadataBusy.value = true;
  try {
    const next = await props.api.editMetadata(consoleId, source.id, offset, limit, current.signal);
    if (
      current.signal.aborted ||
      props.query.rows !== source ||
      props.query.console?.id !== consoleId ||
      locked.value ||
      (props.visible === false && !draft.value.pendingInputs)
    )
      return false;
    const merged = mergeEditRange(source, metadata.value, next, offset, limit);
    if (!merged) {
      error.value = t("Chen.GoBrowseMetadataChanged");
      draft.value.refreshRequired = true;
      return false;
    }
    draft.value.metadata = merged;
    if (!merged.supported) error.value = merged.reason ? chenErrorText(merged.reason, t) : t("Chen.GoWriteReadonly");
    return merged.supported;
  } catch (cause) {
    if (!current.signal.aborted) error.value = chenErrorText(cause, t);
    return false;
  } finally {
    if (current === controller) {
      metadataBusy.value = false;
      loading = undefined;
    }
  }
}
async function ensureMetadata(indexes: number[], cell = false) {
  const source = props.query.rows;
  if (!source || !props.query.console) return false;
  error.value = "";
  const current = (controller ??= new AbortController());
  while (!current.signal.aborted && props.query.rows === source && (canAttempt.value || canChange.value)) {
    const range = editRange(source, indexes, metadata.value);
    const hidden = props.visible === false;
    if (hidden && !(cell && draft.value.pendingInputs)) return false;
    if (!range) return canChange.value;
    // A second edited row can require another segment. Wait for this tab
    // to return before starting a new request, then recheck the owner.
    if (hidden) {
      loading ??= new Promise<boolean>((resolve) => {
        resumeMetadata = resolve;
      });
    } else loading ??= readMetadata(range.offset, range.limit, current);
    if (!(await loading)) return false;
  }
  return false;
}
function prepareFill(indexes: number[]) {
  return metadata.value && !editRange(props.query.rows!, indexes, metadata.value)
    ? canChange.value
    : ensureMetadata(indexes);
}
function prepareCell(row: number, index: number): boolean | Promise<boolean> {
  function allowed() {
    const column = metadata.value?.columns[index];
    const insertion = row >= props.query.rows!.rows.length;
    if (
      canChange.value &&
      (insertion ? column?.insertable : column?.editable && editRowRef(draft.value, props.query.rows!, row))
    )
      return true;
    error.value = column?.reason ? chenErrorText(column.reason, t) : t("Chen.GoWriteReadonly");
    return false;
  }
  if (metadata.value && !editRange(props.query.rows!, [row], metadata.value)) return allowed();
  return ensureMetadata([row], true).then((ok) => ok && allowed());
}
function cancelMetadata() {
  controller?.abort();
  resumeMetadata?.(false);
  resumeMetadata = undefined;
  controller = undefined;
  loading = undefined;
  metadataBusy.value = false;
}
watch(
  [
    () => props.query.rows?.id,
    () => props.query.rows?.offset,
    () => props.query.resultExecution?.object_plan?.plan_id,
    () => props.query.console?.id,
    () => props.query.console?.transaction?.revision,
    () => props.session.id,
    () => props.session.state,
    () => props.query.console?.state,
    draft
  ],
  () => {
    cancelMetadata();
    error.value = "";
    cell.value = null;
    previewOpen.value = batchOpen.value = csvOpen.value = false;
    if (!dirty.value) draft.value.metadata = null;
  },
  { flush: "sync" }
);
watch(
  [locked, () => props.visible],
  ([blocked, visible]) => {
    if (blocked) cancelMetadata();
    else if (visible === false) {
      // A normal tab switch can finish a keyed edit on the original page.
      grid.value?.stopEditing();
      if (!draft.value.pendingInputs) cancelMetadata();
    } else if (resumeMetadata) {
      resumeMetadata(true);
      resumeMetadata = undefined;
      loading = undefined;
    }
  },
  { flush: "sync" }
);
let copyController: AbortController | undefined;
onBeforeUnmount(() => {
  cancelMetadata();
  copyController?.abort();
});
const sqlCopyDisabled = computed(
  () =>
    !!props.query.resultExecution?.object_plan ||
    metadataBusy.value ||
    locked.value ||
    dirty.value ||
    props.visible === false
);
watch(
  () => [sqlCopyDisabled.value, props.query.rows, props.query.console?.id],
  () => copyController?.abort(),
  { flush: "sync" }
);
async function copySQL(operation: "insert" | "update", selection: GoCopySelection) {
  const source = props.query.rows;
  const consoleId = props.query.console?.id;
  if (!source || !consoleId || !props.session.permissions.can_copy || sqlCopyDisabled.value)
    throw new Error(t("Chen.GoCopySqlLocked"));
  copyController?.abort();
  const current = new AbortController();
  copyController = current;
  const result = await props.api.copySQL(consoleId, source.id, operation, selection, current.signal);
  if (
    current.signal.aborted ||
    props.query.rows !== source ||
    props.query.console?.id !== consoleId ||
    !props.session.permissions.can_copy ||
    sqlCopyDisabled.value
  )
    throw new Error(t("Chen.GoCopySqlLocked"));
  return result;
}

async function addRow() {
  if (!(await ensureMetadata([])) || !canInsert.value || count.value >= GO_EDIT_LIMIT) return;
  grid.value?.focusInsert(rows.value.rows.length);
  draft.value.inserts.push({ id: newChenRequestId(), values: {} });
  draft.value.plan = null;
}
async function deleteRows() {
  const selection = selected.value;
  if (!(await ensureMetadata(selection)) || selection !== selected.value || !canChange.value || !props.query.rows)
    return;
  if (!stageDeleteRows(draft.value, props.query.rows, selected.value)) error.value = t("Chen.GoWriteLimit");
  selected.value = [];
}
const cellValue = ref("");
const cellMode = ref("value");
const cellInitial = ref("");
const cellPristine = computed(() => `${cellMode.value}:${cellValue.value}` === cellInitial.value);
const cellModes = computed(() => [
  { value: "value", label: t("Chen.Value") },
  ...(cell.value?.column.nullable ? [{ value: "null", label: "NULL" }] : []),
  ...(cell.value && cell.value.row >= props.query.rows!.rows.length ? [{ value: "default", label: "DEFAULT" }] : [])
]);
async function editCell(row: number, columnIndex: number, pasted?: string) {
  const selection = selected.value;
  if (
    !(await prepareCell(row, columnIndex)) ||
    selection !== selected.value ||
    !canChange.value ||
    props.visible === false
  )
    return;
  const column = draft.value.metadata?.columns.find((item) => item.index === columnIndex);
  if (!column) return;
  cell.value = { row, column };
  const value = pasted ?? rows.value.rows[row]?.[columnIndex];
  cellValue.value = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  cellMode.value = value === undefined ? "default" : value === null ? "null" : "value";
  cellInitial.value = `${cellMode.value}:${cellValue.value}`;
}
async function setNull(row: number, index: number) {
  const selection = selected.value;
  if ((await prepareCell(row, index)) && selection === selected.value) stageCell(row, index, null);
}
async function openImport() {
  if ((await ensureMetadata([])) && canInsert.value && props.session.permissions.can_upload) csvOpen.value = true;
}
function saveCell() {
  if (!cell.value || !canChange.value) return;
  const { row, column } = cell.value;
  if (cellMode.value === "default") {
    const insertion = draft.value.inserts[row - props.query.rows!.rows.length];
    if (insertion) {
      delete insertion.values[column.index];
      draft.value.plan = null;
    }
  } else if (
    !stageEditCell(
      draft.value,
      props.query.rows!,
      row,
      column.index,
      cellMode.value === "null" ? null : cellValue.value
    )
  ) {
    error.value = t("Chen.GoWriteLimit");
    return;
  }
  cell.value = null;
}
function batch(field: ChenDataViewField, value: unknown) {
  if (!canChange.value) return;
  const column = draft.value.metadata?.columns.find((item) => item.name === field.name);
  if (!column) return;
  for (const row of selected.value) {
    if (!stageEditCell(draft.value, props.query.rows!, row, column.index, value === null ? null : String(value))) {
      error.value = t("Chen.GoWriteLimit");
      break;
    }
  }
}
function importRows(values: Record<string, string | null>[]) {
  if (!canInsert.value || !props.session.permissions.can_upload || Object.keys(draft.value.changes).length) return;
  if (count.value + values.length > GO_EDIT_LIMIT) {
    error.value = t("Chen.GoWriteLimit");
    return;
  }
  const columns = draft.value.metadata!.columns;
  draft.value.inserts.push(
    ...values.map((row) => ({
      id: newChenRequestId(),
      values: Object.fromEntries(
        Object.entries(row).map(([name, value]) => [columns.find((column) => column.name === name)!.index, value])
      )
    }))
  );
  draft.value.source = "csv";
  draft.value.plan = null;
}
async function preview() {
  grid.value?.stopEditing();
  if (metadataBusy.value || draft.value.pendingInputs) return;
  const { console, rows, edit } = props.query;
  if (!canChange.value || !dirty.value || !console || !rows) return;
  const changes = editChanges(edit);
  if (editPayloadBytes(changes, edit.source) > GO_EDIT_MAX_BYTES) {
    error.value = t("Chen.GoWritePayloadLimit");
    return;
  }
  const sessionId = props.session.id;
  const revision = console.transaction?.revision;
  const current = () =>
    draft.value === edit && props.query.rows === rows && props.query.console?.id === console.id &&
    props.query.console.state === "ready" && props.query.console.transaction?.revision === revision &&
    props.session.id === sessionId && props.session.state === "ready" && !props.query.closed && !edit.refreshRequired;
  edit.busy = true;
  error.value = "";
  try {
    const plan = await props.api.previewEdits(console.id, rows.id, changes, edit.source);
    if (!current()) return;
    edit.plan = plan;
    previewOpen.value = true;
  } catch (cause) {
    if (current()) error.value = chenErrorText(cause, t);
  } finally {
    edit.busy = false;
  }
}
function apply() {
  if (
    !previewOpen.value ||
    props.visible === false ||
    !draft.value.plan ||
    props.session.state !== "ready" ||
    draft.value.busy ||
    props.query.busy ||
    props.query.pending ||
    executionActive(props.query.execution)
  )
    return;
  previewOpen.value = false;
  emit("apply", draft.value.plan);
}
const discardOpen = ref(false);
function discard() {
  discardOpen.value = false;
  if (cannotDiscard.value) return;
  grid.value?.stopEditing(true);
  cancelMetadata();
  clearEditDraft(draft.value);
  error.value = "";
}
defineExpose({ snapshotView: () => grid.value?.snapshotView() });
</script>

<template>
  <div
    class="flex min-h-0 flex-1 flex-col"
    data-chen-write-panel
    @copy.capture="
      (event) => {
        if (!session.permissions.can_copy) event.preventDefault();
      }
    "
    @paste.capture="
      (event) => {
        if (!session.permissions.can_paste) event.preventDefault();
      }
    "
  >
    <p v-if="draft.source === 'csv'" class="px-3 py-1 text-xs text-muted">{{ t("Chen.GoWriteCsvBatchHint") }}</p>
    <p v-if="draft.transactionStale" role="status" class="px-3 py-2 text-xs text-default">
      {{ t("Chen.Transaction.ResultStale") }}
    </p>
    <p v-else-if="error" role="alert" class="px-3 py-2 text-xs text-error">{{ error }}</p>
    <p v-if="draft.saveError && !query.execution?.edit" role="alert" class="px-3 py-2 text-xs text-error">
      {{ chenErrorText(draft.saveError, t) }}
    </p>
    <p v-if="draft.status && draft.status !== 'committed'" role="status" class="px-3 py-2 text-xs text-warning">
      {{
        t(
          draft.status === "rolled_back" && !dirty
            ? "Chen.Transaction.RolledBack"
            : `Chen.GoWriteOutcome_${draft.status}`
        )
      }}
    </p>
    <GoResultGrid
      ref="grid"
      view-on-open
      :rows="rows"
      :parked="parked"
      :scalar-heading="scalarHeading"
      :view-id="query.resultViewId"
      :initial-view="query.gridView"
      :result-cache="!query.browseObject && query.rows?.query_page?.mode !== 'database' ? api : undefined"
      :row-actions="rowActions"
      :display-mode="query.browseObject ? 'table' : 'query'"
      :loading-settings="query.loadingSettings"
      :page-size-control="!!query.browseObject"
      :loading-settings-disabled="locked || dirty || metadataBusy || draft.pendingInputs > 0"
      :max-batch-size="
        query.rows?.query_page?.mode === 'database'
          ? query.rows.query_page.max_page_size
          : query.rows?.browse?.supported
            ? query.rows.browse.max_page_size
            : 1000
      "
      :can-load-more="
        session.state === 'ready' &&
        !resultLoadingLocked(query) &&
        !metadataBusy &&
        !query.loadMoreFailed &&
        hasMoreResultRows(query)
      "
      :active="visible !== false"
      :prepare-cell="prepareCell"
      :track-input="trackInput"
      :prepare-fill="prepareFill"
      :can-attempt="canAttempt"
      :readonly-ready="!!metadata && !locked"
      :nullable-columns="draft.metadata?.columns.filter((column) => column.nullable).map((column) => column.index)"
      :can-copy="session.permissions.can_copy"
      :can-paste="session.permissions.can_paste"
      :copy-sql="copySQL"
      :sql-copy-disabled="sqlCopyDisabled"
      :editable-columns="
        canChange && draft.source !== 'csv'
          ? draft.metadata?.columns.filter((column) => column.editable).map((column) => column.index)
          : []
      "
      :insertable-columns="
        canInsert ? draft.metadata?.columns.filter((column) => column.insertable).map((column) => column.index) : []
      "
      :original-row-count="query.rows!.rows.length"
      :changed-cells="changedCells"
      :default-cells="defaultCells"
      :deleted-rows="deletedRows"
      class="min-h-0 flex-1"
      @loading-settings="emit('loadingSettings', $event)"
      @load-more="emit('loadMore', true)"
      @selection="selected = $event"
      @fill="stageFill"
      @edit="editCell"
      @change="stageCell"
      @deferred-change="stageDeferred"
      @set-null="setNull"
    >
      <template #toolbar-start>
        <slot name="source" />
        <span v-if="metadataBusy" role="status" class="text-xs text-muted">{{ t("Chen.LoadingTableMetadata") }}</span>
        <template v-if="supported || canAttempt || dirty">
          <UButton
            v-if="tableActions"
            icon="i-lucide-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            :class="workspaceButtonClass"
            :label="t('Chen.AddRow')"
            :disabled="metadataBusy || (!canAttempt && !canInsert) || count >= GO_EDIT_LIMIT"
            @click="addRow"
          />
          <UButton
            icon="i-lucide-trash-2"
            size="xs"
            color="neutral"
            variant="ghost"
            :class="workspaceButtonClass"
            :label="t('Chen.DeleteRow')"
            :disabled="
              metadataBusy ||
              (!canAttempt && !canChange) ||
              !selected.length ||
              (draft.source === 'csv' && selected.some((row) => row < query.rows!.rows.length))
            "
            @click="deleteRows"
          />
          <UButton
            v-if="dirty"
            icon="i-lucide-eye"
            size="xs"
            :label="t('Chen.PreviewAndSave')"
            :loading="draft.busy"
            :disabled="!canChange || metadataBusy"
            @click="preview"
          />
          <UPopover v-if="dirty" v-model:open="discardOpen">
            <UButton
              icon="i-lucide-undo-2"
              size="xs"
              color="neutral"
              variant="ghost"
              :class="workspaceButtonClass"
              :label="t('Chen.Discard')"
              :disabled="cannotDiscard"
            />
            <template #content>
              <div class="flex items-center gap-2 p-2 text-sm">
                {{ t("Chen.DiscardUnsavedChanges") }}
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :label="t('Common.Cancel')"
                  autofocus
                  @click="discardOpen = false"
                />
                <UButton size="xs" color="error" :label="t('Chen.Discard')" @click="discard" />
              </div>
            </template>
          </UPopover>
          <span v-if="dirty" class="text-xs text-muted">
            {{ t("Chen.GoWritePending", { count, limit: GO_EDIT_LIMIT }) }}
          </span>
        </template>
        <!-- The server reason is untranslated detail; the chip itself says why edit actions are absent. -->
        <span
          v-else-if="draft.metadata?.supported === false"
          class="inline-flex items-center gap-1 px-1 text-xs text-muted"
          :title="draft.metadata.reason"
          data-edit-read-only
        >
          <UIcon name="i-lucide-lock" class="size-3.5" />
          {{ t("Chen.GoV1GridReadOnly") }}
        </span>
      </template>
      <template #settings-actions><slot name="settings-actions" /></template>
      <template #toolbar-end>
        <UButton
          icon="i-lucide-refresh-cw"
          size="xs"
          color="neutral"
          variant="ghost"
          :class="workspaceButtonClass"
          :aria-label="t('Chen.RefreshData')"
          :title="t('Chen.RefreshData')"
          :disabled="
            query.loadingRows ||
            dirty ||
            draft.pendingInputs > 0 ||
            query.busy ||
            !!query.pending ||
            executionActive(query.execution) ||
            session.state !== 'ready'
          "
          @click="emit('refresh')"
        />
        <UButton
          v-if="tableActions && session.permissions.can_upload"
          icon="i-lucide-upload"
          size="xs"
          color="neutral"
          variant="ghost"
          :class="workspaceButtonClass"
          :aria-label="t('Chen.ImportCsv')"
          :disabled="
            metadataBusy ||
            (!canAttempt && !canInsert) ||
            count >= GO_EDIT_LIMIT ||
            Object.keys(draft.changes).length > 0
          "
          :title="t('Chen.GoWriteCsvBatchHint')"
          @click="openImport"
        />
        <slot name="actions" />
      </template>
    </GoResultGrid>
    <DataViewImportDialog
      v-if="csvOpen"
      v-model:open="csvOpen"
      :fields="insertFields"
      :max-rows="GO_EDIT_LIMIT - count"
      @confirm="importRows"
    />
    <DataViewBatchUpdateDialog
      v-if="batchOpen"
      v-model:open="batchOpen"
      :fields="updateFields"
      :row-count="selected.length"
      @confirm="batch"
    />
    <UModal
      :open="!!cell"
      :title="t('Chen.GoWriteEditCell')"
      :dismissible="cellPristine"
      :ui="{ content: 'sm:max-w-3xl' }"
      @update:open="
        (value) => {
          if (!value) cell = null;
        }
      "
    >
      <template #body>
        <div
          class="space-y-3"
          @copy.capture="
            (event) => {
              if (!session.permissions.can_copy) event.preventDefault();
            }
          "
          @paste.capture="
            (event) => {
              if (!session.permissions.can_paste) event.preventDefault();
            }
          "
        >
          <p class="text-sm">{{ cell?.column.name }} · {{ cell?.column.data_type }}</p>
          <USelect v-model="cellMode" size="xs" :items="cellModes" class="w-full" />
          <UTextarea
            v-model="cellValue"
            class="w-full font-ui-mono"
            :rows="8"
            autoresize
            :maxrows="24"
            :disabled="cellMode !== 'value'"
            :aria-label="t('Chen.Value')"
            @keydown.ctrl.enter.prevent="saveCell"
            @keydown.meta.enter.prevent="saveCell"
          />
          <p class="text-xs text-muted">{{ t("Chen.GoWriteCellHint") }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="cell = null" />
          <UButton :label="t('Chen.GoWriteStage')" :disabled="!canChange" @click="saveCell" />
        </div>
      </template>
    </UModal>
    <UModal
      :open="previewOpen && visible !== false"
      :title="t('Chen.SaveChanges')"
      :ui="{ content: 'sm:max-w-4xl' }"
      @update:open="previewOpen = $event"
    >
      <template #body>
        <div
          class="space-y-3"
          @copy.capture="
            (event) => {
              if (!session.permissions.can_copy) event.preventDefault();
            }
          "
          @paste.capture="
            (event) => {
              if (!session.permissions.can_paste) event.preventDefault();
            }
          "
        >
          <p class="text-sm">{{ t("Chen.GoWritePreviewHint") }}</p>
          <p class="text-xs">
            {{ t("Chen.Updates") }}: {{ draft.plan?.update_count }} · {{ t("Chen.Inserts") }}:
            {{ draft.plan?.insert_count }} · {{ t("Chen.Deletes") }}: {{ draft.plan?.delete_count }}
          </p>
          <pre class="max-h-[50vh] overflow-auto rounded bg-elevated p-3 font-ui-mono text-xs">{{
            draft.plan?.sql
          }}</pre>
          <p class="text-xs text-warning">
            {{ t(query.console?.purpose === "browse" ? "Chen.GoWriteBrowseCommitHint" : "Chen.GoWriteTransactionHint") }}
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="previewOpen = false" />
          <UButton
            icon="i-lucide-save"
            :label="t('Chen.SaveChanges')"
            :disabled="session.state !== 'ready' || query.console?.state !== 'ready' || query.busy || !!query.pending"
            @click="apply"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
