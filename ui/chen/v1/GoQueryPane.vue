<script setup lang="ts">
import type {
  ChenGoApi,
  GoBrowseRequest,
  GoEditPlan,
  GoExecution,
  GoExportFormat,
  GoProgramIntent,
  GoProgramRef,
  GoQueryPageRequest,
  GoRows,
  GoSession,
  GoTransactionRequest
} from "./api";
import type { ProgramRunRecord } from "./programRunRecord";
import type { GoSqlEditorSnapshot } from "./sqlAi";
import type { ExportTaskAction, GoResultLoadingSettings, QueryPlanRun, QueryWorkspaceTab } from "./workspace";
import type { ChenSqlAiOperation } from "~/chen/composables/useChenSqlAiSessions";
import type { ChenSqlSnippet } from "~/chen/composables/useChenSqlSnippets";
import type { ChenSqlKeywordCase } from "~/chen/composables/useChenWorkspacePreferences";
import { createReusableTemplate, useElementSize, useIntervalFn, useLocalStorage } from "@vueuse/core";
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import ExecutionPlanTree from "~/chen/components/ExecutionPlanTree.vue";
import SqlSnippetSaveDialog from "~/chen/components/SqlSnippetSaveDialog.vue";
import SqlSnippetSelectDialog from "~/chen/components/SqlSnippetSelectDialog.vue";
import { chenSqlSnippetRequests, useChenSqlSnippets } from "~/chen/composables/useChenSqlSnippets";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { chenSqlDialects } from "~/chen/utils/sqlDialect";
import { chenUnrestrictedMutations } from "~/chen/utils/sqlSafety";
import { isChenFavoriteOrg } from "~/composables/useApiRequest";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useWebSessionLock } from "~/composables/useWebSessionLock";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { isDesktopRuntime } from "~/utils/runtime";
import { executionActive, executionCanCancel } from "./api";
import { editDirty } from "./dataEditing";
import GoBrowsePanel from "./GoBrowsePanel.vue";
import GoConsolePane from "./GoConsolePane.vue";
import GoExportPanel from "./GoExportPanel.vue";
import GoQueryContextMenu from "./GoQueryContextMenu.vue";
import GoResultFooter from "./GoResultFooter.vue";
import GoResultSql from "./GoResultSql.vue";
import GoRunHistory from "./GoRunHistory.vue";
import GoRunSnapshot from "./GoRunSnapshot.vue";
import GoTransactionControls from "./GoTransactionControls.vue";
import GoWritePanel from "./GoWritePanel.vue";
import MonacoSqlEditor from "./MonacoSqlEditor.client.vue";
import { queryResultSnapshot } from "./programRunRecord";
import { sameResultColumns } from "./resultGrid";
import {
  additionalRunOutcome,
  isMySQLFunctionReturn,
  objectGridVisible,
  programResultTitle,
  programSideEffectsMessage,
  queryResultTitle,
  runTime,
  transactionNoticeKey
} from "./resultPresentation";
import { reviewTicketUrl } from "./review";
import { usePaneResize } from "./usePaneResize";
import { keepResultSelection, loadQueryPlan, recoverableObjectDraft } from "./workspace";

const props = defineProps<{
  query: QueryWorkspaceTab;
  session: GoSession;
  api: ChenGoApi;
  single: boolean;
  visible: boolean;
  dataOnly?: boolean;
  resultsOnly?: boolean;
  querySource?: { label: string; target: string; bound: boolean };
  canLocateDefinition?: boolean;
  mysqlProcedureEditor?: boolean;
  mysqlFunctionRef?: GoProgramRef;
  pinnedView?: boolean;
  reviewCoreSite?: string;
  orgId?: string;
  ownerActive: () => boolean;
  aiAvailable?: boolean;
  sqlKeywordCase?: ChenSqlKeywordCase;
}>();
const emit = defineEmits<{
  returnToOwner: [];
  sql: [value: string];
  applyEdits: [plan: GoEditPlan, target?: QueryWorkspaceTab];
  uploadSql: [sql: string];
  refreshData: [target?: QueryWorkspaceTab];
  browse: [request: GoBrowseRequest, target?: QueryWorkspaceTab];
  queryPage: [request: GoQueryPageRequest, target?: QueryWorkspaceTab];
  cachedResult: [target?: QueryWorkspaceTab];
  restoreProgram: [];
  cursor: [intent: GoProgramIntent];
  loadingSettings: [settings: GoResultLoadingSettings, target?: QueryWorkspaceTab];
  loadMore: [automatic: boolean, target?: QueryWorkspaceTab];
  run: [sql: string, version: number];
  explain: [sql: string, version: number];
  cancel: [target?: QueryWorkspaceTab];
  review: [executionId: string, confirmationId?: string, target?: QueryWorkspaceTab];
  confirmWarning: [executionId: string, confirmationId?: string, target?: QueryWorkspaceTab];
  policyCancel: [executionId: string, confirmationId: string, target?: QueryWorkspaceTab];
  transaction: [request: GoTransactionRequest, target?: QueryWorkspaceTab];
  confirmImplicit: [executionId: string, target?: QueryWorkspaceTab];
  export: [
    mode: "cached" | "query",
    format: GoExportFormat,
    snapshot: { sql: string; resultId: string; version: number; rows?: number },
    target?: QueryWorkspaceTab
  ];
  exportAction: [id: string, action: ExportTaskAction, target?: QueryWorkspaceTab];
  ai: [operation: ChenSqlAiOperation];
  recover: [target?: QueryWorkspaceTab];
  reconnect: [target?: QueryWorkspaceTab];
  rows: [id: string, offset?: number, target?: QueryWorkspaceTab];
  retryRows: [target?: QueryWorkspaceTab];
  pane: [value: QueryWorkspaceTab["resultPane"], target?: QueryWorkspaceTab];
  closePlan: [number: number, target?: QueryWorkspaceTab];
  closePinned: [target: QueryWorkspaceTab];
  pin: [sql: string, title: string, view?: QueryWorkspaceTab["gridView"]];
  selectPinned: [id: string | null];
  restore: [sql: string];
}>();
const { t } = useI18n();
const runScope = ref<"selection" | "current">("current");
const runLabel = computed(() => t(runScope.value === "selection" ? "Chen.RunSelected" : "Chen.GoV1RunCurrent"));
const editor = ref<{
  focus: () => void;
  run: () => Promise<void> | undefined;
  runAll: () => void;
  explain: () => void;
  format: () => void;
  insertText: (text: string) => void;
  appendText: (text: string) => boolean;
  snapshot: () => GoSqlEditorSnapshot;
  replaceDocument: (sql: string) => boolean;
} | null>(null);
const coreUser = useUserInfoStore();
const snippetOrgId = props.orgId || coreUser.orgId;
const clientReady = useClientSessionReady(() => coreUser.currentAccountId);
const webLock = !props.single && !isDesktopRuntime() ? useWebSessionLock().state : null;
const coreReady = computed(() =>
  coreUser.loggedIn && !!coreUser.currentUser?.userId && clientReady.value &&
  (!webLock || (webLock.value.ready && !webLock.value.locked && !webLock.value.loggingOut))
);
const toast = useToast();
const coreIdentity = () =>
  JSON.stringify([coreUser.currentAccountId, coreUser.currentSite, coreUser.currentUser?.userId, coreUser.orgId, props.orgId]);
// Bind this query to its original Core account/organization; Chen credentials are never used here.
const originalCoreIdentity = coreIdentity();
const snippetUnavailable = computed(() => {
  if (!coreReady.value) return t("Chen.GoSnippetNoCore");
  if (
    !props.ownerActive() ||
    coreIdentity() !== originalCoreIdentity ||
    (props.reviewCoreSite && props.reviewCoreSite !== coreUser.currentSite)
  )
    return t("Chen.GoSnippetCoreChanged");
  if (!isChenFavoriteOrg(snippetOrgId)) return t("Chen.FavoriteOrganizationRequired");
  if (!Object.hasOwn(chenSqlDialects, props.session.dialect))
    return t("Chen.GoSnippetUnsupported", { dialect: props.session.dialect });
  return "";
});
const snippetsAvailable = computed(() => !snippetUnavailable.value && props.visible && props.session.state === "ready");
const canSaveSnippet = computed(() => snippetsAvailable.value && props.session.permissions.can_copy);
const canInsertSnippet = computed(
  () => snippetsAvailable.value && props.session.permissions.can_paste && props.query.kind !== "preview"
);
const sqlSnippets = useChenSqlSnippets(() => props.session.dialect, chenSqlSnippetRequests(snippetOrgId));
const saveSnippetOpen = ref(false);
const selectSnippetOpen = ref(false);
const snippetError = ref("");
const snippetConflict = ref("");
let snippetGeneration = 0;
function resetSnippets() {
  snippetGeneration += 1;
  saveSnippetOpen.value = false;
  selectSnippetOpen.value = false;
  snippetError.value = "";
  snippetConflict.value = "";
  sqlSnippets.reset();
}
watch(
  () => [
    props.query.id,
    props.query.kind,
    props.session.id,
    props.session.dialect,
    props.session.state,
    props.visible,
    coreIdentity(),
    coreReady.value,
    props.ownerActive(),
    props.session.permissions.can_copy,
    props.session.permissions.can_paste
  ],
  resetSnippets,
  { flush: "sync" }
);
onBeforeUnmount(resetSnippets);

