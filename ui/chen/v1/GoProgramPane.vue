<script setup lang="ts">
import type {
  ChenGoApi,
  GoCatalogRelation,
  GoProgramDefinition,
  GoProgramDetail,
  GoProgramIntent,
  GoProgramParameter,
  GoProgramPlan,
  GoProgramRef,
  GoProgramRequest,
  GoProgramSummary,
  GoTransactionRequest
} from "./api";
import type { DraftLocation } from "./definitionPosition";
import type { ProgramBottomPanel, ProgramInvokeDraft } from "./programInvocation";
import type { ProgramRunRecord } from "./programRunRecord";
import type { ProgramWorkspaceTab, QueryWorkspaceTab } from "./workspace";
import type { ChenLogConsoleEntry } from "~/chen/types";
import { useElementSize } from "@vueuse/core";
import { computed, nextTick, ref, useId, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";

import LogConsolePanel from "~/chen/components/LogConsolePanel.vue";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { chenSqlDialect } from "~/chen/utils/sqlDialect";
import { writeClipboardText } from "~/utils/clipboard";
import { ChenGoError, executionActive, executionCanCancel, programParameterType } from "./api";
import { objectKey, sameProgramRef } from "./catalogIdentity";
import GoProgramHelp from "./GoProgramHelp.vue";
import GoProgramInvokePanel from "./GoProgramInvokePanel.vue";
import GoRunHistory from "./GoRunHistory.vue";
import GoRunSnapshot from "./GoRunSnapshot.vue";
import GoTransactionControls from "./GoTransactionControls.vue";
import GoTriggerList from "./GoTriggerList.vue";
import MonacoSqlEditor from "./MonacoSqlEditor.client.vue";
import {
  definitionStatusMessage,
  isMySQLRoutine,
  isPostgresRoutine,
  isProgramKind,
  programActions,
  readProgramMetadata
} from "./programActions";
import { copyInvokeDraft, programInvocationSignature } from "./programInvocation";
import { usePaneResize } from "./usePaneResize";

const props = defineProps<{
  api: ChenGoApi;
  sessionId: string;
  consoleId?: string;
  readDefinition?: (consoleId: string, signal: AbortSignal) => Promise<GoProgramDefinition>;
  dialect: string;
  canPaste: boolean;
  section: "definition" | "properties";
  source: ProgramWorkspaceTab["source"];
  object: GoProgramSummary;
  ready: boolean;
  visible?: boolean;
  canCopy: boolean;
  revision: number;
  catalogRevision?: number;
  triggerCatalog: boolean;
  createState?: "draft" | "binding" | "unknown";
  query?: QueryWorkspaceTab;
  panel?: ProgramBottomPanel;
  invokeDraft?: ProgramInvokeDraft | null;
  invokeAllowed?: boolean;
  logs?: ChenLogConsoleEntry[];
  canCancel?: boolean;
  actionBusy?: boolean;
}>();
const emit = defineEmits<{
  program: [object: GoProgramSummary];
  relation: [object: GoCatalogRelation];
  objectAction: [intent: GoProgramIntent];
  definition: [value: GoProgramDefinition];
  restore: [value: GoProgramDefinition];
  draft: [value: string];
  panel: [value: ProgramBottomPanel];
  invokeDraft: [value: ProgramInvokeDraft];
  preflightError: [cause: unknown];
  invoke: [plan: GoProgramPlan, request: GoProgramRequest, signature: string, confirmImplicit: boolean];
  detail: [value: GoProgramDetail];
  cancel: [];
  transaction: [request: GoTransactionRequest];
  clearLogs: [];
}>();
const { t, te } = useI18n();
const toast = useToast();
const editor = useTemplateRef<{ format: () => void; focusDefinition: (location?: DraftLocation) => void }>("editor");
const pendingDraftFocus = ref<{ location?: DraftLocation }>();
function focusDefinition(location?: DraftLocation) {
  if (editor.value) editor.value.focusDefinition(location);
  else pendingDraftFocus.value = { location };
}
watch(editor, (value) => {
  if (value && pendingDraftFocus.value) {
    value.focusDefinition(pendingDraftFocus.value.location);
    pendingDraftFocus.value = undefined;
  }
}, { flush: "post" });
defineExpose({ focusDefinition });
const primaryPaneId = useId();
const split = useTemplateRef<HTMLElement>("split");
const { height } = useElementSize(split);
const editorRatio = ref(58);
const editorResize = usePaneResize({
  axis: "y",
  value: editorRatio,
  min: 20,
  max: 80,
  defaultValue: 58,
  step: 2,
  pixelsPerUnit: () => height.value / 100,
  enabled: () => !!props.panel
});
const detail = ref<GoProgramDetail>();
const invokePanel = useTemplateRef<InstanceType<typeof GoProgramInvokePanel>>("invokePanel");
const records = computed(() => (props.query?.runs || []).filter((record) => record.source === "invoke"));
const selectedRun = ref("");
const liveGrid = ref("");
const parametersOpened = ref(false);
watch(() => props.panel, (panel) => { if (panel === "parameters") parametersOpened.value = true; }, { immediate: true });
const record = computed(() => records.value.find((item) => item.key === selectedRun.value) || records.value[0]);
const canOpenLiveGrid = computed(() => !selectedRun.value && !!record.value?.executionId &&
  record.value.status === "succeeded" && record.value.executionId === props.query?.execution?.id &&
  record.value.consoleId === props.query?.console?.id && props.query?.console?.state === "ready" && record.value.sets.length > 0);
watch(() => records.value[0]?.key, () => { selectedRun.value = ""; }, { flush: "sync" });
watch(() => props.query?.pending?.objectPlanId, (planId) => {
  if (planId) selectedRun.value = "";
}, { flush: "sync" });
const usesInvocationRecords = computed(() => ["function", "procedure"].includes(props.object.ref.kind) && !props.createState);
const showRecord = computed(() => {
  const run = record.value;
  if (!run || !usesInvocationRecords.value) return false;
  if (selectedRun.value) return true;
  if (liveGrid.value === run.key && canOpenLiveGrid.value) return false;
  const query = props.query;
  if ((query?.pending?.objectPlanId && query.pending.objectPlanId !== run.planId) || query?.objectDraft?.submissionRejected) return false;
  if (run.policy && run.executionId === query?.execution?.id || query?.pending?.submissionUnknown) return false;
  const plan = query?.execution?.object_plan;
  return !plan || plan.action === "invoke" || (!run.executionId && run.startedAt >= (query?.execution?.started_at || ""));
});
const reusable = computed(() => !!record.value?.draft && !!detail.value &&
  programInvocationSignature(detail.value) === record.value.parametersKey);
function showSnapshot(run: ProgramRunRecord) {
  selectedRun.value = run.key;
  emit("panel", "results");
}
function restoreRunDraft() {
  if (!record.value?.draft || !reusable.value) return false;
  emit("invokeDraft", copyInvokeDraft(record.value.draft));
  emit("panel", "parameters");
  return true;
}
async function reuseRun(index?: number) {
  if (!restoreRunDraft()) return;
  await nextTick();
  await invokePanel.value?.focusArgument(index ?? 0);
}
async function rerun() {
  if (!props.ready || props.actionBusy || !props.invokeAllowed || !restoreRunDraft()) return;
  await nextTick();
  await invokePanel.value?.prepare();
}
const definition = ref<GoProgramDefinition>();
const detailError = ref("");
const definitionError = ref("");
const definitionOffsets = ref([0]);
const oversized = ref(false);
const reading = ref(false);
let pendingPage: AbortController | undefined;
const approvalRequired = ref(false);
const showTriggers = ref(false);
const refresh = ref(0);
const catalogChanged = ref(false);
watch(() => props.catalogRevision, () => {
  if (props.visible === false) catalogChanged.value = true;
  else refresh.value++;
});
function refreshCatalog() {
  catalogChanged.value = false;
  refresh.value++;
}
const request = computed(() => ({ ref: props.object.ref, oid: props.object.oid }));
const editsSource = computed(() => !!props.query);
const mysqlRoutine = computed(() => editsSource.value && isMySQLRoutine(props.dialect, props.object.ref.kind));
const triggerEditor = computed(() => editsSource.value && props.object.ref.kind === "trigger");
const mysqlTrigger = computed(() => triggerEditor.value && props.dialect === "mysql");
const mysqlSourceEditor = computed(() => mysqlRoutine.value || mysqlTrigger.value);
const canEditComment = computed(
  () =>
    mysqlRoutine.value &&
    !props.createState &&
    detail.value?.actions.includes("editComment") &&
    definition.value?.status === "complete" &&
    !!definition.value.version
);
const editableDefinition = computed(
  () =>
    editsSource.value &&
    !mysqlSourceEditor.value &&
    detail.value?.actions.includes("edit") &&
    (!triggerEditor.value || detail.value.actions.includes("sourceEditor")) &&
    definition.value?.status === "complete" &&
    !!props.source.baseline
);
const canEdit = computed(() => !!editableDefinition.value && props.ready && !!props.consoleId);
const dirty = computed(() => props.source.baseline !== null && props.source.draft !== props.source.baseline.text);
const stale = computed(
  () =>
    dirty.value &&
    definition.value?.status === "complete" &&
    definition.value.version !== props.source.baseline?.version
);
const hasPanel = computed(() => editsSource.value && !!props.query);
const gridRows = computed(() => {
  if (!hasPanel.value) return "minmax(0, 1fr)";
  if (!props.panel) return "minmax(0, 1fr) auto";
  return `minmax(0, ${editorRatio.value}fr) 1px minmax(0, ${100 - editorRatio.value}fr)`;
});
const blocking = computed(() => !!props.actionBusy);
const commentDisabledReason = computed(() => {
  if (!props.ready || !props.consoleId) return t("Chen.DatabaseSessionNotReady");
  if (reading.value) return t("Chen.GoV1Loading");
  if (!canEditComment.value) return t("Chen.ProgramMySQLRoutineCommentUnavailable");
  const tx = props.query?.console?.transaction;
  if (!tx || tx.state === "unknown") return t("Chen.Errors.transaction_state_unknown");
  if (blocking.value) return t("Chen.Errors.console_busy");
  if (tx.manual || tx.state !== "idle") {
    return t("Chen.ProgramCommentImplicitCommit", { dialect: chenSqlDialect(props.dialect).label });
  }
  return "";
});
const canInvoke = computed(
  () =>
    editsSource.value &&
    (mysqlRoutine.value || isPostgresRoutine(props.dialect, props.object.ref.kind)) &&
    (props.createState === "draft" || (!props.createState && detail.value?.actions.includes("invoke")))
);
function chooseInvocation() {
  if (props.ready && !blocking.value && canInvoke.value) emit("objectAction", { ...request.value, action: "invoke" });
}
async function selectParameters() {
  if (props.invokeAllowed && !props.createState) {
    emit("panel", "parameters");
    await nextTick();
    await invokePanel.value?.focusArgument();
  } else chooseInvocation();
}
const confirmDiscard = ref(false);
function save() {
  if (!props.ready || !props.consoleId || blocking.value || !props.source.draft.trim()) return;
  if (props.createState === "draft") emit("objectAction", { ...request.value, action: "create" });
  else if (!props.createState && canEdit.value && !reading.value && dirty.value && !stale.value)
    emit("objectAction", { ...request.value, action: "edit" });
}
const mysqlDefinition = computed(() => {
  const current = definition.value;
  if (mysqlSourceEditor.value && (current?.status === "complete" || current?.status === "truncated")) return current;
  return undefined;
});
const visibleProperties = computed(() => {
  const properties = { ...detail.value?.properties };
  const environment = !reading.value && mysqlDefinition.value?.environment;
  if (environment) {
    for (const key of ["sql_mode", "character_set_client", "collation_connection", "database_collation"]) {
      if (properties[key] == null && typeof environment[key] === "string") properties[key] = environment[key];
    }
  }
  return Object.fromEntries(
    Object.entries(properties).filter(([key]) => {
      if (mysqlTrigger.value)
        return (
          [
            "event_object_table",
            "action_timing",
            "event_manipulation",
            "action_orientation",
            "action_order",
            "definer",
            "created",
            "sql_mode",
            "character_set_client",
            "collation_connection",
            "database_collation"
          ].includes(key) ||
          (key === "events" && properties.event_manipulation == null)
        );
      if (triggerEditor.value)
        return [
          "timing",
          "orientation",
          "events",
          "state",
          "has_condition",
          "arguments",
          "old_table",
          "new_table",
          "comment"
        ].includes(key);
      if (mysqlRoutine.value) return !["dtd_identifier", "data_type", "privilege_check"].includes(key);
      if (props.dialect === "postgresql" && props.object.ref.kind === "procedure")
        return ["owner", "language", "security", "invocable", "comment"].includes(key);
      return !["defaults_from_definition", "trigger_order_requires_choice"].includes(key);
    })
  );
});
const propertySummary = computed(() => {
  const { database, schema, kind, table, name } = props.object.ref;
  const fields = visibleProperties.value;
  const result: { label: string; value: string | number }[] = [];
  const add = (label: string, value: string | number | undefined) => {
    if (value !== undefined && value !== "") result.push({ label, value });
  };
  add(t("Chen.Name"), name);
  add(t("Chen.Database"), database);
  if (schema && schema !== database) add(t("Chen.Schema"), schema);
  add(t("Chen.Type"), t(`Chen.ProgramKind.${kind}`));
  if (kind === "trigger") add(t("Chen.Table"), table);
  else {
    const parameters = detail.value?.parameters;
    const signature = props.object.signature ||
      (parameters && fields.parameters_available !== false
        ? `${name}(${parameters.map((p) => `${p.mode} ${p.name || ""} ${p.data_type}`.replace(/ +/g, " ").trim()).join(", ")})`
        : undefined);
    add(t("Chen.ProgramSignatureLabel"), signature);
  }
  if (kind === "function") {
    const returns = fields.return_type ?? detail.value?.properties.dtd_identifier ?? detail.value?.properties.data_type;
    if (typeof returns === "string") add(t("Chen.ProgramProperty.return_type"), returns);
  }
  const comment = fields.comment ?? fields.routine_comment;
  if (typeof comment === "string") add(t("Chen.Comment"), comment);
  return result;
});
const detailProperties = computed(() => editsSource.value
  ? Object.fromEntries(Object.entries({ ...detail.value?.properties, ...visibleProperties.value }).filter(([key]) =>
      !["return_type", "comment", "routine_comment", "routine_type", "event_object_table",
        "defaults_from_definition", "trigger_order_requires_choice"].includes(key)))
  : visibleProperties.value);
const actions = computed(() =>
  programActions(
    detail.value || request.value,
    (detail.value?.actions || []).filter(
      (action) =>
        (action !== "edit" || (!editsSource.value && !oversized.value)) &&
        (action !== "editComment" || !editsSource.value) &&
        (action !== "invoke" || !editsSource.value)
    ),
    props.ready,
    t,
    (intent) => emit("objectAction", intent)
  )
);
const copyableDefinition = computed(() => {
  const value = definition.value;
  return props.canCopy && (value?.status === "complete" || value?.status === "truncated") ? value.text : undefined;
});
async function copyDefinition() {
  if (!copyableDefinition.value) return;
  try {
    await writeClipboardText(copyableDefinition.value);
    toast.add({ title: t("Common.CopySuccess"), color: "success" });
  } catch {
    toast.add({ title: t("Common.CopyFailed"), color: "error" });
  }
}
function acceptsReadback(ref: GoProgramRef) {
  if (!mysqlSourceEditor.value || sameProgramRef(props.object.ref, ref)) return true;
  detail.value = undefined;
  definition.value = undefined;
  definitionError.value = detailError.value = t("Chen.ProgramDefinitionChanged");
  reading.value = false;
  return false;
}
function reportDefinitionError(cause: unknown) {
  const changed = cause instanceof ChenGoError && cause.code === "catalog_object_changed";
  definitionError.value = changed ? t("Chen.ProgramDefinitionChanged") : chenErrorText(cause, t);
  approvalRequired.value =
    cause instanceof ChenGoError &&
    ["command_warning_confirmation_required", "command_review_required"].includes(cause.code);
}
async function turnDefinitionPage(next: boolean) {
  const source = definition.value;
  const history = definitionOffsets.value;
  const offset = next ? source?.next_offset : history.at(-2);
  if (!source?.version || offset === undefined || !props.ready || reading.value || pendingPage) return;
  const cancel = new AbortController();
  pendingPage = cancel;
  definition.value = undefined;
  definitionError.value = "";
  try {
    const identity = { ref: source.ref, oid: source.oid };
    const cursor = { offset, version: source.version };
    const page = props.consoleId
      ? await props.api.consoleObjectDefinition(props.consoleId, identity, cancel.signal, cursor)
      : await props.api.catalogObjectDefinition(props.sessionId, identity, cancel.signal, cursor);
    if (cancel.signal.aborted || !acceptsReadback(page.ref)) return;
    if (page.version !== source.version || page.oid !== source.oid) {
      definitionError.value = t("Chen.ProgramDefinitionChanged");
      return;
    }
    definitionOffsets.value = next ? [...history, offset] : history.slice(0, -1);
    definition.value = page;
  } catch (cause) {
    if (!cancel.signal.aborted) reportDefinitionError(cause);
  } finally {
    if (pendingPage === cancel) pendingPage = undefined;
  }
}
function openRelated(related: NonNullable<GoProgramDetail["related"]>[number]) {
  const ref = related.ref;
  if (ref.kind === "table" || ref.kind === "view") emit("relation", ref);
  else if (isProgramKind(ref.kind)) {
    emit("program", {
      ref: { ...ref, kind: ref.kind },
      oid: related.oid,
      label: related.label,
      signature: related.signature
    });
  }
}
function parameterDefault(parameter: GoProgramParameter) {
  if (parameter.default !== undefined) return parameter.default;
  if (parameter.has_default || definition.value?.default_positions?.includes(parameter.position))
    return t("Chen.GoV1Yes");
  if (detail.value?.properties.defaults_from_definition && definition.value?.status !== "complete")
    return t("Chen.GoQueryPageUnknown");
  return t("Chen.GoV1No");
}
function propertyValue(key: string, value: GoProgramDetail["properties"][string]) {
  if (mysqlRoutine.value && key === "routine_type" && (value === "FUNCTION" || value === "PROCEDURE"))
    return t(`Chen.ProgramKind.${value.toLowerCase()}`);
  if (mysqlRoutine.value && key === "is_deterministic" && (value === "YES" || value === "NO"))
    return t(value === "YES" ? "Chen.GoV1Yes" : "Chen.GoV1No");
  if (triggerEditor.value && key === "state" && typeof value === "string" && ["D", "O", "R", "A"].includes(value))
    return t(`Chen.ProgramTriggerState.${value}`);
  if (triggerEditor.value && key === "has_condition" && value === true && detail.value?.properties.condition)
    return `${t("Chen.GoV1Yes")} · ${detail.value.properties.condition}`;
  if (value === null) return "—";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return [value.schema, value.name].join(".");
  if (typeof value === "boolean") return t(value ? "Chen.GoV1Yes" : "Chen.GoV1No");
  return value;
}
function propertyLabel(key: string) {
  if (triggerEditor.value && key === "arguments") return t("Chen.ProgramParameters");
  const label = `Chen.ProgramProperty.${key}`;
  return te(label) ? t(label) : key.replaceAll("_", " ");
}
watch(
  [
    () => objectKey(props.object, props.sessionId),
    () => props.object.oid,
    () => props.consoleId,
    () => props.ready,
    () => props.revision,
    () => props.createState,
    refresh
  ],
  async ([key, oid, cid, ready], previous, onCleanup) => {
    const controller = new AbortController();
    const { signal } = controller;
    onCleanup(() => {
      controller.abort();
      pendingPage?.abort();
      pendingPage = undefined;
    });
    if (key === previous[0] && oid === previous[1] && (!ready || (editsSource.value && !cid))) {
      // Keep only the last read for this object in this workspace. A new identity follows the normal load path.
      reading.value = false;
      return;
    }
    catalogChanged.value = false;
    definitionOffsets.value = [0];
    oversized.value = false;
    // A MySQL definition and its directory attributes are read in sequence for each refresh.
    if (
      mysqlSourceEditor.value ||
      props.createState ||
      !ready ||
      key !== previous[0] ||
      oid !== previous[1] ||
      cid !== previous[2]
    ) {
      detail.value = undefined;
      definition.value = undefined;
    }
    detailError.value = "";
    definitionError.value = "";
    approvalRequired.value = false;
    reading.value = !props.createState && ready && (!editsSource.value || !!cid);
    if (!reading.value) return;
    const identity = request.value;
    const readDetail = () =>
      cid
        ? props.api.consoleObjectDetail(cid, identity, signal)
        : props.api.catalogObjectDetail(props.sessionId, identity, signal);
    let triggerDetail: GoProgramDetail | undefined;
    if (triggerEditor.value && cid) {
      try {
        triggerDetail = await readProgramMetadata(readDetail, signal);
        if (signal.aborted || !acceptsReadback(triggerDetail.ref)) return;
        if (
          !triggerDetail.actions.includes("definition") ||
          (mysqlTrigger.value && !triggerDetail.actions.includes("sourceEditor"))
        ) {
          detail.value = triggerDetail;
          definition.value = undefined;
          definitionError.value = t("Chen.ProgramDefinitionUnavailable");
          reading.value = false;
          return;
        }
      } catch (cause) {
        if (!signal.aborted) {
          detailError.value = chenErrorText(cause, t);
          reading.value = false;
        }
        return;
      }
    }
    try {
      const value = cid
        ? await (props.readDefinition?.(cid, signal) ?? props.api.consoleObjectDefinition(cid, request.value, signal))
        : await props.api.catalogObjectDefinition(props.sessionId, request.value, signal);
      if (signal.aborted || !acceptsReadback(value.ref)) return;
      oversized.value = value.status === "truncated";
      definition.value = value;
      if (editsSource.value && (value.status === "complete" || (mysqlSourceEditor.value && value.status === "truncated")))
        emit("definition", value);
    } catch (cause) {
      if (!signal.aborted) {
        definition.value = undefined;
        reportDefinitionError(cause);
      }
    }
    if (signal.aborted) return;
    // Console catalog reads share the same physical connection and cannot overlap.
    try {
      const value =
        triggerDetail ||
        (editsSource.value && cid ? await readProgramMetadata(readDetail, signal) : await readDetail());
      if (signal.aborted || !acceptsReadback(value.ref)) return;
      if (editsSource.value && value.properties.defaults_from_definition && definition.value?.status === "complete") {
        const positions = new Set(definition.value.default_positions || []);
        for (const param of value.parameters || []) if (positions.has(param.position)) param.has_default = true;
      }
      detail.value = value;
      if (editsSource.value) emit("detail", value);
    } catch (cause) {
      if (!signal.aborted) {
        detail.value = undefined;
        detailError.value = chenErrorText(cause, t);
      }
    } finally {
      if (!signal.aborted) reading.value = false;
    }
  },
  { immediate: true }
);
</script>

<template>
  <section
    class="flex min-h-0 flex-1 flex-col text-xs"
    :class="{ 'select-none': !canCopy }"
    @cut.capture="(event) => !canCopy && event.preventDefault()"
    @copy="
      (event) => {
        if (!canCopy) event.preventDefault();
      }
    "
  >
    <header
      class="flex min-h-(--workspace-sub-tab-height) shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-default px-3 [&>button]:shrink-0"
    >
      <UIcon
        :name="object.ref.kind === 'trigger' ? 'i-lucide-zap' : 'i-lucide-braces'"
        class="size-4 shrink-0 text-muted"
      />
      <div class="min-w-24 flex-1">
        <h2 class="truncate font-medium" :title="object.signature || object.label">
          {{ object.signature || object.label }}
        </h2>
        <p class="truncate text-muted">
          {{ [object.ref.database !== object.ref.schema && object.ref.database, object.ref.schema,
              object.ref.table, t(`Chen.ProgramKind.${object.ref.kind}`)].filter(Boolean).join(" · ") }}
        </p>
      </div>
      <UButton
        v-if="(canEdit || createState === 'draft') && section === 'definition'"
        size="xs"
        icon="i-lucide-save"
        :label="t('Common.Save')"
        :title="t('Chen.ProgramSavePreviewHint')"
        :disabled="
          !ready || !consoleId || blocking || reading || (!createState && (!dirty || stale)) || !source.draft.trim()
        "
        @click="save"
      />
      <GoProgramHelp
        v-if="mysqlSourceEditor && createState === 'draft' && section === 'definition' && !blocking"
        :label="t('Chen.Definition')"
        :text="t('Chen.ProgramDelimiter')"
      />
      <UButton
        v-if="canEdit && dirty && section === 'definition'"
        size="xs"
        variant="ghost"
        color="neutral"
        :disabled="reading"
        :label="t('Chen.Reset')"
        @click="confirmDiscard = true"
      />
      <UTooltip
        v-if="mysqlRoutine && !createState && section === 'properties' && detail"
        :text="commentDisabledReason"
        :delay-duration="150"
        :ui="{ content: 'h-auto max-w-[min(24rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
      >
        <span
          class="inline-flex shrink-0 rounded-md"
          :class="{ 'comment-disabled': commentDisabledReason }"
          :tabindex="commentDisabledReason ? 0 : undefined"
        >
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-pencil"
            class="disabled:pointer-events-none"
            :label="t('Chen.ProgramEditComment')"
            :disabled="!!commentDisabledReason"
            @click="emit('objectAction', { ...request, action: 'edit' })"
          />
        </span>
      </UTooltip>
      <UButton
        v-if="canInvoke"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-play"
        :label="t('Chen.ProgramAction.invoke')"
        :title="t('Chen.ProgramInvocationParameters')"
        :disabled="!ready || reading || blocking"
        @click="chooseInvocation"
      />
      <slot name="query-entry" />
      <UButton
        v-if="hasPanel && executionActive(query?.execution)"
        size="xs"
        variant="soft"
        color="warning"
        icon="i-lucide-square"
        :label="t('Chen.GoV1Cancel')"
        :disabled="!executionCanCancel(query?.execution, canCancel)"
        @click="emit('cancel')"
      />
      <UButton
        v-if="(canEdit || createState === 'draft') && section === 'definition'"
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-lucide-align-left"
        :aria-label="t('Chen.Format')"
        :title="t('Chen.Format')"
        @click="editor?.format()"
      />
      <GoTransactionControls
        v-if="hasPanel"
        :transaction="query?.console?.transaction"
        :disabled="!ready || blocking"
        @action="emit('transaction', $event)"
      />
      <UButton
        v-for="action in actions"
        :key="action.label"
        :label="action.label"
        :icon="action.icon"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="action.disabled"
        @click="action.onSelect"
      />
      <UButton
        v-if="!createState"
        size="xs"
        variant="ghost"
        :color="catalogChanged ? 'warning' : 'neutral'"
        icon="i-lucide-refresh-cw"
        :aria-label="t('Chen.GoV1Refresh')"
        :title="t('Chen.GoV1Refresh')"
        :disabled="!ready || (hasPanel && blocking)"
        @click="refreshCatalog"
      />
    </header>
    <div ref="split" class="grid min-h-0 flex-1" :style="{ gridTemplateRows: gridRows }">
      <div :id="primaryPaneId" class="flex min-h-0 flex-col gap-3 overflow-auto px-4 py-3">
        <p v-if="!ready" role="status" class="text-warning">{{ t("Chen.GoV1CatalogStale") }}</p>
        <p v-else-if="detailError" role="alert" class="text-error">{{ detailError }}</p>
        <p v-else-if="!createState && !detail" role="status" class="text-muted">{{ t("Chen.GoV1Loading") }}</p>
        <p v-if="stale" role="alert" class="text-warning">{{ t("Chen.ProgramDefinitionChanged") }}</p>
        <div v-if="confirmDiscard && definition?.status === 'complete'" class="flex items-center gap-2">
          {{ t("Chen.DiscardUnsavedChanges") }}
          <UButton size="xs" variant="ghost" :label="t('Common.Cancel')" @click="confirmDiscard = false" />
          <UButton
            size="xs"
            :disabled="reading"
            :label="t('Chen.Discard')"
            @click="
              emit('restore', definition);
              confirmDiscard = false;
            "
          />
        </div>
        <p
          v-if="mysqlRoutine && !createState && section === 'properties' && detail && !reading && !canEditComment"
          class="text-muted"
        >
          {{ t("Chen.ProgramMySQLRoutineCommentUnavailable") }}
        </p>
        <template
          v-if="
            !createState &&
            (detail || (!reading && mysqlDefinition?.environment)) &&
            (!editsSource || section === 'properties')
          "
        >
          <dl v-if="editsSource" class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-1.5">
            <template v-for="field in propertySummary" :key="field.label">
              <dt class="text-muted">{{ field.label }}</dt>
              <dd class="whitespace-pre-wrap break-words">{{ field.value }}</dd>
            </template>
          </dl>
          <p v-if="editsSource && definition?.status === 'restricted'" class="text-muted">
            {{ t(definitionStatusMessage('restricted')) }}
          </p>
          <table v-if="detail?.parameters?.length" class="w-full border-collapse text-left">
            <caption class="mb-2 text-left font-medium">{{ t("Chen.ProgramParameters") }}</caption>
            <thead class="border-b border-default text-muted">
              <tr>
                <th
                  v-for="key in ['Name', 'ProgramMode', 'GoV1DataType', 'Default']"
                  :key="key"
                  scope="col"
                  class="px-2 py-1 font-medium"
                >
                  {{ t(`Chen.${key}`) }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="parameter in detail.parameters" :key="parameter.position" class="border-b border-default">
                <td class="px-2 py-1">{{ parameter.name || `#${parameter.position}` }}</td>
                <td class="px-2 py-1">{{ parameter.mode }}</td>
                <td class="px-2 py-1">{{ programParameterType(parameter) }}</td>
                <td class="px-2 py-1">
                  {{ parameterDefault(parameter) }}
                </td>
              </tr>
            </tbody>
          </table>
          <component :is="editsSource ? 'details' : 'div'" v-if="Object.keys(detailProperties).length">
            <summary v-if="editsSource" class="cursor-pointer py-1 font-medium">{{ t("Chen.ProgramPropertyDetails") }}</summary>
            <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-1.5 py-2">
              <template v-for="(value, key) in detailProperties" :key="key">
                <dt class="text-muted">{{ propertyLabel(String(key)) }}</dt>
                <dd class="whitespace-pre-wrap break-words">{{ propertyValue(String(key), value) }}</dd>
              </template>
            </dl>
          </component>
          <nav v-if="detail?.related?.length" class="flex flex-wrap gap-1" :aria-label="t('Chen.ProgramRelated')">
            <UButton
              v-for="item in detail.related"
              :key="
                objectKey(
                  item.ref.kind === 'table' || item.ref.kind === 'view'
                    ? item.ref
                    : { ...item, ref: item.ref as GoProgramSummary['ref'] }
                )
              "
              size="xs"
              variant="link"
              :label="
                [
                  triggerEditor
                    ? t(item.ref.kind === 'table' ? 'Chen.Table' : `Chen.ProgramKind.${item.ref.kind}`)
                    : '',
                  item.ref.schema,
                  item.signature || item.label
                ]
                  .filter(Boolean)
                  .join(' · ')
              "
              @click="openRelated(item)"
            />
          </nav>
          <div v-if="object.ref.kind === 'function' && triggerCatalog && detail?.oid">
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-zap"
              :aria-expanded="showTriggers"
              :label="t('Chen.ProgramRelatedTriggers')"
              @click="showTriggers = !showTriggers"
            />
            <GoTriggerList
              v-if="showTriggers"
              :api="api"
              :session-id="sessionId"
              :ready="ready"
              :database="object.ref.database"
              :revision="revision"
              :function-oid="detail.oid"
              @program="emit('program', $event)"
            />
          </div>
        </template>
        <MonacoSqlEditor
          v-if="(editableDefinition || createState) && section === 'definition'"
          ref="editor"
          :read-only="!ready || !consoleId || (!!createState && (createState !== 'draft' || (mysqlSourceEditor && blocking)))"
          mode="definition"
          :visible="visible !== false"
          :online="ready"
          class="min-h-32 flex-1"
          :model-value="source.draft"
          :api="api"
          :console-id="consoleId || ''"
          :dialect="dialect"
          :can-copy="canCopy"
          :can-cancel="executionCanCancel(query?.execution, canCancel)"
          :can-paste="canPaste"
          @update:model-value="emit('draft', $event)"
          @save-definition="save"
          @cancel="emit('cancel')"
        />
        <section v-else-if="!createState && (!editsSource || section === 'definition')">
          <div class="mb-2 flex items-center gap-2">
            <h3 class="font-medium">{{ mysqlDefinition?.source || t("Chen.Definition") }}</h3>
            <GoProgramHelp
              v-if="mysqlRoutine"
              :label="t('Chen.Definition')"
              :text="t('Chen.ProgramMySQLRoutineDefinitionHelp')"
            />
            <UButton
              v-if="copyableDefinition"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-copy"
              :aria-label="t('Common.Copy')"
              :title="t('Common.Copy')"
              @click="copyDefinition"
            />
          </div>
          <div v-if="definitionError" role="alert">
            <p>{{ definitionError }}</p>
            <UButton
              v-if="approvalRequired && detail"
              variant="soft"
              :label="t('Chen.ProgramAction.readDefinition')"
              @click="emit('objectAction', { ref: detail.ref, oid: detail.oid, action: 'readDefinition' })"
            />
          </div>
          <p v-else-if="!definition && ready" role="status" class="text-muted">{{ t("Chen.GoV1Loading") }}</p>
          <template v-else-if="definition">
            <p v-if="definition.status === 'restricted' || definition.status === 'unsupported'" class="text-muted">
              {{ t(definitionStatusMessage(definition.status)) }}
            </p>
            <template v-else>
              <p v-if="mysqlTrigger" class="mb-2 text-muted">{{ t("Chen.ProgramMySQLTriggerReadOnly") }}</p>
              <template v-if="definition.status === 'truncated'">
                <template v-if="definition.next_offset !== undefined || definitionOffsets.length > 1">
                  <p class="text-warning">{{ t("Chen.ProgramPagedDefinition") }}</p>
                  <div class="my-1 flex items-center gap-2">
                    <UButton
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      icon="i-lucide-chevron-left"
                      :aria-label="t('Chen.GoV1Previous')"
                      :title="t('Chen.GoV1Previous')"
                      :disabled="definitionOffsets.length < 2"
                      @click="turnDefinitionPage(false)"
                    />
                    <span>{{ t("Chen.ProgramDefinitionPage", { page: definitionOffsets.length }) }}</span>
                    <UButton
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      icon="i-lucide-chevron-right"
                      :aria-label="t('Chen.GoV1Next')"
                      :title="t('Chen.GoV1Next')"
                      :disabled="definition.next_offset === undefined"
                      @click="turnDefinitionPage(true)"
                    />
                  </div>
                </template>
                <p v-else class="text-warning">{{ t("Chen.GoOverviewDDLTruncated") }}</p>
              </template>
              <details
                v-if="!mysqlSourceEditor && definition.environment && Object.keys(definition.environment).length"
                class="mb-2"
              >
                <summary class="cursor-pointer">{{ t("Chen.ProgramEnvironment") }}</summary>
                <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 py-2">
                  <template v-for="(value, key) in definition.environment" :key="key">
                    <dt class="text-muted">{{ key }}</dt>
                    <dd class="break-words">{{ value }}</dd>
                  </template>
                </dl>
              </details>
              <p v-if="!mysqlSourceEditor && definition.source" class="text-muted">{{ definition.source }}</p>
              <pre class="mt-1 whitespace-pre-wrap break-words rounded border border-default p-3">{{
                definition.text
              }}</pre>
            </template>
          </template>
        </section>
      </div>
      <div
        v-if="hasPanel && panel"
        role="separator"
        :aria-controls="primaryPaneId"
        aria-orientation="horizontal"
        tabindex="0"
        :aria-label="t('Chen.ResizeSqlEditorResults')"
        :aria-valuemin="20"
        :aria-valuemax="80"
        :aria-valuenow="Math.round(editorRatio)"
        :title="t('Chen.GoV1ResizeHint')"
        class="relative z-10 cursor-row-resize touch-none bg-default outline-none hover:bg-primary focus-visible:bg-primary"
        v-on="editorResize.listeners"
      >
        <span class="absolute -inset-y-1.5 inset-x-0" />
      </div>
      <section v-if="hasPanel" class="flex min-h-0 flex-col">
        <nav class="flex min-h-(--workspace-sub-tab-height) shrink-0 items-center gap-1 border-y border-default px-2">
          <UButton
            v-if="canInvoke && !createState"
            size="xs"
            color="neutral"
            :variant="panel === 'parameters' ? 'soft' : 'ghost'"
            :aria-pressed="panel === 'parameters'"
            :label="t('Chen.ProgramInvocationParameters')"
            @click="selectParameters"
          />
          <UButton
            size="xs"
            color="neutral"
            :variant="panel === 'results' ? 'soft' : 'ghost'"
            :aria-pressed="panel === 'results'"
            :label="t('Chen.GoV1Result')"
            @click="emit('panel', 'results')"
          />
          <UButton
            size="xs"
            color="neutral"
            :variant="panel === 'logs' ? 'soft' : 'ghost'"
            :aria-pressed="panel === 'logs'"
            :label="t(usesInvocationRecords ? 'Chen.RunRecords' : 'Chen.LogConsole')"
            @click="emit('panel', 'logs')"
          />
          <UButton
            v-if="panel"
            class="ml-auto"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-chevron-down"
            :aria-label="t('Chen.GoV1Collapse')"
            :title="t('Chen.GoV1Collapse')"
            @click="emit('panel', null)"
          />
        </nav>
        <GoProgramInvokePanel
          v-if="parametersOpened && detail && canInvoke && !createState"
          v-show="panel === 'parameters'"
          ref="invokePanel"
          :api="api"
          :manual="query?.console?.transaction?.manual"
          :console-id="consoleId"
          :revision="query?.console?.transaction?.revision"
          :source-text="source.draft"
          :dialect="dialect"
          :definition-version="definition?.status === 'complete' ? definition.version : undefined"
          :detail="detail"
          :draft="invokeDraft"
          :allowed="!!invokeAllowed"
          :can-paste="canPaste"
          :disabled="!ready || reading || blocking"
          @preflight-error="emit('preflightError', $event)"
          @choose="chooseInvocation"
          @draft="emit('invokeDraft', $event)"
          @invoke="(plan, request, signature, confirmed) => emit('invoke', plan, request, signature, confirmed)"
        />
        <div v-if="panel === 'results'" class="flex min-h-0 flex-1 flex-col overflow-hidden">
          <GoRunSnapshot
            v-if="record && showRecord"
            :record="record"
            :can-copy="canCopy"
            :historical="
              !!selectedRun ||
              record.consoleId !== query?.console?.id ||
              (record.revision !== undefined && record.revision !== query?.console?.transaction?.revision)
            "
            :reusable="reusable"
            :runnable="ready && !!invokeAllowed && !actionBusy"
            :live-grid="canOpenLiveGrid"
            @grid="liveGrid = record.key"
            @reuse="reuseRun()"
            @locate="reuseRun"
            @rerun="rerun"
          />
          <slot v-else name="results" />
        </div>
        <GoRunHistory v-if="panel === 'logs' && usesInvocationRecords" :records="records" :can-copy="canCopy" @select="showSnapshot" />
        <LogConsolePanel
          v-else-if="panel === 'logs'"
          embedded
          :entries="logs || []"
          @clear="emit('clearLogs')"
          @close="emit('panel', null)"
        />
      </section>
    </div>
  </section>
</template>

<style scoped>
.comment-disabled {
  cursor: not-allowed;
  background: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--app-fg) 4%, transparent) 0 4.5px,
    color-mix(in srgb, var(--app-fg) 9%, transparent) 4.5px 6px
  );
}
</style>
