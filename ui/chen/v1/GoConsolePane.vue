<script setup lang="ts">
import type { ChenGoApi, GoRows, GoSession } from "./api";
import type { QueryWorkspaceTab } from "./workspace";
import type { ChenSqlAiOperation } from "~/chen/composables/useChenSqlAiSessions";
import type { ChenConsoleTimelineEntry, ChenPromptConsoleTab } from "~/chen/types";
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import ConsolePanel from "~/chen/components/ConsolePanel.vue";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { formatChenSql } from "~/chen/utils/sqlFormat";
import { executionActive, executionCanCancel } from "./api";
import { pendingRunReceipts, retireResults, sharedFirstRead } from "./programRunRecord";
import { beginResultRead } from "./resultPages";
import { executionRowsReady } from "./workspace";

const props = defineProps<{
  query: QueryWorkspaceTab;
  session: GoSession;
  api: ChenGoApi;
  disabled: boolean;
  visible: boolean;
  aiAvailable?: boolean;
  canExplain: boolean;
}>();
const emit = defineEmits<{
  sql: [sql: string];
  run: [sql: string, version: number];
  explain: [sql: string, version: number];
  cancel: [];
  ai: [operation: ChenSqlAiOperation];
}>();
const { t } = useI18n();
const panel = ref<InstanceType<typeof ConsolePanel>>();
const revision = ref(1);
watch(
  () => props.query.sql,
  () => revision.value++,
  { flush: "sync" }
);
const timeline = reactive<ChenConsoleTimelineEntry[]>([]);
const history = reactive<{ id: string; sql: string }[]>([]);
const loadingResults = new Set<string>();
const waitingAudits = reactive(new Set<string>());
const consoleQueries = computed(() => [props.query]);
let generation = 0;
let disposed = false;
let clearedExecution = "";
const MAX_ENTRIES = 200;
function trimHistory() {
  while (timeline.length > MAX_ENTRIES) timeline.shift();
}
// The prompt owns the current execution. Older entries keep their local
// copies, and any unfinished page reads hold the result until they settle.
watch(
  () => props.query.execution,
  (current, previous) => {
    if (previous && current?.id !== previous.id && executionRowsReady(previous))
      retireResults(props.api, consoleQueries, previous.console_id, previous.result_ids);
  },
  { flush: "post" }
);
const tab = computed<ChenPromptConsoleTab>(() => ({
  id: props.query.id,
  kind: "console",
  title: props.query.title,
  nodeKey: props.query.console?.id || "",
  pendingSql: props.query.sql,
  aiRevision: revision.value,
  lastSqlError: null,
  timelineEntries: timeline,
  activeTimelineEntryId: props.query.execution?.id || "",
  state: { inQuery: executionActive(props.query.execution), loading: props.query.busy },
  logs: [],
  message: null,
  historyEntries: history
}));
const context = computed(() => props.query.context.schema || props.query.context.database);
function snapshot() {
  const current = panel.value?.editorSnapshot();
  return {
    documentSql: props.query.sql,
    selectedSql: current?.selectedSql || "",
    selectionFrom: current?.selectionFrom || 0,
    selectionTo: current?.selectionTo || 0,
    revision: revision.value
  };
}
function run() {
  if (!props.disabled && props.query.sql.trim()) emit("run", props.query.sql, revision.value);
}
function resetTimeline() {
  clearedExecution = props.query.execution?.id || "";
  generation++;
  timeline.splice(0);
  loadingResults.clear();
}
function clear() {
  if (!executionActive(props.query.execution) && !props.query.busy) resetTimeline();
}
async function loadResult(entry: ChenConsoleTimelineEntry, id: string) {
  const key = `${entry.id}:${id}`;
  if (loadingResults.has(key) || entry.results.some((result) => result.id === id)) return;
  loadingResults.add(key);
  const current = generation;
  const api = props.api;
  const endRead = beginResultRead(api, id);
  try {
    let rows: GoRows = await (sharedFirstRead(props.query, entry.id, id) ?? api.rows(id, 0, 1000));
    if (disposed || current !== generation || !timeline.includes(entry) || rows.id !== id || rows.offset !== 0) return;
    const fields = rows.columns.map((column, index) => ({
      name: `column_${index}`,
      label: column.name,
      type: column.data_type
    }));
    const data: Record<string, unknown>[] = [];
    while (true) {
      for (const row of rows.rows) {
        data.push(Object.fromEntries(fields.map((field, index) => [field.name, row[index]])));
      }
      if (rows.next_offset === undefined || rows.next_offset <= rows.offset) break;
      const offset = rows.next_offset;
      rows = await api.rows(id, offset, 1000);
      if (disposed || current !== generation || !timeline.includes(entry) || rows.id !== id || rows.offset !== offset)
        return;
    }
    entry.results.push({
      id,
      data: { fields, data },
      state: {
        total: rows.total_rows,
        truncated: rows.truncated || rows.total_rows > data.length || rows.rows.length > data.length,
        rowLimit: data.length
      }
    });
    trimHistory();
  } catch (cause) {
    if (!disposed && current === generation && timeline.includes(entry)) {
      const message = chenErrorText(cause, t);
      if (!entry.logs.includes(message)) entry.logs.push(message);
    }
  } finally {
    if (current === generation) loadingResults.delete(key);
    endRead();
  }
}
watch(
  [() => props.query.console?.id, () => props.session.id],
  () => {
    resetTimeline();
    waitingAudits.clear();
    history.splice(0);
  }
);
watch(
  () => [
    props.session.state,
    props.query.execution,
    props.query.execution?.status,
    props.query.execution?.result_ids.join(",")
  ],
  () => {
    const execution = props.query.execution;
    if (!execution || execution.id === clearedExecution || execution.console_id !== props.query.console?.id) return;
    let entry = timeline.find((item) => item.id === execution.id);
    if (!entry) {
      entry = reactive<ChenConsoleTimelineEntry>({
        id: execution.id,
        sql: props.query.executionSql,
        status: "running",
        startedAt: execution.started_at ? Date.parse(execution.started_at) : Date.now(),
        logs: [],
        results: [],
        planOnly: !!execution.plan
      });
      timeline.push(entry);
      if (!execution.plan) {
        history.push({ id: entry.id, sql: entry.sql });
        if (history.length > MAX_ENTRIES) history.shift();
        if (props.query.sql === entry.sql) emit("sql", "");
      }
      trimHistory();
    }
    const pendingAudit = !executionActive(execution) && execution.audit_status === "pending";
    if (pendingAudit) waitingAudits.add(execution.id);
    else waitingAudits.delete(execution.id);
    entry.status =
      pendingAudit ? "running" : execution.audit_status === "failed" ? "error" : execution.status === "succeeded"
        ? "success"
        : execution.status === "canceled"
          ? "cancelled"
          : execution.status === "cancel_requested"
            ? "cancelling"
            : executionActive(execution)
              ? "running"
              : "error";
    if (!executionActive(execution) && !pendingAudit)
      entry.completedAt = execution.finished_at ? Date.parse(execution.finished_at) : Date.now();
    const logs = execution.error ? [chenErrorText(execution.error, t)] : [];
    if (execution.status === "unknown") logs.push(t("Chen.GoV1DoNotRetry"));
    if (execution.audit_status === "failed") logs.push(`${t("Chen.GoV1Audit")}: ${t("Chen.GoV1Audit_failed")}`);
    for (const result of execution.statement_results) {
      if (result.rows_affected !== undefined) logs.push(`${t("Chen.GoV1RowsAffected")}: ${result.rows_affected}`);
    }
    for (const message of logs) if (!entry.logs.includes(message)) entry.logs.push(message);
    if (executionRowsReady(execution) && props.session.state === "ready")
      for (const id of execution.result_ids) void loadResult(entry, id);
  },
  { immediate: true }
);
// The next prompt may already be active when a prior script's final audit
// arrives. Its timeline entry still owns the copy, including any later pages.
watchEffect(() => {
  if (props.session.state !== "ready") return;
  for (const id of waitingAudits) {
    const run = props.query.runs?.find((item) => item.executionId === id && item.consoleId === props.query.console?.id);
    if (!run) {
      if (props.query.execution?.id === id) continue;
      // The timeline can outlive the bounded run history. Preserve only
      // known terminal failures and leave the audit explicitly unresolved.
      waitingAudits.delete(id);
      const entry = timeline.find((item) => item.id === id);
      if (!entry) continue;
      const status = pendingRunReceipts(props.query).find((item) => item.id === id)?.status;
      if (status === "canceled") entry.status = "cancelled";
      else if (status === "failed" || status === "unknown") entry.status = "error";
      entry.logs.push(t("Chen.GoV1Audit_pending"));
      continue;
    }
    if (!run.auditStatus || run.auditStatus === "pending") continue;
    waitingAudits.delete(id);
    if (props.query.execution?.id === id) continue;
    const entry = timeline.find((item) => item.id === id);
    if (entry) {
      entry.completedAt = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
      entry.status = run.auditStatus === "failed" ? "error" :
        run.status === "succeeded" ? "success" : run.status === "canceled" ? "cancelled" : "error";
      if (run.auditStatus === "failed") entry.logs.push(`${t("Chen.GoV1Audit")}: ${t("Chen.GoV1Audit_failed")}`);
      else for (const result of run.sets) void loadResult(entry, result.id);
    }
    retireResults(props.api, consoleQueries, run.consoleId, run.sets.map((set) => set.id));
  }
});
watchEffect(() => {
  for (const run of props.query.planRuns) {
    const entry = timeline.find((item) => item.id === run.executionId);
    if (!entry?.planOnly) continue;
    entry.executionPlanLoading = run.state === "pending" || run.state === "loading";
    if (run.plan) entry.executionPlan = run.plan;
    if (run.error && !entry.logs.includes(run.error)) entry.logs.push(run.error);
  }
});
watch(
  () => props.visible,
  (visible) => {
    if (visible) nextTick(() => panel.value?.focus());
  }
);
onBeforeUnmount(() => {
  disposed = true;
  generation++;
});
function replaceDocument(sql: string) {
  if (!props.session.permissions.can_paste || props.disabled) return false;
  emit("sql", sql);
  return true;
}
function insertText(text: string) {
  if (props.session.permissions.can_paste && !props.disabled) panel.value?.insertName(text);
}
defineExpose({
  snapshot,
  focus: () => panel.value?.focus(),
  replaceDocument,
  insertText,
  appendText: (text: string) => replaceDocument(`${props.query.sql}${text}`),
  run,
  runAll: run,
  explain: () => emit("explain", props.query.sql, revision.value),
  format: () => replaceDocument(formatChenSql(props.query.sql, props.session.dialect))
});
</script>

<template>
  <div
    class="flex min-h-0 flex-1 flex-col"
    data-chen-prompt-console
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
    <ConsolePanel
      ref="panel"
      :tab="tab"
      :context-label="context"
      :prompt-label="`${context || 'SQL'}>`"
      :can-copy="session.permissions.can_copy"
      :ai-enabled="!!aiAvailable"
      :disabled="disabled"
      :can-cancel="executionCanCancel(query.execution, session.can_cancel)"
      :can-explain="canExplain"
      @update-pending-sql="(_tab, sql) => emit('sql', sql)"
      @run="run"
      @clear="clear"
      @cancel="emit('cancel')"
      @explain-plan="(_tab, sql) => emit('explain', sql, revision)"
      @ai-generate="emit('ai', 'generate')"
      @ai-explain="emit('ai', 'explain')"
      @ai-repair="emit('ai', 'repair')"
    />
  </div>
</template>