async function loadSnippetPage(page: number) {
  if (!snippetsAvailable.value || sqlSnippets.deletingId.value) return;
  const generation = snippetGeneration;
  snippetError.value = "";
  try {
    await sqlSnippets.load(page);
  } catch (cause) {
    if (generation === snippetGeneration) snippetError.value = `${t("Chen.LoadSqlFailed")}: ${chenErrorText(cause, t)}`;
  }
}
function openSnippets() {
  if (!snippetsAvailable.value) return;
  selectSnippetOpen.value = true;
  void loadSnippetPage(1);
}
function openSaveSnippet() {
  if (!canSaveSnippet.value || sqlSnippets.saving.value) return;
  snippetError.value = "";
  snippetConflict.value = "";
  saveSnippetOpen.value = true;
}
async function saveSnippet(name: string, shared = false, replace = false) {
  if (!saveSnippetOpen.value || !canSaveSnippet.value || sqlSnippets.saving.value) return;
  const trimmedName = name.trim();
  const sql = editor.value?.snapshot().documentSql ?? props.query.sql;
  snippetError.value = "";
  snippetConflict.value = "";
  if (!trimmedName || !sql.trim()) {
    snippetError.value = t("Chen.GoSnippetRequired");
    return;
  }
  if ([...trimmedName].length > 128 || [...sql].length > 65536) {
    snippetError.value = t("Chen.GoSnippetLimit");
    return;
  }
  const generation = snippetGeneration;
  try {
    const result = await sqlSnippets.save(trimmedName, sql, shared, replace);
    if (generation !== snippetGeneration || !result) return;
    if (result === "exists") {
      snippetConflict.value = trimmedName;
      return;
    }
    if (result === "conflict") {
      snippetError.value = t("Chen.SaveSqlNameConflict", { name: trimmedName });
      return;
    }
    saveSnippetOpen.value = false;
    toast.add({ title: t("Chen.SaveSucceeded"), color: "success" });
  } catch (cause) {
    if (generation === snippetGeneration) snippetError.value = `${t("Chen.SaveSqlFailed")}: ${chenErrorText(cause, t)}`;
  }
}
function insertSnippet(snippet: ChenSqlSnippet) {
  if (
    !selectSnippetOpen.value ||
    !canInsertSnippet.value ||
    sqlSnippets.loading.value ||
    sqlSnippets.deletingId.value ||
    !sqlSnippets.snippets.value.includes(snippet) ||
    snippet.module !== props.session.dialect
  )
    return;
  if (editor.value?.appendText(snippet.content)) {
    selectSnippetOpen.value = false;
  }
}
async function deleteSnippet(snippet: ChenSqlSnippet) {
  if (
    !selectSnippetOpen.value ||
    !snippetsAvailable.value ||
    !snippet.isOwner ||
    sqlSnippets.loading.value ||
    sqlSnippets.deletingId.value ||
    !sqlSnippets.snippets.value.includes(snippet)
  )
    return;
  const generation = snippetGeneration;
  snippetError.value = "";
  try {
    const deleted = await sqlSnippets.remove(snippet.id);
    if (deleted && generation === snippetGeneration) toast.add({ title: t("Chen.DeleteSucceeded"), color: "success" });
  } catch (cause) {
    if (generation === snippetGeneration)
      snippetError.value = `${t("Chen.DeleteSqlFailed")}: ${chenErrorText(cause, t)}`;
  }
}
const connected = computed(() => props.session.state === "ready" && props.query.console?.state === "ready");
const ready = computed(() => connected.value && !props.query.closeActivity && props.query.closeReceipt?.outcome !== "unknown");
const editorError = ref("");
const writePanel = useTemplateRef<InstanceType<typeof GoWritePanel>>("writePanel");
const pinned = computed(() => props.query.pinnedResults);
const pinnedId = computed({
  get: () => props.query.pinnedResultId,
  set: (id: string | null) => {
    emit("selectPinned", id);
  }
});
const pinnedResult = computed(() => pinned.value.find((item) => item.id === pinnedId.value));
const showingPin = computed(() => !!pinnedResult.value && props.query.resultPane === "results");
const awaitingRefresh = computed(() => {
  const { edit, rows, browseObject } = props.query;
  return (
    edit.refreshRequired &&
    !edit.refreshError &&
    !edit.transactionStale &&
    (edit.status === "committed" || edit.status === "staged") &&
    (browseObject ? rows?.browse : rows?.query_page)?.requires_reexecution_confirmation
  );
});
// The editor may already contain another statement. Only use the execution that owns these rows.
const loadedResultSql = computed(
  () =>
    props.query.rows?.source_sql ||
    props.query.resultExecution?.statement_results.find((item) => item.result_id === props.query.rows?.id)
      ?.source_sql ||
    props.query.resultSql
);
const cursorOptions = computed(() => {
  const rows = props.query.rows;
  const tx = props.query.console?.transaction;
  if (!rows?.cursor_source || !tx?.manual || tx.state !== "active") return [];
  return rows.cursor_source.cells
    .filter((c) => c.row >= rows.offset && c.row < rows.offset + rows.rows.length)
    .map((c) => ({
      value: `${c.row}/${c.column}`,
      label: `${c.row + 1} · ${rows.columns[c.column]?.name || ""}`,
      row: c.row,
      column: c.column
    }));
});
const cursorKey = ref("");
watch(
  cursorOptions,
  (items) => {
    if (!items.some((c) => c.value === cursorKey.value)) cursorKey.value = items[0]?.value || "";
  },
  { immediate: true }
);
function fetchCursor() {
  const cell = cursorOptions.value.find((c) => c.value === cursorKey.value);
  const rows = props.query.rows;
  if (!cell || !rows?.cursor_source || !props.query.console) return;
  emit("cursor", {
    action: "fetchCursor",
    ref: rows.cursor_source.ref,
    oid: rows.cursor_source.oid,
    consoleId: props.query.console.id,
    cursor: { result_id: rows.id, row: cell.row, column: cell.column, limit: 100 }
  });
}
function pinResult() {
  if (!props.query.rows || editDirty(props.query.edit) || props.query.edit.busy || props.query.loadingRows) return;
  emit("pin", loadedResultSql.value, queryResultTitle(loadedResultSql.value), writePanel.value?.snapshotView());
}
function closePin(id: string) {
  const query = pinned.value.find((item) => item.id === id);
  if (query) emit("closePinned", query);
}
const historyOpen = ref(false);
const queryRecords = computed(() => (props.query.runs || []).filter((r) => r.source === "query"));
const resultsCollapsed = ref(false);
const selectedResultId = ref("");
const showObjectGrid = computed(() => objectGridVisible(props.resultsOnly, props.query.execution,
  props.query.pending?.objectPlanId, props.query.rows?.id));
const extraObjectOutcome = computed(() => props.query.execution?.object_plan &&
  additionalRunOutcome(props.query.execution.status, props.query.execution.object_plan.outcome));
watch(() => queryRecords.value[0]?.key, () => { selectedResultId.value = ""; }, { flush: "sync" });
function openQuerySnapshot(run: ProgramRunRecord) {
  selectedResultId.value = "";
  pinnedId.value = null;
  emit("pane", `snapshot:${run.key}`);
  historyOpen.value = false;
  resultsCollapsed.value = false;
}
const visibleSnapshot = computed(() => props.dataOnly || props.resultsOnly
  ? undefined
  : queryResultSnapshot(props.query, queryRecords.value, selectedResultId.value));
// Only an empty, untouched grid may survive an ordinary submission. Each
// result, draft, row identifier and history item still has its own owner.
const resultView = computed(() => props.query.resultViewId || props.query.rows?.id);
const panelKey = ref(0);
const gridUsed = ref(false);
function markGridUsed() {
  gridUsed.value = true;
}
watch(
  [
    () => props.session.id,
    () => props.session.permissions,
    () => props.query.console?.id,
    () => props.query.console?.database,
    () => props.query.console?.schema,
    ready
  ],
  markGridUsed,
  { deep: true, flush: "sync" }
);
// The deep permission watch fires even when this boolean stays false.
// Only discard the empty grid if a tab switch overlaps a request.
watch(
  () => !props.visible && !!(props.query.pending || props.query.loadingRows || executionActive(props.query.execution)),
  (hiddenWhileRunning) => {
    if (hiddenWhileRunning) markGridUsed();
  },
  { flush: "sync" }
);
function reusableColumns(loadingNext = false) {
  const q = props.query;
  const result = q.resultExecution;
  const rows = q.rows;
  const tx = q.console?.transaction;
  if (
    gridUsed.value || !props.visible || !rows || !result || q.kind !== "query" || props.querySource?.bound || props.dataOnly || props.resultsOnly ||
    !ready.value || tx?.manual || tx?.state === "active" || tx?.state === "unknown" || q.console?.id !== result.console_id ||
    (!loadingNext && result.id !== q.execution?.id) || result.status !== "succeeded" || result.audit_status !== "recorded" ||
    result.result_ids.length !== 1 || result.result_ids[0] !== rows.id || result.object_plan ||
    rows.offset || rows.browse?.supported || rows.cursor_source || q.browseObject || q.gridView || q.pinnedSource ||
    q.pinnedResults.length || q.resultPane !== "results" || q.cachedResult || q.resultLoadError ||
    q.edit.busy || q.edit.metadata || q.edit.refreshRequired || editDirty(q.edit) || q.exportBusy || q.exportJobs.length
  )
    return;
  return rows.columns;
}
interface ParkedGrid {
  request: string;
  columns: GoRows["columns"];
  execution?: string;
}
const parkedGrid = computed<ParkedGrid | undefined>((previous) => {
  const request = props.query.pending;
  if (!request) {
    // A 202 can precede the final event and its shared rows read. Keep only
    // the original empty shell, never a different request or a legacy event.
    const execution = props.query.execution;
    const run = visibleSnapshot.value;
    if (
      !previous || !execution || !run || previous.request !== run.key || run.executionId !== execution.id ||
      execution.request_id !== previous.request || execution.console_id !== props.query.console?.id ||
      (previous.execution && previous.execution !== execution.id) || execution.id === props.query.resultExecution?.id ||
      execution.confirmation || execution.review || execution.object_plan || execution.audit_status === "failed" ||
      !reusableColumns(true)
    )
      return undefined;
    const reading = execution.status === "succeeded" && execution.audit_status === "recorded" &&
      execution.result_ids.length === 1 && props.query.loadingRows;
    if (!reading && execution.status !== "queued" && execution.status !== "running") return undefined;
    return previous.execution ? previous : { ...previous, execution: execution.id };
  }
  if (
    request.submissionUnknown || request.refresh || request.planNumber || request.exportFormat ||
    request.editPlanId || request.transaction || request.confirmWarnings || request.submitReview ||
    request.queryPage || request.browse || request.objectPlanId || request.resync ||
    visibleSnapshot.value?.key !== request.id || visibleSnapshot.value.status !== "queued"
  )
    return undefined;
  const columns = reusableColumns();
  return columns ? { request: request.id, columns } : undefined;
});
watch([resultView, parkedGrid], ([view], [previous, parked]) => {
  if (view === previous) return;
  if (
    !parked || queryRecords.value[0]?.key !== parked.request ||
    (parked.execution && parked.execution !== props.query.execution?.id) ||
    !sameResultColumns(parked.columns, reusableColumns())
  )
    panelKey.value++;
  gridUsed.value = false;
});
const hideObjectOutput = computed(() => !props.resultsOnly && !props.dataOnly && !!props.querySource?.bound &&
  !!(props.query.pending ? props.query.pending.objectPlanId : props.query.execution?.object_plan));
const history = computed(() => props.query.sqlHistory || []);
const splitArea = useTemplateRef<HTMLElement>("splitArea");
const { height: splitHeight } = useElementSize(splitArea);
const queryToolbar = useTemplateRef<HTMLElement>("queryToolbar");
const { height: toolbarHeight } = useElementSize(queryToolbar, { width: 0, height: 0 }, { box: "border-box" });
const editorId = useId();
const savedEditorPreference = useLocalStorage("jumpserver-client:chen-v1-editor-ratio", 58, { writeDefaults: false });
const editorPreference = ref(Number.isFinite(savedEditorPreference.value) ? savedEditorPreference.value : 58);
// V5.1.1's upper-pane ratio includes the SQL toolbar above the editor.
const availableHeight = computed(() => Math.max(0, splitHeight.value + toolbarHeight.value - 1));
const minEditorPercent = computed(() =>
  availableHeight.value ? Math.min(50, Math.max(15, ((160 + toolbarHeight.value) * 100) / availableHeight.value)) : 15
);
const maxEditorPercent = computed(
  () => 100 - (availableHeight.value ? Math.min(50, Math.max(15, 16000 / availableHeight.value)) : 15)
);
const editorPercent = computed({
  get: () => Math.min(maxEditorPercent.value, Math.max(minEditorPercent.value, editorPreference.value)),
  set: (value: number) => {
    editorPreference.value = value;
    savedEditorPreference.value = value;
  }
});
const editorResize = usePaneResize({
  axis: "y",
  value: editorPercent,
  min: minEditorPercent,
  max: maxEditorPercent,
  defaultValue: 58,
  step: 2,
  pixelsPerUnit: () => availableHeight.value / 100,
  enabled: () => props.visible && props.query.kind !== "console"
});
const canExplain = computed(() =>
  [
    "mysql",
    "mariadb",
    "postgresql",
    "clickhouse",
    "oceanbase-mysql",
    "sqlserver",
    "oracle",
    "dameng",
    "oceanbase-oracle",
    "db2"
  ].includes(props.session.dialect)
);
const currentExecution = computed(() => props.query.pending?.accepted ?? props.query.execution);
const active = computed(() => executionActive(currentExecution.value));
const planTabId = useId();
const selectedPlan = computed(() => props.query.planRuns.find((run) => run.number === props.query.resultPane));
const planLoading = (run: QueryPlanRun) => run.state === "pending" || run.state === "loading";
const shownPlan = computed(() => selectedPlan.value?.plan ?? null);
const canSubmit = computed(
  () => ready.value && !active.value && !props.query.busy && !props.query.pending && !props.query.edit.busy
);
const canPolicySubmit = computed(
  () =>
    ready.value &&
    !props.query.busy &&
    !props.query.pending &&
    !props.query.edit.busy &&
    (!active.value || !!props.query.execution?.confirmation) &&
    (!props.query.executionEditPlan || props.query.edit.plan?.plan_id === props.query.executionEditPlan)
);
const writeConfirmation = ref<{ sql: string; version: number; consoleId: string } | null>(null);
const canRun = computed(() => !props.resultsOnly && canSubmit.value && !editDirty(props.query.edit));
const runDisabled = computed(() => !canRun.value || !props.query.sql.trim());
// Spec §3: Run keeps an adjacent menu for "Run all", which otherwise exists only as a hidden shortcut.
const runAllAvailable = computed(
  () => !active.value && !props.query.browseObject && !["console", "preview"].includes(props.query.kind)
);
const runItems = computed(() => [
  { label: runLabel.value, icon: "i-lucide-play", kbds: ["meta", "enter"], onSelect: () => editor.value?.run() },
  {
    label: t("Chen.GoV1RunAll"),
    icon: "i-lucide-list-video",
    kbds: ["meta", "shift", "enter"],
    onSelect: () => editor.value?.runAll()
  }
]);
const completedWithoutRows = computed(
  () =>
    !props.dataOnly &&
    !!props.query.rows &&
    props.query.execution?.status === "succeeded" &&
    !props.query.execution.result_ids.length &&
    !props.query.executionPlanNumber &&
    !props.query.execution.export_id
);
const showExecutionStatus = computed(
  () =>
    active.value ||
    completedWithoutRows.value ||
    props.query.busy ||
    (props.query.execution && props.query.execution.status !== "succeeded") ||
    props.query.execution?.audit_status === "failed" ||
    (props.query.execution?.audit_status === "pending" && !active.value)
);
const waitingReview = computed(() => props.query.execution?.status === "waiting_review");
const reviewRequired = computed(
  () =>
    !hideObjectOutput.value && (props.query.execution?.confirmation?.kind === "review" ||
    (props.query.execution?.status === "failed" && props.query.execution.error?.code === "command_review_required"))
);
const warningRequired = computed(
  () =>
    !hideObjectOutput.value && ((props.query.execution?.status === "waiting_review" && props.query.execution.confirmation?.kind === "warning") ||
    (props.query.execution?.status === "failed" &&
      props.query.execution.error?.code === "command_warning_confirmation_required"))
);
const implicitDialog = ref<{ id: string; sql: string; revision: number } | null>(null);
const implicitRequired = computed(() => !hideObjectOutput.value && props.query.execution?.error?.code === "implicit_commit_confirmation_required");
watch(
  () => [props.query.execution?.id, props.query.execution?.error?.code],
  () => {
    const execution = props.query.execution;
    implicitDialog.value =
      !hideObjectOutput.value && execution?.error?.code === "implicit_commit_confirmation_required" && execution.transaction
        ? { id: execution.id, sql: props.query.executionSql, revision: execution.transaction.revision }
        : null;
  }
);
const canConfirmImplicit = computed(
  () =>
    canPolicySubmit.value &&
    !editDirty(props.query.edit) &&
    implicitDialog.value?.revision === props.query.console?.transaction?.revision &&
    implicitDialog.value?.id === props.query.execution?.id
);
function confirmImplicit() {
  if (!implicitDialog.value || !canConfirmImplicit.value) return;
  const id = implicitDialog.value.id;
  implicitDialog.value = null;
  emit("confirmImplicit", id);
}
const dismissedIdleNotice = ref("");
const idleNotice = computed(() => {
  const notice = props.query.console?.transaction?.notice;
  const started = props.query.execution?.started_at;
  if (notice && started && Date.parse(started) > Date.parse(notice.at)) return null;
  return notice?.reason === "idle_timeout" && notice.id !== dismissedIdleNotice.value ? notice : null;
});
function idleDuration(seconds: number) {
  return seconds % 60 === 0
    ? t("Chen.Transaction.IdleMinutes", { count: seconds / 60 })
    : t("Chen.Transaction.IdleSeconds", { count: seconds });
}
const programEffectsMessage = computed(() => programSideEffectsMessage(props.query.execution, props.session.dialect));
const transactionNotice = computed(() => {
  if (hideObjectOutput.value) return "";
  const key = transactionNoticeKey(props.query.execution);
  return key ? t(key) : "";
});
const warningDialog = ref<{ id: string; sql: string; confirmationId?: string } | null>(null);
function openWarning() {
  if (!canPolicySubmit.value || !warningRequired.value || !props.query.execution) return;
  warningDialog.value = {
    id: props.query.execution.id,
    sql: props.query.execution.confirmation?.sql || props.query.executionSql,
    confirmationId: props.query.execution.confirmation?.id
  };
}
function confirmWarning() {
  const pending = warningDialog.value;
  warningDialog.value = null;
  if (
    pending &&
    canPolicySubmit.value &&
    warningRequired.value &&
    props.query.execution?.id === pending.id &&
    props.query.execution?.confirmation?.id === pending.confirmationId
  )
    emit("confirmWarning", pending.id, pending.confirmationId);
}
function cancelWarning() {
  const pending = warningDialog.value;
  warningDialog.value = null;
  if (pending?.confirmationId) emit("policyCancel", pending.id, pending.confirmationId);
}
let shownWarningId: string | undefined;
watch(
  [() => props.query.execution, () => props.visible, canPolicySubmit, ready],
  ([execution, visible, canRespond, connected]) => {
    const confirmation = execution?.confirmation;
    if (
      !visible ||
      !connected ||
      !warningRequired.value ||
      warningDialog.value?.id !== execution?.id ||
      warningDialog.value?.confirmationId !== confirmation?.id
    )
      warningDialog.value = null;
    if (
      visible &&
      canRespond &&
      warningRequired.value &&
      confirmation?.kind === "warning" &&
      confirmation.id !== shownWarningId
    ) {
      shownWarningId = confirmation.id;
      openWarning();
    }
  },
  { immediate: true }
);
const cancellationUnsupported = computed(() => props.session.can_cancel === false && !waitingReview.value);
const refreshOutcomeLabel = computed(() => {
  switch (props.query.edit.status) {
    case "committed":
      return t("Chen.GoSavedRefreshFailed");
    case "staged":
      return t("Chen.GoStagedRefreshFailed");
    case "rolled_back":
      return t("Chen.Transaction.RolledBack");
    default:
      return t("Chen.Transaction.OutcomeUnknown");
  }
});
const ticketUrl = computed(() => reviewTicketUrl(props.query.execution?.review?.ticket_url, props.reviewCoreSite));
const now = ref(Date.now());
const clock = useIntervalFn(
  () => {
    now.value = Date.now();
  },
  250,
  { immediate: false }
);
watch(
  () => active.value && props.visible,
  (running) => {
    now.value = Date.now();
    if (running) clock.resume();
    else clock.pause();
  },
  { immediate: true }
);
function duration(execution: GoExecution | null) {
  if (!execution?.started_at) return "";
  const elapsed = Math.max(
    0,
    (execution.finished_at ? Date.parse(execution.finished_at) : now.value) - Date.parse(execution.started_at)
  );
  if (!Number.isFinite(elapsed)) return "";
  return elapsed < 1000 ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(2)} s`;
}
const liveResults = computed(() =>
  props.query.resultTabs
    .filter((result) => !props.querySource?.bound || props.resultsOnly || !result.execution.object_plan)
    .map((result) => result.id)
    .filter((id) => !pinned.value.some((item) => item.resultId === id))
);
function resultSql(id: string) {
  return (
    props.query.resultTabs.find((result) => result.id === id)?.sql ||
    (id === props.query.resultId ? props.query.rows?.source_sql || props.query.resultSql : "") ||
    ""
  );
}
const scalarHeading = computed(() =>
  isMySQLFunctionReturn(props.mysqlFunctionRef, props.query.resultExecution, props.query.rows)
    ? t("Chen.ProgramResult.function_return")
    : undefined
);
const resultNames = computed(() => {
  const names = props.query.resultTabs.map((result) =>
    programResultTitle(result.execution, result.id, result.sql, t, props.mysqlProcedureEditor)
  );
  // Two statements on the same table both read "users"; number repeats so the tabs stay distinguishable.
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(
    props.query.resultTabs.map((result, index) => {
      const name = names[index]!;
      if (counts.get(name) === 1) return [result.id, name];
      const repeat = (seen.get(name) ?? 0) + 1;
      seen.set(name, repeat);
      return [result.id, `${name} ${repeat}`];
    })
  );
});
function scrollResultTabs(event: WheelEvent) {
  const strip = event.currentTarget as HTMLElement;
  if (event.deltaX || strip.scrollWidth <= strip.clientWidth) return;
  strip.scrollLeft += event.deltaY;
  event.preventDefault();
}
function selectResult(id: string) {
  if (editDirty(props.query.edit) || props.query.edit.busy) return;
  selectedResultId.value = id;
  pinnedId.value = null;
  emit("pane", "results");
  if (id === props.query.resultId && props.query.rows?.id === id && !props.query.loadingRows) return;
  emit("rows", id);
}
function selectPin(id: string) {
  if (editDirty(props.query.edit) || props.query.edit.busy) return;
  selectedResultId.value = "";
  pinnedId.value = id;
  emit("pane", "results");
}
const hasOutput = computed(() => {
  if (visibleSnapshot.value || selectedPlan.value || showingPin.value) return true;
  if (selectedResultId.value && liveResults.value.includes(selectedResultId.value)) return true;
  if (hideObjectOutput.value) return false;
  return !!(props.dataOnly || props.resultsOnly || props.query.execution || props.query.pending ||
    props.query.rows || props.query.resultLoadError || props.query.planRuns.length || pinned.value.length);
});
const showResults = computed(() => hasOutput.value && (props.dataOnly || props.resultsOnly || !resultsCollapsed.value));
watch(
  () => props.query.pending?.id,
  (id) => {
    if (!id) return;
    resultsCollapsed.value = false;
    const pending = props.query.pending;
    if (pending && !keepResultSelection(pending)) pinnedId.value = null;
  }
);
const [DefineExportAction, ExportAction] = createReusableTemplate();
const showExportJobStatus = computed(
  () =>
    !props.dataOnly &&
    !pinnedResult.value &&
    props.query.exportJobs.length > 0 &&
    (props.query.resultPane !== "results" || !props.query.rows)
);
const resultTabList = useTemplateRef<HTMLElement>("resultTabList");
watch(
  () => [props.query.resultId, pinnedId.value, props.query.resultPane],
  () =>
    nextTick(() => {
      const strip = resultTabList.value;
      const tab = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!strip || !tab) return;
      // Reveal only horizontally; scrollIntoView can move the surrounding result pane.
      const viewport = strip.getBoundingClientRect();
      const bounds = tab.getBoundingClientRect();
      if (bounds.left < viewport.left) strip.scrollLeft -= viewport.left - bounds.left;
      else if (bounds.right > viewport.right) strip.scrollLeft += bounds.right - viewport.right;
    }),
  { flush: "post" }
);
function run(sql: string, version: number) {
  if (!canRun.value || !props.query.console) return;
  if (props.query.browseObject) {
    emit("refreshData");
    return;
  }
  editorError.value = "";
  if (props.query.kind !== "console" && chenUnrestrictedMutations(sql).length)
    writeConfirmation.value = { sql, version, consoleId: props.query.console.id };
  else emit("run", sql, version);
}
function confirmSql() {
  const snapshot = writeConfirmation.value;
  if (!snapshot || !canRun.value || props.query.console?.id !== snapshot.consoleId) return;
  writeConfirmation.value = null;
  emit("run", snapshot.sql, snapshot.version);
}
function explain(sql: string, version: number) {
  if (canRun.value && canExplain.value) emit("explain", sql, version);
}
function restore(sql: string) {
  historyOpen.value = false;
  emit("restore", sql);
}
const gridRows = computed(() =>
  props.dataOnly || props.resultsOnly || !showResults.value
    ? "minmax(0, 1fr)"
    : `minmax(0, ${Math.max(0, (availableHeight.value * editorPercent.value) / 100 - toolbarHeight.value)}px) 1px minmax(0, 1fr)`
);
// File opening populates an editor model; this limit is independent of execution chunk transport.
const SQL_FILE_MAX_BYTES = 1024 * 1024;
const SQL_FILE_MAX_CODE_UNITS = 1024 * 1024;
const sqlFile = ref<HTMLInputElement>();
let fileGeneration = 0;
onBeforeUnmount(() => fileGeneration++);
const sqlItems = computed(() => [
  {
    label: t("Chen.SqlFavorites"),
    icon: "i-lucide-book-open",
    disabled: !snippetsAvailable.value,
    onSelect: openSnippets
  },
  {
    label: t("Chen.SaveSql"),
    icon: "i-lucide-bookmark-plus",
    disabled: !canSaveSnippet.value || sqlSnippets.saving.value,
    onSelect: openSaveSnippet
  },
  ...(props.session.permissions.can_upload
    ? [
        {
          label: t("Chen.GoWriteOpenSql"),
          icon: "i-lucide-file-up",
          disabled: !ready.value,
          onSelect: () => sqlFile.value?.click()
        }
      ]
    : [])
]);
async function loadSqlFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !props.session.permissions.can_upload || !ready.value) return;
  if (!file.name.toLowerCase().endsWith(".sql")) {
    editorError.value = t("Chen.ChooseSqlFile");
    return;
  }
  const generation = ++fileGeneration;
  const sourceSession = props.session.id;
  const sourceQuery = props.query.id;
  editorError.value = "";
  if (file.size > SQL_FILE_MAX_BYTES) {
    editorError.value = t("Chen.GoWriteSqlFileLimit");
    return;
  }
  try {
    if (!file.size) throw new Error(t("Chen.SqlFileEmpty"));
    const sql = await file.text();
    if (sql.length > SQL_FILE_MAX_CODE_UNITS) throw new Error(t("Chen.GoWriteSqlFileLimit"));
    if (
      generation === fileGeneration &&
      props.session.id === sourceSession &&
      props.query.id === sourceQuery &&
      props.session.permissions.can_upload &&
      ready.value
    )
      emit("uploadSql", sql);
  } catch (cause) {
    if (generation === fileGeneration && props.session.id === sourceSession && props.query.id === sourceQuery)
      editorError.value = chenErrorText(cause, t);
  }
}
function preventCopy(event: ClipboardEvent) {
  if (!props.session.permissions.can_copy) event.preventDefault();
}
defineExpose({
  snapshot: () => editor.value?.snapshot(),
  replaceDocument: (sql: string) => editor.value?.replaceDocument(sql) ?? false,
  focus: () => {
    if (props.visible && !props.dataOnly && !props.resultsOnly) editor.value?.focus();
  },
  run: () => {
    if (!props.resultsOnly) return editor.value?.run();
  },
  insertText: (text: string) => {
    if (!props.session.permissions.can_paste || props.query.kind === "preview") return;
    editor.value?.insertText(text);
  }
});
</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    data-chen-query
    :data-chen-execution-state="query.execution?.status || 'idle'"
  >
    <div
      v-if="
        (dataOnly || resultsOnly) &&
        ((!ready && !query.busy) || (query.pending && !query.busy) || (!query.rows && !!query.error))
      "
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default px-3 py-2"
    >
      <UButton
        v-if="dataOnly && !query.rows && !active && !query.busy"
        :label="t('Chen.GoV1Refresh')"
        icon="i-lucide-refresh-cw"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="!canRun"
        @click="emit('refreshData')"
      />
      <UButton
        v-if="session.state === 'ready' && !connected"
        :label="t('Chen.GoV1NewConnection')"
        size="xs"
        color="warning"
        variant="soft"
        :disabled="query.busy"
        @click="emit('reconnect')"
      />
      <UButton
        v-if="query.pending && !query.busy"
        :label="t('Chen.GoV1RecoverSubmission')"
        size="xs"
        color="warning"
        variant="soft"
        :disabled="!ready"
        @click="emit('recover')"
      />
    </div>
    <div
      v-if="!dataOnly && !resultsOnly && query.kind !== 'console'"
      ref="queryToolbar"
      data-chen-query-toolbar
      class="flex h-[var(--workspace-action-bar-height)] shrink-0 items-center overflow-x-auto whitespace-nowrap border-b border-default px-3 [&>*]:shrink-0"
    >
      <UTooltip
        v-if="querySource?.bound"
        :text="[querySource.target, query.console?.id].filter(Boolean).join(' · ')"
        :content="{ align: 'start' }"
        :ui="{ content: 'h-auto max-w-[min(28rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
      >
        <span
          tabindex="0"
          class="me-2 inline-flex max-w-80 cursor-help items-center gap-1.5 border-e border-default pe-2 text-xs focus-visible:outline-primary"
        >
          <span class="shrink-0 font-medium">{{ querySource.label }}</span>
          <span class="truncate text-muted">{{ querySource.target }}</span>
        </span>
      </UTooltip>
      <UButton
        v-if="querySource?.bound"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-arrow-left"
        :label="t('Chen.BoundQueryReturn')"
        @click="emit('returnToOwner')"
      />
      <UButton
        v-if="session.state === 'ready' && !connected"
        :label="t('Chen.GoV1NewConnection')"
        size="sm"
        color="warning"
        variant="soft"
        :disabled="session.state !== 'ready' || query.busy"
        @click="emit('reconnect')"
      />
      <span class="inline-flex shrink-0 items-center gap-px" :class="{ 'mr-1': query.console?.transaction?.supported }">
      <UTooltip
        :text="
          active
            ? t(
                cancellationUnsupported
                  ? 'Chen.GoV1CancelUnsupported'
                  : session.cancellation_mode === 'connection'
                    ? 'Chen.GoV1InterruptConnectionHint'
                    : session.cancellation_mode === 'statement_reconnect'
                      ? 'Chen.GoV1CancelReconnectHint'
                      : 'Chen.GoV1CancelHint'
              )
            : `${runLabel} (Ctrl/⌘ + Enter)`
        "
      >
        <UButton
          :icon="active ? 'i-lucide-square' : 'i-lucide-play'"
          :aria-label="
            active
              ? t(
                  waitingReview
                    ? 'Chen.GoV1CancelReview'
                    : session.cancellation_mode === 'connection'
                      ? 'Chen.GoV1InterruptConnection'
                      : 'Chen.GoV1Cancel'
                )
              : runLabel
          "
          size="sm"
          :color="active ? 'warning' : runDisabled ? 'neutral' : 'primary'"
          variant="soft"
          :disabled="active ? !executionCanCancel(currentExecution, session.can_cancel) : runDisabled"
          @click="active ? emit('cancel') : editor?.run()"
        />
      </UTooltip>
      <UDropdownMenu v-if="runAllAvailable" :items="runItems" :content="{ align: 'start' }">
        <UButton
          icon="i-lucide-chevron-down"
          size="sm"
          :color="runDisabled ? 'neutral' : 'primary'"
          variant="soft"
          class="px-1"
          :aria-label="t('Chen.GoV1RunAll')"
          :disabled="runDisabled"
        />
      </UDropdownMenu>
      </span>
      <GoTransactionControls
        :transaction="query.console?.transaction"
        :disabled="!canRun"
        @action="emit('transaction', $event)"
      />
      <span v-if="query.console?.transaction?.supported" class="shrink-0 px-0.5" aria-hidden="true">
        <span class="block h-5 w-px bg-[var(--app-border)]" />
      </span>
      <UTooltip :text="t(canExplain ? 'Chen.GoV1EstimatedPlanHint' : 'Chen.GoPlanUnsupported')">
        <span class="inline-flex" :tabindex="canExplain ? undefined : 0">
          <UButton
            icon="i-lucide-workflow"
            :label="t('ExecutionPlan.explain')"
            size="sm"
            color="neutral"
            variant="soft"
            :ui="{ label: 'text-dimmed' }"
            :disabled="!canRun || !canExplain || !query.sql.trim()"
            @click="editor?.explain()"
          />
        </span>
      </UTooltip>
      <UButton
        v-if="query.pending && !query.busy"
        :label="t('Chen.GoV1RecoverSubmission')"
        size="sm"
        color="warning"
        variant="soft"
        :disabled="!ready"
        @click="emit('recover')"
      />
      <UButton
        icon="i-lucide-align-left"
        :label="t('Chen.Format')"
        size="sm"
        color="neutral"
        variant="soft"
        :ui="{ label: 'text-dimmed' }"
        :disabled="query.kind === 'preview' || !query.sql.trim()"
        title="Alt Shift F"
        @click="editor?.format()"
      />
      <UDropdownMenu :items="sqlItems">
        <UButton
          label="SQL"
          icon="i-lucide-file-text"
          trailing-icon="i-lucide-chevron-down"
          size="sm"
          color="neutral"
          variant="soft"
          :ui="{ label: 'text-dimmed' }"
          :title="snippetUnavailable || t('Chen.GoWriteSqlFileLimit')"
        />
      </UDropdownMenu>
      <input ref="sqlFile" type="file" accept=".sql,text/plain,application/sql" class="hidden" @change="loadSqlFile" />
      <UDropdownMenu
        v-if="query.kind === 'query'"
        :items="[
          { label: t('RightPanel.SQLAIGenerate'), icon: 'i-lucide-sparkles', onSelect: () => emit('ai', 'generate') },
          {
            label: t('RightPanel.SQLAIExplain'),
            icon: 'i-lucide-message-square-text',
            onSelect: () => emit('ai', 'explain')
          },
          { label: t('RightPanel.SQLAIRepair'), icon: 'i-lucide-wrench', onSelect: () => emit('ai', 'repair') }
        ]"
      >
        <UButton
          label="AI"
          trailing-icon="i-lucide-chevron-down"
          icon="i-lucide-sparkles"
          size="sm"
          color="neutral"
          variant="soft"
          :ui="{ label: 'text-dimmed' }"
          :disabled="!ready || !aiAvailable"
          :title="aiAvailable ? undefined : t('RightPanel.SQLAIUnavailableDescription')"
        />
      </UDropdownMenu>
      <GoQueryContextMenu
        v-if="query.console"
        :key="query.console.id"
        :api="api"
        :console="query.console"
        :dialect="session.dialect"
        :disabled="!visible || !canRun || query.kind !== 'query' || !!querySource?.bound || !!query.console.transaction?.manual"
        @select="emit('run', $event, editor?.snapshot().revision ?? 0)"
      />
      <UPopover v-model:open="historyOpen">
        <UButton
          :class="{ 'ml-auto': !query.console }"
          icon="i-lucide-history"
          :aria-label="t('Chen.GoV1QueryHistory')"
          :title="t('Chen.GoV1QueryHistory')"
          size="sm"
          color="neutral"
          variant="soft"
        />
        <template #content>
          <div
            class="max-h-[80vh] w-96 max-w-[90vw] overflow-y-auto p-3"
            :class="{ 'select-none': !session.permissions.can_copy }"
            @copy.capture="preventCopy"
          >
            <h3 class="mb-2 text-xs font-medium">{{ t("Chen.RunRecords") }}</h3>
            <GoRunHistory :records="queryRecords" :can-copy="session.permissions.can_copy" @select="openQuerySnapshot">
              <template #actions="{ record }">
                <UButton size="xs" variant="ghost" :label="t('Chen.GoV1RestoreQuery')" :disabled="!session.permissions.can_paste || session.state !== 'ready'" @click="restore(record.sql)" />
              </template>
            </GoRunHistory>
            <div class="space-y-2">
              <div v-for="item in history" :key="item.execution.id" class="rounded border border-default p-2">
                <span v-if="item.execution.plan" class="text-xs text-muted">
                  {{ t("ExecutionPlan.modeEstimated") }}
                </span>
                <div class="flex items-center gap-2 text-xs text-muted">
                  <span>
                    {{
                      t(
                        item.execution.error?.code === "implicit_commit_confirmation_required"
                          ? "Chen.Transaction.NotExecuted"
                          : `Chen.GoV1Status_${item.execution.status}`
                      )
                    }}
                  </span>
                  <span>{{ duration(item.execution) }}</span>
                  <time v-if="item.execution.started_at" class="ml-auto">
                    {{ runTime(item.execution.started_at) }}
                  </time>
                </div>
                <pre class="my-2 max-h-24 overflow-auto whitespace-pre-wrap text-xs">{{ item.sql }}</pre>
                <UButton
                  :label="t('Chen.GoV1RestoreQuery')"
                  icon="i-lucide-file-plus"
                  size="sm"
                  color="neutral"
                  variant="soft"
                  :disabled="!session.permissions.can_paste || session.state !== 'ready'"
                  @click="restore(item.sql)"
                />
              </div>
            </div>
          </div>
        </template>
      </UPopover>
    </div>
    <UModal
      :open="!!implicitDialog && visible"
      :title="t('Chen.Transaction.ImplicitTitle')"
      :description="t('Chen.Transaction.ImplicitDescription')"
      :ui="{ content: 'sm:max-w-lg' }"
      @update:open="
        (value) => {
          if (!value) implicitDialog = null;
        }
      "
    >
      <template #body>
        <pre
          class="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-default bg-muted p-3 text-xs"
          :class="{ 'select-none': !session.permissions.can_copy }"
          @copy="preventCopy"
          >{{ implicitDialog?.sql }}</pre>
        <p class="mt-3 flex gap-2 text-sm text-default">
          <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
          {{ t("Chen.Transaction.ImplicitWarning") }}
        </p>
        <p class="mt-2 text-sm text-muted">{{ t("Chen.Transaction.KeepManual") }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            class="mr-auto"
            :label="t('Common.Cancel')"
            color="neutral"
            variant="ghost"
            autofocus
            @click="implicitDialog = null"
          />
          <UButton
            :label="t('Chen.Transaction.ConfirmExecute')"
            color="neutral"
            variant="solid"
            :disabled="!canConfirmImplicit"
            @click="confirmImplicit"
          />
        </div>
      </template>
    </UModal>
    <div
      v-if="idleNotice"
      data-transaction-idle-notice
      role="status"
      class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-1 text-xs"
      :class="idleNotice.outcome === 'unknown' ? 'bg-error/5 text-error' : 'bg-warning/5'"
    >
      <UIcon name="i-lucide-timer-reset" class="size-4 shrink-0 text-warning" />
      <span class="min-w-0">
        {{
          idleNotice.outcome === "unknown"
            ? t("Chen.Transaction.OutcomeUnknown")
            : t("Chen.Transaction.IdleRolledBack", { duration: idleDuration(idleNotice.timeout_seconds) })
        }}
        <span v-if="idleNotice.audit_status === 'failed'">· {{ t("Chen.GoV1Audit_failed") }}</span>
      </span>
      <UButton
        icon="i-lucide-x"
        size="xs"
        color="neutral"
        variant="ghost"
        class="ml-auto shrink-0"
        :aria-label="t('Common.Close')"
        @click="dismissedIdleNotice = idleNotice.id"
      />
    </div>
    <div
      v-else-if="transactionNotice"
      role="status"
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default px-3 py-1.5 text-xs"
      :class="
        query.execution?.transaction?.outcome === 'unknown' ? 'bg-error/5 text-default' : 'bg-warning/5 text-default'
      "
    >
      <UIcon
        :name="query.execution?.transaction?.outcome === 'committed' ? 'i-lucide-check' : 'i-lucide-info'"
        class="size-3.5 shrink-0"
      />
      <span>{{ transactionNotice }}</span>
      <span v-if="query.execution?.transaction?.prior_committed">{{ t("Chen.Transaction.PriorCommitted") }}</span>
    </div>
    <div v-if="query.execution?.object_plan && !hideObjectOutput" role="status" class="shrink-0 border-b border-default px-3 py-2 text-xs">
      <strong>{{ query.execution.object_plan.ref.name }}</strong>
      <template v-if="!resultsOnly || extraObjectOutcome">
        · {{ t(`Chen.ProgramOutcome.${query.execution.object_plan.outcome}`) }}
      </template>
      <ol class="mt-1 list-decimal pl-4">
        <li v-for="(step, index) in query.execution.object_plan.steps" :key="index">
          {{
            step.result_role
              ? t(`Chen.ProgramResult.${step.result_role}`)
              : t(`Chen.ProgramAction.${query.execution.object_plan.action}`)
          }}
          · {{ t(`Chen.ProgramStep.${step.status}`) }}
          <span
            v-if="
              query.objectDraft?.planId === query.execution.object_plan.plan_id &&
              query.objectDraft.stepCommands?.[index]
            "
          >
            · {{ query.objectDraft.stepCommands[index] }}
          </span>
          <span v-if="step.durability">
            ·
            {{
              t(step.durability === "pending" ? "Chen.ProgramOutcome.staged" : `Chen.ProgramOutcome.${step.durability}`)
            }}
          </span>
        </li>
      </ol>
      <p v-if="programEffectsMessage" class="text-warning">
        {{ t(programEffectsMessage) }}
      </p>
      <span v-if="query.execution.object_plan.results_truncated">{{ t("Chen.ProgramTruncated") }}</span>
    </div>
    <UButton
      v-if="!hideObjectOutput && recoverableObjectDraft(query)"
      class="self-start"
      variant="ghost"
      size="xs"
      :label="t(canLocateDefinition ? 'Chen.ProgramLocateDraft' : 'Chen.ProgramRestore')"
      @click="emit('restoreProgram')"
    />
    <div v-if="!hideObjectOutput && showObjectGrid && cursorOptions.length" class="flex shrink-0 items-center gap-2 px-3 py-1">
      <USelect v-model="cursorKey" :items="cursorOptions" :aria-label="t('Chen.ProgramCursorCell')" size="xs" />
      <UButton size="xs" variant="soft" :label="t('Chen.ProgramAction.fetchCursor')" @click="fetchCursor" />
    </div>
    <SqlSnippetSaveDialog
      v-if="saveSnippetOpen"
      v-model:open="saveSnippetOpen"
      :saving="sqlSnippets.saving.value"
      :error="snippetError"
      :conflict="snippetConflict"
      @confirm="saveSnippet"
    />
    <SqlSnippetSelectDialog
      v-if="selectSnippetOpen"
      v-model:open="selectSnippetOpen"
      :snippets="sqlSnippets.snippets.value"
      :loading="sqlSnippets.loading.value"
      :deleting-id="sqlSnippets.deletingId.value"
      :page="sqlSnippets.page.value"
      :page-size="sqlSnippets.pageSize"
      :total="sqlSnippets.total.value"
      :insert-disabled="!canInsertSnippet"
      :insert-hint="!canInsertSnippet ? t('Chen.GoSnippetPasteDenied') : ''"
      :error="snippetError"
      @insert="insertSnippet"
      @delete="deleteSnippet"
      @page-change="loadSnippetPage"
    />
    <div
      v-if="editorError"
      role="alert"
      class="max-h-32 shrink-0 overflow-auto whitespace-pre-wrap break-words border-b border-default px-3 py-2 text-xs text-warning"
    >
      {{ editorError }}
    </div>
    <div
      v-if="query.edit.refreshError"
      role="alert"
      class="flex max-h-32 shrink-0 items-start gap-2 overflow-auto border-b border-default px-3 py-2 text-xs"
    >
      <div class="min-w-0 flex-1">
        <p class="text-warning">{{ refreshOutcomeLabel }}</p>
        <details class="mt-1 text-muted">
          <summary class="cursor-pointer">{{ t("Chen.Errors.original_detail") }}</summary>
          <p class="mt-1 whitespace-pre-wrap break-words">{{ query.edit.refreshError }}</p>
        </details>
      </div>
      <UButton
        :label="t('Chen.GoV1Refresh')"
        icon="i-lucide-refresh-cw"
        size="xs"
        color="neutral"
        variant="soft"
        :disabled="!ready || query.busy || query.loadingRows || active"
        @click="emit('refreshData')"
      />
    </div>
    <div
      v-if="query.error && query.error !== query.edit.refreshError && (!hideObjectOutput || !ready)"
      role="alert"
      class="max-h-32 shrink-0 overflow-auto whitespace-pre-wrap break-words border-b border-default px-3 py-2 text-xs text-error"
    >
      {{ query.error }}
    </div>
    <div
      v-if="!connected && session.state !== 'locked'"
      role="status"
      class="shrink-0 border-b border-default px-3 py-1.5 text-xs text-warning"
    >
      {{
        t(
          session.state === "closed"
            ? "Chen.GoV1SessionClosedDraft"
            : query.busy
              ? "Chen.GoV1Connecting"
              : "Chen.GoV1OfflineEditing"
        )
      }}
    </div>
    <div
      v-if="warningRequired"
      role="status"
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default bg-warning/5 px-3 py-2 text-xs"
    >
      <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-warning" />
      <span>{{ t("Chen.GoV1WarningRequired") }}</span>
      <UButton
        :label="t('Chen.GoV1WarningReview')"
        icon="i-lucide-shield-alert"
        size="xs"
        color="warning"
        variant="soft"
        :disabled="!canPolicySubmit"
        @click="openWarning"
      />
    </div>
    <UModal
      :open="!!warningDialog"
      :title="t('Chen.GoV1WarningReview')"
      :description="t(query.executionEditPlan ? 'Chen.GoEditWarningDescription' : 'Chen.GoV1WarningDescription')"
      @update:open="
        (value) => {
          if (!value) cancelWarning();
        }
      "
    >
      <template #body>
        <pre
          class="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs font-mono"
          :class="{ 'select-none': !session.permissions.can_copy }"
          @copy="preventCopy"
          >{{ warningDialog?.sql }}</pre>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="t('Common.Cancel')" color="neutral" variant="soft" @click="cancelWarning" />
          <UButton
            :label="t('Chen.GoV1WarningConfirm')"
            color="warning"
            :disabled="!canPolicySubmit || !warningRequired"
            @click="confirmWarning"
          />
        </div>
      </template>
    </UModal>
    <div
      v-if="!hideObjectOutput && (reviewRequired || query.execution?.review)"
      role="status"
      class="shrink-0 space-y-2 border-b border-default bg-warning/5 px-3 py-2 text-xs"
    >
      <div class="flex flex-wrap items-center gap-2">
        <UIcon name="i-lucide-shield-question" class="size-4 shrink-0 text-warning" />
        <span>
          {{ t(reviewRequired ? "Chen.GoV1ReviewRequired" : `Chen.GoV1Review_${query.execution!.review!.state}`) }}
        </span>
        <UButton
          v-if="reviewRequired"
          :label="t('Chen.GoV1SubmitReview')"
          icon="i-lucide-send"
          size="xs"
          color="warning"
          variant="soft"
          :disabled="!canPolicySubmit"
          @click="emit('review', query.execution!.id, query.execution?.confirmation?.id)"
        />
        <UButton
          v-if="reviewRequired && query.execution?.confirmation"
          :label="t('Common.Cancel')"
          size="xs"
          color="neutral"
          variant="soft"
          :disabled="!canPolicySubmit"
          @click="emit('policyCancel', query.execution.id, query.execution.confirmation.id)"
        />
        <UButton
          v-if="ticketUrl"
          :to="ticketUrl"
          target="_blank"
          rel="noopener noreferrer"
          :label="t('Chen.GoV1ViewReview')"
          icon="i-lucide-external-link"
          size="xs"
          color="neutral"
          variant="link"
        />
      </div>
      <p v-if="reviewRequired || waitingReview" class="text-muted">{{ t("Chen.GoV1ReviewImmutable") }}</p>
      <p v-if="query.execution?.review?.reviewers?.length" class="text-muted">
        {{ t("Chen.GoV1Reviewers") }}: {{ query.execution.review.reviewers.join(", ") }}
      </p>
      <p v-if="query.execution?.review?.processor" class="text-muted">
        {{ t("Chen.GoV1ReviewProcessor") }}: {{ query.execution.review.processor }}
      </p>
      <details>
        <summary class="cursor-pointer text-muted">{{ t("Chen.GoV1ReviewSql") }}</summary>
        <pre class="mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono">{{
          query.execution?.confirmation?.sql || query.execution?.review?.sql || query.executionSql
        }}</pre>
      </details>
    </div>
    <UModal
      :open="!!writeConfirmation"
      :title="t('Chen.GoWriteSqlConfirm')"
      :ui="{ content: 'sm:max-w-4xl' }"
      @update:open="
        (value) => {
          if (!value) writeConfirmation = null;
        }
      "
    >
      <template #body>
        <div class="space-y-3" @copy.capture="preventCopy">
          <p class="text-sm">{{ t("Chen.GoWriteSqlConfirmHint") }}</p>
          <p class="text-sm text-error">{{ t("Chen.ExecuteWithoutWhereDescription") }}</p>
          <pre class="max-h-[55vh] overflow-auto rounded bg-elevated p-3 font-ui-mono text-xs">{{
            writeConfirmation?.sql
          }}</pre>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('Common.Cancel')"
            autofocus
            @click="writeConfirmation = null"
          />
          <UButton
            color="error"
            :label="t('Chen.Transaction.ConfirmExecute')"
            :disabled="!canRun"
            @click="confirmSql"
          />
        </div>
      </template>
    </UModal>
    <GoBrowsePanel
      v-if="query.browseObject && !pinnedResult"
      :query="query"
      :session="session"
      @submit="emit('browse', $event)"
    />
    <GoConsolePane
      v-if="!resultsOnly && query.kind === 'console'"
      ref="editor"
      :query="query"
      :session="session"
      :api="api"
      :disabled="!canRun"
      :visible="visible"
      :ai-available="aiAvailable"
      :can-explain="canExplain"
      @sql="emit('sql', $event)"
      @run="run"
      @explain="explain"
      @cancel="emit('cancel')"
      @ai="emit('ai', $event)"
    />
    <div v-else ref="splitArea" class="grid min-h-0 min-w-0 flex-1" :style="{ gridTemplateRows: gridRows }">
      <div
        v-if="!dataOnly && !resultsOnly"
        :id="editorId"
        class="flex min-h-0 min-w-0 flex-col overflow-hidden pr-3 pl-1.5"
      >
        <MonacoSqlEditor
          ref="editor"
          class="min-h-0 flex-1"
          :model-value="query.sql"
          :dialect="session.dialect"
          :sql-keyword-case="sqlKeywordCase"
          :console-id="query.console?.id || ''"
          :api="api"
          :can-copy="session.permissions.can_copy"
          :can-paste="session.permissions.can_paste"
          :can-cancel="executionCanCancel(currentExecution, session.can_cancel)"
          :read-only="query.kind === 'preview'"
          :online="canRun"
          :visible="visible"
          @update:model-value="emit('sql', $event)"
          @run-scope="runScope = $event"
          @run="run"
          @explain="explain"
          @editor-error="editorError = $event"
          @cancel="emit('cancel')"
          @open-snippets="openSnippets"
          @save-snippet="openSaveSnippet"
        />
      </div>
      <div
        v-if="!dataOnly && !resultsOnly && showResults"
        role="separator"
        tabindex="0"
        aria-orientation="horizontal"
        :aria-label="t('Chen.ResizeSqlEditorResults')"
        :aria-controls="editorId"
        :aria-valuenow="Math.round(editorPercent)"
        :aria-valuemin="Math.round(minEditorPercent)"
        :aria-valuemax="Math.round(maxEditorPercent)"
        :aria-valuetext="`${Math.round(editorPercent)}%`"
        :title="`${t('Chen.ResizeSqlEditorResults')} · ${t('Chen.GoV1ResizeHint')}`"
        class="group relative z-10 cursor-row-resize touch-none bg-[var(--workspace-surface-border)] outline-none hover:bg-primary/40 focus-visible:bg-primary/60"
        :class="{ 'bg-primary/20': editorResize.dragging.value }"
        v-on="editorResize.listeners"
      >
        <span class="absolute -inset-y-1.5 inset-x-0" />
      </div>
      <div v-if="showResults" class="flex min-h-0 min-w-0 flex-col overflow-hidden" data-chen-results>
        <div
          v-if="showObjectGrid && (!dataOnly || pinned.length)"
          class="flex h-(--workspace-sub-tab-height) min-w-0 shrink-0 items-center gap-1 border-b border-default px-2 text-xs"
          data-chen-result-tabs
        >
          <UButton
            v-if="!dataOnly && !pinnedView"
            icon="i-lucide-pin"
            size="xs"
            :color="showingPin ? 'primary' : 'neutral'"
            :variant="showingPin ? 'soft' : 'ghost'"
            class="!size-6 shrink-0 justify-center !p-0"
            :aria-label="t(showingPin ? 'Chen.UnpinResult' : 'Chen.PinResult')"
            :aria-pressed="showingPin"
            :title="t('Chen.GoPinnedHint')"
            :disabled="
              !!visibleSnapshot || query.resultPane !== 'results' ||
              !query.rows ||
              query.loadingRows ||
              editDirty(query.edit) ||
              query.edit.busy
            "
            @click="pinnedResult ? closePin(pinnedResult.id) : pinResult()"
          />
          <span
            v-if="visibleSnapshot && liveResults.length && visibleSnapshot.executionId !== query.resultExecution?.id"
            class="shrink-0 text-xs text-muted"
          >
            {{ t("Chen.GoV1PreviousResult") }}
          </span>
          <div
            ref="resultTabList"
            role="tablist"
            :aria-label="t('Chen.GoV1Result')"
            class="chen-result-tab-list flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden"
            @wheel="scrollResultTabs"
          >
            <div
              v-for="id in dataOnly ? [] : liveResults"
              :key="`result:${id}`"
              class="group flex h-full min-w-0 shrink-0 items-center border-b-2"
              :class="
                !visibleSnapshot && !pinnedResult && query.resultPane === 'results' && id === query.resultId
                  ? 'border-primary bg-[var(--workspace-surface-sub-tab-active)] text-primary'
                  : 'border-transparent'
              "
            >
              <button
                type="button"
                role="tab"
                class="h-full max-w-56 min-w-16 truncate px-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                :aria-selected="!visibleSnapshot && !pinnedResult && query.resultPane === 'results' && id === query.resultId"
                :title="resultSql(id)"
                :disabled="editDirty(query.edit) || query.edit.busy"
                @click="selectResult(id)"
              >
                {{ resultNames.get(id) }}
              </button>
            </div>
            <button
              v-if="dataOnly"
              type="button"
              role="tab"
              class="h-full shrink-0 border-b-2 px-2"
              :class="pinnedId === null ? 'border-primary text-primary' : 'border-transparent'"
              :aria-selected="pinnedId === null"
              :disabled="editDirty(query.edit) || query.edit.busy"
              @click="pinnedId = null"
            >
              {{ t("Chen.GoTableWorkspaceData") }}
            </button>
            <div
              v-for="item in pinned"
              :key="`pin:${item.id}`"
              class="flex h-full shrink-0 items-center border-b-2"
              :class="
                pinnedId === item.id && query.resultPane === 'results'
                  ? 'border-primary bg-[var(--workspace-surface-sub-tab-active)] text-primary'
                  : 'border-transparent'
              "
            >
              <button
                type="button"
                role="tab"
                class="flex h-full max-w-56 min-w-0 items-center gap-1 px-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                :aria-selected="pinnedId === item.id && query.resultPane === 'results'"
                :title="item.sql"
                :disabled="editDirty(query.edit) || query.edit.busy"
                @click="selectPin(item.id)"
              >
                <UIcon name="i-lucide-pin" class="size-3 shrink-0" :aria-label="t('Chen.PinResult')" />
                <span class="truncate">{{ item.title }}</span>
              </button>
              <UButton
                icon="i-lucide-x"
                size="xs"
                color="neutral"
                variant="ghost"
                class="!size-5 shrink-0 justify-center !p-0"
                :aria-label="`${t('Chen.UnpinResult')} ${item.title}`"
                @click="closePin(item.id)"
              />
            </div>
            <div
              v-for="planRun in dataOnly ? [] : query.planRuns"
              :key="`plan:${planRun.number}`"
              class="group flex h-full shrink-0 items-center border-b-2"
              :class="
                query.resultPane === planRun.number
                  ? 'border-primary bg-[var(--workspace-surface-sub-tab-active)] text-primary'
                  : 'border-transparent'
              "
            >
              <button
                :id="`${planTabId}-${planRun.number}`"
                type="button"
                role="tab"
                :aria-controls="query.resultPane === planRun.number ? `${planTabId}-panel` : undefined"
                :aria-selected="query.resultPane === planRun.number"
                :disabled="editDirty(query.edit) || query.edit.busy"
                :title="planRun.sql"
                class="flex h-full items-center gap-1 px-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                @click="emit('pane', planRun.number)"
              >
                <UIcon
                  :name="planLoading(planRun) ? 'i-lucide-loader-circle' : 'i-lucide-workflow'"
                  class="size-3.5"
                  :class="{ 'animate-spin': planLoading(planRun) }"
                />
                {{ t("ExecutionPlan.title") }} {{ planRun.number }}
              </button>
              <UButton
                icon="i-lucide-x"
                size="xs"
                color="neutral"
                variant="ghost"
                class="!size-5 shrink-0 justify-center !p-0"
                :aria-label="`${t('Common.Close')} ${t('ExecutionPlan.title')} ${planRun.number}`"
                @click="emit('closePlan', planRun.number)"
              />
            </div>
          </div>
          <span
            class="flex size-4 shrink-0 items-center justify-center"
            role="status"
            :aria-label="query.loadingRows ? t('Chen.GoV1FetchingRows') : undefined"
          >
            <UIcon v-if="query.loadingRows" name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
          </span>
          <UButton
            v-if="!dataOnly && !resultsOnly"
            icon="i-lucide-chevron-down"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="t('Chen.GoHideResults')"
            :title="t('Chen.GoHideResults')"
            @click="resultsCollapsed = true"
          />
        </div>
        <GoRunSnapshot
          v-if="visibleSnapshot"
          :record="visibleSnapshot"
          :historical="query.resultPane !== 'results' || visibleSnapshot.executionId !== query.execution?.id || visibleSnapshot.consoleId !== query.console?.id"
          :can-copy="session.permissions.can_copy"
        />
        <template v-if="!visibleSnapshot || parkedGrid">
        <DefineExportAction>
          <GoExportPanel
            icon-only
            :query="query"
            :session="session"
            :ready="ready && !editDirty(query.edit) && !query.edit.busy"
            @start="(mode, format, snapshot) => emit('export', mode, format, snapshot)"
            @action="(id, action) => emit('exportAction', id, action)"
          />
        </DefineExportAction>
        <template v-if="!visibleSnapshot">
        <div
          v-if="showExecutionStatus || showExportJobStatus"
          class="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-default px-3 text-xs"
        >
          <UIcon
            v-if="active || query.busy || query.loadingRows"
            name="i-lucide-loader-circle"
            class="size-3.5 animate-spin"
          />
          <span
            v-if="showExecutionStatus"
            :class="{
              'text-error': query.execution?.status === 'failed' && !reviewRequired && !implicitRequired,
              'text-warning': query.execution?.status === 'unknown' || query.execution?.status === 'cancel_requested'
            }"
          >
            {{
              implicitRequired
                ? t(implicitDialog ? "Chen.Transaction.AwaitingConfirmation" : "Chen.Transaction.NotExecuted")
                : reviewRequired
                  ? t("Chen.GoV1ReviewRequired")
                  : currentExecution
                    ? t(`Chen.GoV1Status_${currentExecution.status}`)
                    : t("Chen.GoV1Ready")
            }}
          </span>
          <UButton
            v-if="(dataOnly || resultsOnly) && active"
            :label="t(currentExecution?.status === 'waiting_review' ? 'Chen.GoV1CancelReview' : 'Chen.GoV1Cancel')"
            icon="i-lucide-square"
            size="xs"
            color="warning"
            variant="soft"
            :disabled="!executionCanCancel(currentExecution, session.can_cancel)"
            @click="emit('cancel')"
          />
          <template v-if="completedWithoutRows">
            <span
              v-if="
                session.dialect === 'postgresql' &&
                query.execution?.object_plan?.action === 'invoke' &&
                query.execution.object_plan.ref.kind === 'procedure'
              "
            >
              {{ t("Chen.GoV1NoResultSet") }}
            </span>
            <span v-for="(statement, index) in query.execution?.statement_results" :key="index" class="tabular-nums">
              {{
                statement.rows_affected !== undefined ? `${t("Chen.GoV1RowsAffected")}: ${statement.rows_affected}` : ""
              }}
            </span>
          </template>
          <span v-if="query.loadingRows" class="text-muted">{{ t("Chen.GoV1FetchingRows") }}</span>
          <span
            v-if="query.execution?.audit_status === 'failed' || (query.execution?.audit_status === 'pending' && !active)"
            :title="t(single ? 'Chen.GoV1SingleAuditExplanation' : 'Chen.GoV1AuditExplanation')"
            :class="query.execution.audit_status === 'failed' ? 'text-error' : 'text-muted'"
          >
            {{ t("Chen.GoV1Audit") }}: {{ t(`Chen.GoV1Audit_${query.execution.audit_status}`) }}
          </span>
          <span v-if="query.execution?.status === 'unknown'" class="text-warning">{{ t("Chen.GoV1DoNotRetry") }}</span>
          <span
            v-if="
              showObjectGrid && query.resultPane === 'results' &&
              query.resultExecution &&
              query.resultExecution.id !== query.execution?.id &&
              query.rows?.id !== query.cachedResult?.id &&
              !(query.executionQueryPage?.action === 'count' && query.execution?.status === 'succeeded')
            "
            :class="implicitRequired ? 'text-muted' : 'text-warning'"
          >
            {{ t("Chen.GoV1PreviousResult") }}
          </span>
          <div v-if="showExportJobStatus" class="ml-auto flex items-center gap-1">
            <ExportAction />
          </div>
        </div>
        <div
          v-if="
            query.execution?.error && !reviewRequired && !implicitRequired && !query.error && !query.edit.refreshError
          "
          role="alert"
          class="max-h-32 shrink-0 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-ui-mono text-xs text-error"
        >
          {{ chenErrorText(query.execution.error, t) }}
        </div>
        <div
          v-if="query.resultPane === 'results' && query.resultLoadError && !query.edit.refreshError && (showObjectGrid || query.resultLoadError.execution.id === query.execution?.id)"
          role="alert"
          class="flex max-h-32 shrink-0 items-start gap-2 overflow-auto border-b border-default px-3 py-2 text-xs text-warning"
        >
          <div class="min-w-0 flex-1 whitespace-pre-wrap break-words">
            <p>{{ t("Chen.GoV1ResultLoadFailed") }}</p>
            <p class="mt-1 text-muted">{{ query.resultLoadError.message }}</p>
          </div>
          <UButton
            :label="t('Chen.GoV1RetryResult')"
            class="shrink-0"
            icon="i-lucide-refresh-cw"
            size="xs"
            color="neutral"
            variant="soft"
            :disabled="!ready || query.loadingRows || query.busy || !!query.pending"
            @click="emit('retryRows')"
          />
        </div>
        <div
          v-if="showObjectGrid && selectedPlan"
          :id="`${planTabId}-panel`"
          :key="selectedPlan.number"
          role="tabpanel"
          :aria-labelledby="`${planTabId}-${selectedPlan.number}`"
          class="flex min-h-0 flex-1 flex-col"
          :class="{ 'select-none': !session.permissions.can_copy }"
          @copy.capture="preventCopy"
          @cut.capture="preventCopy"
        >
          <p v-if="!canExplain" class="px-3 py-2 text-xs text-warning">{{ t("Chen.GoPlanUnsupported") }}</p>
          <GoResultSql v-if="!shownPlan" :sql="selectedPlan.sql" :can-copy="session.permissions.can_copy" />
          <div
            v-if="selectedPlan.error || selectedPlan.state === 'interrupted'"
            role="alert"
            class="flex gap-2 px-3 py-2 text-xs text-warning"
          >
            {{ selectedPlan.error || t("Chen.GoV1ConnectionLost") }}
            <UButton
              v-if="selectedPlan.planRequestId"
              size="xs"
              color="neutral"
              :label="t('Chen.GoV1RetryResult')"
              :disabled="!ready"
              @click="loadQueryPlan(query, selectedPlan, api)"
            />
          </div>
          <ExecutionPlanTree
            v-if="shownPlan || planLoading(selectedPlan)"
            :plan="shownPlan"
            :loading="planLoading(selectedPlan)"
            :can-copy="session.permissions.can_copy"
            compact
            preserve-raw
          >
            <template #actions>
              <UPopover v-if="shownPlan" :content="{ align: 'end' }">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-code"
                  :label="t('Chen.GoPlanViewSQL')"
                />
                <template #content>
                  <div
                    class="max-h-[55vh] w-[min(42rem,calc(100vw-2rem))] space-y-3 overflow-auto p-3 text-xs"
                    :class="{ 'select-none': !session.permissions.can_copy }"
                    data-plan-sql
                    @copy.capture="preventCopy"
                    @cut.capture="preventCopy"
                  >
                    <div>
                      <p class="mb-1 text-muted">{{ t("Chen.GoPlanSourceSQL") }}</p>
                      <pre class="whitespace-pre-wrap break-words font-ui-mono">{{
                        shownPlan.sql || selectedPlan.sql
                      }}</pre>
                    </div>
                    <div>
                      <p class="mb-1 text-muted">{{ t("Chen.GoPlanGenerated") }}</p>
                      <pre class="whitespace-pre-wrap break-words font-ui-mono">{{
                        shownPlan.context.generated_sql || "—"
                      }}</pre>
                    </div>
                  </div>
                </template>
              </UPopover>
            </template>
          </ExecutionPlanTree>
        </div>
        </template>
        <div
          v-if="showObjectGrid"
          v-show="!visibleSnapshot && query.resultPane === 'results'"
          :inert="!!visibleSnapshot"
          class="flex min-h-0 min-w-0 flex-1 flex-col"
          @pointerdown.capture="markGridUsed"
          @focusin.capture="markGridUsed"
          @wheel.capture.passive="markGridUsed"
          @contextmenu.capture="markGridUsed"
          @click.capture="markGridUsed"
          @keydown.capture="markGridUsed"
        >
          <template v-for="pinnedQuery in pinned" :key="pinnedQuery.id">
            <GoQueryPane
              v-show="pinnedId === pinnedQuery.id"
              :query="pinnedQuery"
              :mysql-function-ref="mysqlFunctionRef"
              :session="session"
              :api="api"
              :single="single"
              :visible="visible && pinnedId === pinnedQuery.id && query.resultPane === 'results'"
              :review-core-site="reviewCoreSite"
              :org-id="orgId"
              :owner-active="ownerActive"
              data-only
              pinned-view
              class="min-h-0 flex-1"
              @apply-edits="(plan, target) => emit('applyEdits', plan, target || pinnedQuery)"
              @refresh-data="(target) => emit('refreshData', target || pinnedQuery)"
              @browse="(request, target) => emit('browse', request, target || pinnedQuery)"
              @query-page="(request, target) => emit('queryPage', request, target || pinnedQuery)"
              @cursor="(intent) => emit('cursor', intent)"
              @cached-result="(target) => emit('cachedResult', target || pinnedQuery)"
              @loading-settings="(settings, target) => emit('loadingSettings', settings, target || pinnedQuery)"
              @load-more="(automatic, target) => emit('loadMore', automatic, target || pinnedQuery)"
              @cancel="(target) => emit('cancel', target || pinnedQuery)"
              @review="
                (executionId, confirmationId, target) =>
                  emit('review', executionId, confirmationId, target || pinnedQuery)
              "
              @confirm-warning="
                (executionId, confirmationId, target) =>
                  emit('confirmWarning', executionId, confirmationId, target || pinnedQuery)
              "
              @policy-cancel="
                (executionId, confirmationId, target) =>
                  emit('policyCancel', executionId, confirmationId, target || pinnedQuery)
              "
              @transaction="(request, target) => emit('transaction', request, target || pinnedQuery)"
              @confirm-implicit="(executionId, target) => emit('confirmImplicit', executionId, target || pinnedQuery)"
              @export-action="(id, action, target) => emit('exportAction', id, action, target || pinnedQuery)"
              @recover="(target) => emit('recover', target || pinnedQuery)"
              @reconnect="(target) => emit('reconnect', target || pinnedQuery)"
              @rows="(id, offset, target) => emit('rows', id, offset, target || pinnedQuery)"
              @retry-rows="(target) => emit('retryRows', target || pinnedQuery)"
              @pane="(value, target) => emit('pane', value, target || pinnedQuery)"
              @close-plan="(number, target) => emit('closePlan', number, target || pinnedQuery)"
              @export="
                (mode, format, snapshot, target) => emit('export', mode, format, snapshot, target || pinnedQuery)
              "
            />
          </template>
          <div v-if="query.rows" v-show="!pinnedResult" class="flex min-h-0 flex-1 flex-col">
            <p v-if="awaitingRefresh" role="status" class="px-3 py-2 text-xs text-warning">
              {{ t(query.edit.status === "committed" ? "Chen.GoWriteOutcome_committed" : "Chen.RefreshBeforeSavingAgain") }}
            </p>
            <GoWritePanel
              ref="writePanel"
              :key="`${panelKey}:${query.loadingSettings.mode}:${query.loadingSettings.batchSize}`"
              :parked="!!visibleSnapshot"
              :visible="visible && !visibleSnapshot && !pinnedResult && query.resultPane === 'results'"
              :scalar-heading="scalarHeading"
              :query="query"
              :session="session"
              :api="api"
              class="min-h-0 flex-1"
              @apply="emit('applyEdits', $event)"
              @refresh="emit('refreshData')"
              @loading-settings="emit('loadingSettings', $event)"
              @load-more="emit('loadMore', $event)"
            >
              <template v-if="!dataOnly" #source>
                <GoResultSql
                  :sql="loadedResultSql"
                  :can-copy="session.permissions.can_copy"
                  :started-at="query.resultExecution?.started_at"
                  :execution-id="query.resultExecution?.id"
                />
              </template>
              <template v-if="dataOnly" #settings-actions>
                <UButton
                  v-if="!pinnedView"
                  icon="i-lucide-pin"
                  :label="t('Chen.PinResult')"
                  :title="t('Chen.GoPinnedHint')"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :disabled="!query.rows || query.loadingRows || editDirty(query.edit) || query.edit.busy"
                  @click="pinResult"
                />
                <UPopover v-if="query.resultExecution">
                  <UButton
                    icon="i-lucide-code"
                    label="SQL"
                    :aria-label="t('Chen.GoV1ResultSource')"
                    :title="t('Chen.GoV1ResultSource')"
                    class="shrink-0"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                  />
                  <template #content>
                    <div class="w-[32rem] max-w-[90vw] p-3 text-xs">
                      <p class="mb-2 text-muted" :title="query.resultExecution.id">
                        {{ t("Chen.GoV1ResultSource") }}
                        <time v-if="query.resultExecution.started_at">
                          · {{ runTime(query.resultExecution.started_at) }}
                        </time>
                      </p>
                      <pre
                        class="max-h-80 overflow-auto whitespace-pre-wrap break-words"
                        :class="{ 'select-none': !session.permissions.can_copy }"
                        @copy="preventCopy"
                        >{{ query.resultSql }}</pre>
                    </div>
                  </template>
                </UPopover>
              </template>
              <template #actions>
                <ExportAction v-if="query.resultId || query.exportJobs.length" />
              </template>
            </GoWritePanel>
            <GoResultFooter
              :query="query"
              :session="session"
              :awaiting-refresh="awaitingRefresh"
              @browse="emit('browse', $event)"
              @query-page="emit('queryPage', $event)"
              @cached="emit('cachedResult')"
              @rows="(id, offset) => emit('rows', id, offset)"
              @loading-settings="emit('loadingSettings', $event)"
              @load-more="emit('loadMore', false)"
            />
          </div>
          <div v-else-if="!pinnedResult" class="min-h-0 flex-1 overflow-auto p-3 text-xs text-muted">
            <div
              v-if="!query.execution && !query.pending && !query.loadingRows"
              class="grid h-full min-h-0 place-items-center text-sm"
            >
              <div class="text-center">
                <UIcon name="i-lucide-table-properties" class="mx-auto mb-2 size-5" />
                <p>{{ t("Chen.RunQueryForResults") }}</p>
              </div>
            </div>
            <p v-for="(result, index) in query.execution?.statement_results || []" :key="index">
              {{ result.rows_affected !== undefined ? `${t("Chen.GoV1RowsAffected")}: ${result.rows_affected}` : "" }}
            </p>
            <p v-if="query.execution?.status === 'succeeded' && !query.execution.result_ids.length">
              {{ t("Chen.GoV1NoResultSet") }}
            </p>
          </div>
        </div>
        </template>
      </div>
    </div>
    <div
      v-if="!dataOnly && !resultsOnly && hasOutput && resultsCollapsed"
      class="flex shrink-0 justify-end border-t border-default px-2 py-1"
    >
      <UButton
        icon="i-lucide-chevron-up"
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('Chen.GoShowResults')"
        @click="resultsCollapsed = false"
      />
    </div>
  </div>
</template>

<style scoped>
.chen-result-tab-list {
  scrollbar-width: none;
}
.chen-result-tab-list::-webkit-scrollbar {
  display: none;
}
</style>
