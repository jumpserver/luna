<script setup lang="ts">
import type {
  ChenGoApi,
  GoProgramArgument,
  GoProgramDefinition,
  GoProgramDetail,
  GoProgramDraft,
  GoProgramIntent,
  GoProgramPlan,
  GoProgramRef,
  GoProgramRequest,
  GoSession
} from "./api";
import type { QueryContext, QueryWorkspaceTab } from "./workspace";
import { nextTick } from "vue";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { ChenGoError, programParameterType } from "./api";
import { sameProgramRef } from "./catalogIdentity";
import GoEventSchedule from "./GoEventSchedule.vue";
import GoProgramHelp from "./GoProgramHelp.vue";
import { definitionStatusMessage, isPostgresRoutine, needsRecordColumns } from "./programActions";
import { mysqlRoutineTemplate, postgresRoutineTemplate, quoteIdentifier } from "./workspace";

const props = defineProps<{
  session: GoSession;
  api: ChenGoApi;
  intent: GoProgramIntent;
  restored?: GoProgramDraft;
  sourceBaseline?: GoProgramDefinition;
  sourceCreate?: boolean;
  commentOnly?: boolean;
  queries: QueryWorkspaceTab[];
  queryLocked: (query: QueryWorkspaceTab, action: GoProgramIntent["action"]) => boolean;
  createConsole: (context: QueryContext) => Promise<QueryWorkspaceTab | undefined>;
  applyPlan: (
    query: QueryWorkspaceTab,
    plan: GoProgramPlan & { renameTo?: string },
    consoleId: string,
    draft?: GoProgramDraft
  ) => boolean;
}>();
const emit = defineEmits<{ close: []; locateDraft: []; reopen: [draft: GoProgramDraft] }>();
const { t } = useI18n();
const { action, ref: target } = props.intent;
const functionComment = props.commentOnly && props.session.dialect === "mysql" && target.kind === "function";
const name = ref(target.name);
const table = ref(target.table || "");
const resolvedOid = ref(props.intent.oid);
const reloadBaseline = ref(0);
const baselineChanged = ref(false);
const conflict = ref<GoProgramRef>();
const conflictLabel = computed(() => {
  const found = conflict.value;
  if (!found) return "";
  const quote = (id: string) => quoteIdentifier(id, props.session.dialect);
  const name = [found.schema, found.table, found.name]
    .filter((id): id is string => !!id)
    .map(quote)
    .join(".");
  if (!isPostgresRoutine(props.session.dialect, found.kind)) return name;
  const args = (found.input_types || []).map((type) => [quote(type.schema), quote(type.name)].join("."));
  return `${name}(${args.join(", ")})`;
});
const triggerFunction = ref("");
const triggerSchema = ref(target.schema);
const mysqlFamily = ["mysql", "mariadb", "oceanbase-mysql"].includes(props.session.dialect);
const state = ref(mysqlFamily ? "DISABLE" : "O");
const definition = ref(props.restored?.definition || "");
const detail = ref<GoProgramDetail>();
const original = ref<GoProgramDefinition>();
const comment = ref(props.restored?.comment ?? "");
const originalComment = computed(() => String(detail.value?.properties.routine_comment ?? ""));
const args = ref<GoProgramArgument[]>([]);
const allowTriggerReorder = ref(false);
const resultColumns = ref<NonNullable<GoProgramRequest["result_columns"]>>([]);
const anonymousRecord = computed(() => props.session.dialect === "postgresql" && needsRecordColumns(detail.value));
const inputs = computed(() =>
  (detail.value?.parameters || []).filter((p) => ["IN", "INOUT", "VARIADIC"].includes(p.mode))
);
const outputs = computed(() => (detail.value?.parameters || []).filter((p) => ["OUT", "TABLE"].includes(p.mode)));
const currentRef = computed(() =>
  action === "create"
    ? {
        ...target,
        name: name.value,
        ...(target.kind === "trigger" ? { table: table.value } : {})
      }
    : target
);
const boundConsole = props.intent.consoleId || props.restored?.consoleId;
const previewDrop = action === "drop" && !!boundConsole;
const candidates = computed(() =>
  props.queries
    .filter(
      (q) =>
        q.kind !== "preview" &&
        !q.pinnedSource &&
        q.console?.database === target.database &&
        q.console.state === "ready" &&
        (!boundConsole || q.console.id === boundConsole)
    )
    .map((q) => ({
      label: `${q.title} · ${q.console?.schema || target.database}`,
      value: q.id,
      disabled: props.queryLocked(q, action)
    }))
);
const availableConsoles = candidates.value.filter((item) => !item.disabled);
const selected = ref(availableConsoles.length === 1 ? availableConsoles[0]!.value : "");
const query = computed(() =>
  props.queries.find(
    (q) =>
      (boundConsole ? q.console?.id === boundConsole : q.id === selected.value) &&
      candidates.value.some((item) => item.value === q.id)
  )
);
const busy = ref(false);
const loading = ref(false);
const error = ref("");
const canLocateDraft = computed(
  () => error.value && !props.commentOnly && (props.sourceCreate || (props.sourceBaseline && action === "edit"))
);
const preview = ref<GoProgramPlan & { renameTo?: string }>();
const dirty = ref(
  props.restored?.comment !== undefined ||
    (!props.sourceBaseline && !props.sourceCreate && !!props.restored?.definition)
);
const unsaved = computed(() => (props.commentOnly ? comment.value !== originalComment.value : dirty.value));
const discard = ref(false);
const inlineDiscard = computed(() => functionComment && discard.value);
const commentInput = ref<{ textareaRef?: HTMLTextAreaElement }>();
const cancelButton = ref<{ $el: HTMLButtonElement }>();
const keepEditingButton = ref<{ $el: HTMLButtonElement }>();
let previousFocus: HTMLElement | null = null;
const confirmCommit = ref(false);
const ready = computed(
  () =>
    props.session.state === "ready" &&
    query.value?.console?.state === "ready" &&
    !props.queryLocked(query.value, action)
);
const commentNeedsAuto = computed(
  () =>
    props.commentOnly &&
    (query.value?.console?.transaction?.manual || query.value?.console?.transaction?.state !== "idle")
);
const commentError = computed(() => {
  if (!props.commentOnly || comment.value === originalComment.value) return;
  if (comment.value === "")
    return target.kind === "function"
      ? "Chen.Errors.mysql_function_comment_clear_unsupported"
      : "Chen.Errors.mysql_procedure_comment_clear_unsupported";
  if (new TextEncoder().encode(comment.value).length > 65535) return "Chen.Errors.mysql_routine_comment_too_long";
  // The MySQL 8.4 routine dictionary cannot preserve supplementary characters in comments.
  if (/[\u{10000}-\u{10FFFF}]/u.test(comment.value)) return "Chen.Errors.mysql_routine_comment_encoding";
});
const targetPath = computed(() => {
  const singleDatabase =
    props.session.dialect === "mysql" &&
    target.database === target.schema &&
    (target.kind === "trigger" ||
      (boundConsole && action !== "create" && ["procedure", "function"].includes(target.kind)));
  return [
    target.database,
    singleDatabase ? undefined : target.schema,
    target.table,
    props.sourceCreate ? preview.value?.ref.name : target.name
  ]
    .filter(Boolean)
    .join(" / ");
});
const endsAt = ref(false);
const dialogTitle = computed(() => {
  if (functionComment) return t("Chen.ProgramEditComment");
  const operation = props.commentOnly
    ? t("Chen.ProgramEditComment")
    : props.sourceBaseline || props.sourceCreate
      ? t("Common.Save")
      : t(`Chen.ProgramAction.${action}`);
  const title = preview.value ? t("Chen.SqlPreview") : operation;
  const objectName = preview.value?.ref.name || target.name;
  return [title, t(`Chen.ProgramKind.${target.kind}`), objectName].filter(Boolean).join(" · ");
});
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const request = computed<GoProgramRequest>(() => ({
  action,
  ref: currentRef.value,
  oid: resolvedOid.value,
  ...(props.intent.cursor ? { cursor: props.intent.cursor } : {}),
  ...(anonymousRecord.value && resultColumns.value.length ? { result_columns: resultColumns.value } : {}),
  ...(props.commentOnly
    ? { comment: comment.value }
    : action === "create" || action === "edit"
      ? { definition: definition.value }
      : {}),
  ...(action === "edit" ? { baseline: props.sourceBaseline?.version ?? original.value?.version } : {}),
  ...(action === "drop" && props.intent.baseline ? { baseline: props.intent.baseline } : {}),
  ...(action === "edit" && detail.value?.properties.trigger_order_requires_choice && allowTriggerReorder.value
    ? { confirm_trigger_reorder: true }
    : {}),
  ...(action === "invoke"
    ? {
        arguments: args.value.map((a) => ({
          mode: a.mode,
          ...(a.mode === "value" ? { value: a.value ?? "" } : {}),
          ...(a.mode !== "default" && a.actual_type ? { actual_type: a.actual_type } : {})
        }))
      }
    : {}),
  ...(action === "setState" ? { state: state.value } : {}),
  ...(action === "rename" ? { new_name: name.value } : {})
}));
// Read the current state so the choice starts on a real change and a no-op cannot be previewed.
const currentState = computed(() => {
  const properties = detail.value?.properties;
  if (action !== "setState" || !properties) return;
  if (mysqlFamily)
    return properties.status === "ENABLED" ? "ENABLE" : properties.status === "DISABLED" ? "DISABLE" : undefined;
  return typeof properties.state === "string" ? properties.state : undefined;
});
const states = computed(() =>
  mysqlFamily
    ? ["ENABLE", "DISABLE"]
    : ["O", "D", "R", "A"].map((value) => ({ value, label: t(`Chen.ProgramTriggerState.${value}`) }))
);
const template = computed(() => {
  if (action !== "create") return "";
  const quote = (identifier: string) => quoteIdentifier(identifier, props.session.dialect);
  const qualified = (schema: string, identifier: string) => `${quote(schema)}.${quote(identifier)}`;
  const object = qualified(target.schema, name.value);
  if (mysqlFamily) {
    switch (target.kind) {
      case "procedure":
      case "function":
        return mysqlRoutineTemplate(target.kind, target.schema, name.value);
      case "trigger":
        return `CREATE TRIGGER ${object} BEFORE INSERT ON ${qualified(target.schema, table.value)}
FOR EACH ROW
BEGIN

END;`;
      case "event":
        return `CREATE EVENT ${object}
ON SCHEDULE AT CURRENT_TIMESTAMP + INTERVAL 1 DAY
DO
BEGIN

END;`;
    }
  }
  if (props.session.dialect !== "postgresql") return "";
  switch (target.kind) {
    case "function":
    case "procedure":
      return postgresRoutineTemplate(target.kind, target.schema, name.value);
    case "trigger":
      return `CREATE TRIGGER ${quote(name.value)} BEFORE INSERT ON ${qualified(target.schema, table.value)}\nFOR EACH ROW EXECUTE PROCEDURE ${qualified(triggerSchema.value, triggerFunction.value)}();`;
    default:
      return "";
  }
});
watch(
  template,
  (next, prior) => {
    if (!definition.value || definition.value === prior) definition.value = next;
  },
  { immediate: true, flush: "sync" }
);
const valid = computed(
  () =>
    ready.value &&
    !inlineDiscard.value &&
    !busy.value &&
    !loading.value &&
    !baselineChanged.value &&
    (props.sourceCreate || !!currentRef.value.name) &&
    (action !== "rename" || (!!name.value && name.value !== target.name)) &&
    (action !== "setState" || state.value !== currentState.value) &&
    (action !== "invoke" || !!detail.value) &&
    (action !== "edit" || (original.value?.status === "complete" && !!original.value.version)) &&
    (props.commentOnly
      ? !commentNeedsAuto.value &&
        !commentError.value &&
        detail.value?.actions.includes("editComment") &&
        comment.value !== originalComment.value
      : !["create", "edit"].includes(action) || !!definition.value.trim())
);
let generation = 0;
watch(
  [request, () => query.value?.console?.id, () => query.value?.console?.transaction?.revision],
  () => {
    generation++;
    conflict.value = undefined;
    preview.value = undefined;
    confirmCommit.value = false;
  },
  { deep: true, flush: "sync" }
);
watch(
  [() => query.value?.console?.id, reloadBaseline],
  async ([consoleId, reload], _, cleanup) => {
    const cancel = new AbortController();
    cleanup(() => cancel.abort());
    detail.value = undefined;
    original.value = undefined;
    baselineChanged.value = false;
    allowTriggerReorder.value = false;
    const identity = { ref: target, oid: reload ? undefined : props.intent.oid };
    resolvedOid.value = identity.oid;
    error.value = "";
    loading.value = false;
    if ((props.sourceCreate || previewDrop) && consoleId) {
      await prepare();
      return;
    }
    if (!consoleId || !["edit", "invoke", "setState"].includes(action)) return;
    loading.value = true;
    try {
      if (
        props.commentOnly ||
        action === "invoke" ||
        (mysqlFamily && target.kind === "event") ||
        (action === "setState" && !mysqlFamily && target.kind === "trigger") ||
        (action === "edit" && mysqlFamily && target.kind === "trigger")
      ) {
        const result = await props.api.consoleObjectDetail(consoleId, identity, cancel.signal);
        if (cancel.signal.aborted) return;
        if (
          action === "invoke" &&
          result.properties.defaults_from_definition &&
          result.actions.includes("definition")
        ) {
          try {
            const source = await props.api.consoleObjectDefinition(consoleId, identity, cancel.signal);
            if (cancel.signal.aborted) return;
            if (source.status === "complete" && source.default_positions) {
              for (const p of result.parameters || []) {
                if (source.default_positions.includes(p.position)) p.has_default = true;
              }
            }
          } catch {
            // Accounts may still call a procedure with explicit arguments when its source is restricted.
            if (cancel.signal.aborted) return;
          }
        }
        if (props.commentOnly && (!sameProgramRef(result.ref, target) || !result.actions.includes("editComment"))) {
          error.value = t(
            sameProgramRef(result.ref, target)
              ? "Chen.ProgramMySQLRoutineCommentUnavailable"
              : "Chen.ProgramDefinitionChanged"
          );
          return;
        }
        detail.value = result;
        if (props.commentOnly && props.restored?.comment === undefined && !dirty.value)
          comment.value = originalComment.value;
        if (action === "setState")
          state.value = mysqlFamily
            ? result.properties.status === "ENABLED"
              ? "DISABLE"
              : "ENABLE"
            : result.properties.state === "O"
              ? "D"
              : "O";
        if (action === "invoke")
          args.value = inputs.value.map((p) => ({
            mode: p.has_default ? "default" : "value",
            value: "",
            ...(p.type_kind === "p" ? { actual_type: { schema: "pg_catalog", name: "" } } : {})
          }));
      }
      if (action === "edit") {
        const result = await props.api.consoleObjectDefinition(consoleId, identity, cancel.signal);
        if (cancel.signal.aborted) return;
        if (props.commentOnly && !sameProgramRef(result.ref, target)) {
          error.value = t("Chen.ProgramDefinitionChanged");
          return;
        }
        resolvedOid.value = result.oid;
        original.value = result;
        if (
          props.sourceBaseline &&
          (result.version !== props.sourceBaseline.version || result.oid !== props.sourceBaseline.oid)
        ) {
          baselineChanged.value = true;
          error.value = t("Chen.ProgramDefinitionChanged");
        } else if (!props.commentOnly && result.status === "complete" && !dirty.value && !props.sourceBaseline)
          definition.value = result.text || "";
        else if (result.status !== "complete") error.value = t(definitionStatusMessage(result.status));
      }
    } catch (cause) {
      if (!cancel.signal.aborted) {
        error.value = chenErrorText(cause, t);
        baselineChanged.value =
          action === "edit" &&
          cause instanceof ChenGoError &&
          ["catalog_not_found", "catalog_object_changed"].includes(cause.code) &&
          !props.restored?.currentStatus;
      }
    } finally {
      if (!cancel.signal.aborted) {
        loading.value = false;
        if (props.sourceBaseline && !props.commentOnly && !error.value) await prepare();
      }
    }
  },
  { immediate: true }
);
async function addConsole() {
  if (boundConsole) return;
  busy.value = true;
  try {
    const q = await props.createConsole({ database: target.database, schema: target.schema });
    if (q?.console) selected.value = q.id;
    else error.value = q?.error || t("Chen.GoV1ConnectionLost");
  } finally {
    busy.value = false;
  }
}
async function prepare() {
  const consoleId = query.value?.console?.id;
  if (!valid.value || !consoleId) return;
  const current = ++generation;
  busy.value = true;
  error.value = "";
  try {
    const body = request.value;
    const plan = await props.api.previewProgram(consoleId, body);
    if (current !== generation) return;
    if (
      boundConsole &&
      (action === "drop" ||
        props.commentOnly ||
        (props.session.dialect === "mysql" && target.kind === "trigger" && target.table))
    ) {
      const expected = props.sourceCreate ? { ...target, name: plan.ref.name } : currentRef.value;
      if (
        plan.action !== action ||
        !plan.ref.name ||
        !sameProgramRef(expected, plan.ref) ||
        (props.commentOnly && (plan.steps.length !== 1 || !!plan.recovery))
      ) {
        error.value = t("Chen.ProgramDefinitionChanged");
        return;
      }
    }
    preview.value = action === "rename" && props.session.dialect === "postgresql"
      ? { ...plan, renameTo: body.new_name }
      : plan;
    clearTimeout(expiryTimer);
    endsAt.value = Date.parse(plan.expires_at) <= Date.now();
    expiryTimer = setTimeout(
      () => {
        endsAt.value = true;
      },
      Math.max(0, Date.parse(plan.expires_at) - Date.now())
    );
  } catch (cause) {
    if (current === generation) {
      error.value = chenErrorText(cause, t);
      if (cause instanceof ChenGoError && (cause.code === "object_changed" || cause.code === "object_already_exists")) {
        if (action === "edit") baselineChanged.value = true;
        const found = cause.conflictRef;
        const requested = currentRef.value;
        if (
          action === "create" &&
          props.sourceCreate &&
          props.session.dialect === "mysql" &&
          requested.kind === "trigger" &&
          found?.kind === "trigger" &&
          found.database === requested.database &&
          found.schema === requested.schema &&
          found.name &&
          found.table
        ) {
          const qualify = (id: string) => [found.schema, id].map((part) => quoteIdentifier(part, "mysql")).join(".");
          error.value += `\n${t("Chen.ProgramMySQLTriggerNameConflict", {
            trigger: qualify(found.name),
            table: qualify(found.table)
          })}`;
        } else if (
          action === "create" &&
          found?.kind === requested.kind &&
          found.database === requested.database &&
          found.schema === requested.schema &&
          found.name &&
          (found.name === requested.name || (props.sourceCreate && !requested.name)) &&
          found.table === requested.table
        ) {
          conflict.value = found;
          if (isPostgresRoutine(props.session.dialect, found.kind)) {
            error.value = t(found.kind === "function" ? "Chen.ProgramFunctionExists" : "Chen.ProgramProcedureExists", {
              object: conflictLabel.value
            });
          }
        }
      }
    }
  } finally {
    busy.value = false;
  }
}
function editConflict() {
  const found = conflict.value;
  const consoleId = query.value?.console?.id;
  if (!found || !consoleId) return;
  const pgRoutine = isPostgresRoutine(props.session.dialect, found.kind);
  // The native parser verifies the complete qualified target and input signature before replacement.
  const sql = pgRoutine
    ? definition.value.replace(/^(\s*)CREATE(?=\s+(?:FUNCTION|PROCEDURE)\b)/i, "$1CREATE OR REPLACE")
    : definition.value;
  emit("reopen", { intent: { action: "edit", ref: found, consoleId }, consoleId, definition: sql });
}
function apply() {
  if (
    !valid.value ||
    !preview.value ||
    !query.value?.console ||
    endsAt.value ||
    (preview.value.requires_implicit_commit && !confirmCommit.value)
  )
    return;
  const draft =
    action === "edit" || action === "create"
      ? {
          intent: { action, ref: currentRef.value, oid: resolvedOid.value },
          consoleId: query.value.console.id,
          ...(props.commentOnly ? { comment: comment.value } : {}),
          definition: action === "create" || definition.value !== original.value?.text ? definition.value : "",
          // Store only operation names. Recovery of server-sourced SQL checks the current grant on the owning console.
          stepCommands: preview.value.steps.map(
            (step) =>
              step.sql
                .trimStart()
                .match(/^[a-z]+/i)?.[0]
                .toUpperCase() || ""
          ),
          requiresRecovery: !!preview.value.recovery || !!props.restored?.recoveryExecutionId,
          recoveryExecutionId: preview.value.recovery ? undefined : props.restored?.recoveryExecutionId
        }
      : undefined;
  if (props.applyPlan(query.value, preview.value, query.value.console.id, draft)) emit("close");
}
function recreateOriginal() {
  const saved = props.restored;
  if (!saved?.original?.text || saved.original.status !== "complete" || !query.value?.console) return;
  emit("reopen", {
    intent: { action: "create", ref: target },
    consoleId: query.value.console.id,
    recoveryExecutionId: saved.recoveryExecutionId,
    definition: saved.original.text
  });
}
function close() {
  if (inlineDiscard.value) return resumeComment();
  if (discard.value) return;
  if (!unsaved.value) return emit("close");
  if (functionComment) {
    discard.value = true;
    void nextTick(() => keepEditingButton.value?.$el.focus());
    return;
  }
  previousFocus =
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  discard.value = true;
}
function resumeComment() {
  discard.value = false;
  void nextTick(() => commentInput.value?.textareaRef?.focus());
}
function focusKeepEditing(event: Event) {
  event.preventDefault();
  keepEditingButton.value?.$el.focus();
}
function restoreFocus(event: Event) {
  event.preventDefault();
  if (previousFocus?.isConnected && previousFocus !== document.body) previousFocus.focus();
  else cancelButton.value?.$el.focus();
}
onBeforeUnmount(() => {
  generation++;
  clearTimeout(expiryTimer);
});
defineExpose({ dirty: unsaved });
</script>

<template>
  <UModal
    :open="true"
    :dismissible="!discard || functionComment"
    :title="dialogTitle"
    :description="functionComment ? [target.schema || target.database, target.name].join('.') : undefined"
    :ui="functionComment ? {
      overlay: 'z-50',
      content: 'z-50 max-w-2xl',
      wrapper: 'flex flex-wrap items-baseline gap-x-3',
      description: 'mt-0 font-ui-mono wrap-anywhere'
    } : { content: 'max-w-3xl' }"
    @update:open="(open: boolean) => !open && close()"
  >
    <template #body>
      <div
        class="space-y-3 text-sm"
        :inert="inlineDiscard"
        @input="dirty = true"
        @paste.capture="(event) => !session.permissions.can_paste && event.preventDefault()"
        @copy.capture="(event) => !session.permissions.can_copy && event.preventDefault()"
        @cut.capture="(event) => !session.permissions.can_copy && event.preventDefault()"
      >
        <p v-if="!functionComment" class="break-all font-mono">{{ targetPath }}</p>
        <UFormField v-if="!boundConsole" :label="t('Chen.Console')">
          <div class="flex gap-2">
            <USelect
              v-model="selected"
              class="min-w-0 flex-1"
              :items="candidates"
              :placeholder="t('Chen.ProgramChooseConsole')"
              :disabled="busy"
            />
            <UButton
              icon="i-lucide-plus"
              variant="soft"
              :label="t('Chen.GoV1NewConnection')"
              :disabled="busy"
              @click="addConsole"
            />
          </div>
        </UFormField>
        <UFormField v-if="!sourceCreate && (action === 'create' || action === 'rename')" :label="t('Chen.Name')">
          <UInput v-model="name" class="w-full" />
        </UFormField>
        <template v-if="!sourceCreate && action === 'create' && target.kind === 'trigger'">
          <UFormField :label="t('Chen.TableName')"><UInput v-model="table" :disabled="!!target.table" /></UFormField>
          <div v-if="!mysqlFamily" class="flex gap-2">
            <UFormField :label="t('Chen.GoV1Schema')"><UInput v-model="triggerSchema" /></UFormField>
            <UFormField :label="t('Chen.ProgramKind.function')"><UInput v-model="triggerFunction" /></UFormField>
          </div>
        </template>
        <p v-if="restored?.currentStatus === 'absent_or_hidden'" role="status" class="text-warning">
          {{ t("Chen.ProgramMissing") }}
        </p>
        <dl v-if="restored?.environment" class="grid grid-cols-[max-content_1fr] gap-x-3">
          <template v-for="(value, key) in restored.environment" :key="key">
            <dt>{{ key }}</dt>
            <dd>{{ value }}</dd>
          </template>
        </dl>
        <details v-if="restored?.original?.text && restored.original.text !== original?.text">
          <summary>{{ t("Chen.ProgramSavedOriginal") }}</summary>
          <pre class="max-h-40 overflow-auto">{{ restored.original.text }}</pre>
        </details>
        <details
          v-if="!commentOnly && !sourceBaseline && action === 'edit' && original?.status === 'complete'"
          :open="!!reloadBaseline || !!restored"
        >
          <summary>{{ t("Chen.ProgramOriginal") }}</summary>
          <pre class="max-h-40 overflow-auto">{{ original.text }}</pre>
        </details>
        <div v-if="action === 'edit' && detail?.properties.trigger_order_requires_choice" class="space-y-1">
          <p class="text-warning">{{ t("Chen.ProgramTriggerOrder") }}</p>
          <UCheckbox
            v-model="allowTriggerReorder"
            :label="t('Chen.ProgramTriggerReorder')"
            @update:model-value="dirty = true"
          />
        </div>
        <GoEventSchedule
          v-if="
            mysqlFamily &&
            target.kind === 'event' &&
            (action === 'create' || (action === 'edit' && detail && original?.status === 'complete'))
          "
          :key="query?.console?.id"
          :target="currentRef"
          :dialect="session.dialect"
          :detail="detail"
          :edit="action === 'edit'"
          @definition="
            (sql) => {
              definition = sql;
              dirty = true;
            }
          "
        />
        <UButton
          v-if="
            !commentOnly &&
            mysqlFamily &&
            action === 'edit' &&
            restored?.original?.status === 'complete' &&
            restored.original.text
          "
          size="xs"
          variant="soft"
          :label="t('Chen.ProgramRestoreCreate')"
          @click="recreateOriginal"
        />
        <UFormField v-if="commentOnly" :label="t('Chen.ProgramProperty.routine_comment')">
          <UTextarea
            ref="commentInput"
            v-model="comment"
            class="w-full"
            :disabled="
              loading || commentNeedsAuto || !detail?.actions.includes('editComment') || original?.status !== 'complete'
            "
          />
        </UFormField>
        <p v-if="commentNeedsAuto" class="text-warning" role="status">
          {{
            t(
              target.kind === "function"
                ? "Chen.Errors.mysql_function_edit_requires_auto"
                : "Chen.Errors.mysql_procedure_edit_requires_auto"
            )
          }}
        </p>
        <p v-if="commentError" class="text-warning" role="status">{{ t(commentError) }}</p>
        <UFormField
          v-if="!commentOnly && !sourceCreate && !sourceBaseline && (action === 'create' || action === 'edit')"
          :label="t('Chen.Definition')"
        >
          <template v-if="mysqlFamily && (action === 'create' || original?.status === 'complete')" #hint>
            <GoProgramHelp :label="t('Chen.Definition')" :text="t('Chen.ProgramDelimiter')" />
          </template>
          <UTextarea
            v-if="
              action === 'create' || original?.status === 'complete' || restored?.currentStatus === 'absent_or_hidden'
            "
            v-model="definition"
            class="w-full font-mono"
            :rows="9"
            spellcheck="false"
            :disabled="loading || (action === 'edit' && original?.status !== 'complete')"
          />
        </UFormField>
        <template v-if="action === 'invoke'">
          <p v-if="target.kind === 'function' && detail?.properties.return_type">
            {{ t("Chen.ProgramProperty.return_type") }} · {{ detail.properties.return_type }}
          </p>
          <ul v-if="outputs.length" :aria-label="t('Chen.ProgramResult.output_parameters')" class="space-y-1">
            <li v-for="p in outputs" :key="p.position">
              {{ p.name || `$${p.position}` }} · {{ p.mode }} · {{ programParameterType(p) }}
            </li>
          </ul>
          <UFormField
            v-for="(p, i) in inputs"
            :key="p.position"
            :label="`${p.name || `$${p.position}`} · ${p.mode} · ${programParameterType(p)}`"
          >
            <div v-if="args[i]" class="flex gap-2">
              <USelect
                v-model="args[i]!.mode"
                :items="[
                  { value: 'value', label: t('Chen.Value') },
                  { value: 'null', label: 'NULL' },
                  ...(p.has_default ? [{ value: 'default', label: 'DEFAULT' }] : [])
                ]"
                @update:model-value="dirty = true"
              />
              <UInput
                v-if="args[i]!.mode === 'value'"
                v-model="args[i]!.value"
                class="flex-1"
                :aria-label="p.name || `$${p.position}`"
              />
            </div>
            <div v-if="args[i]?.actual_type && args[i]?.mode !== 'default'" class="mt-1 flex gap-2">
              <UInput v-model="args[i]!.actual_type!.schema" :aria-label="t('Chen.GoV1Schema')" />
              <UInput
                v-model="args[i]!.actual_type!.name"
                :placeholder="t('Chen.GoV1DataType')"
                :aria-label="t('Chen.GoV1DataType')"
              />
            </div>
          </UFormField>
        </template>
        <div v-if="anonymousRecord" class="space-y-2">
          <UButton
            variant="soft"
            size="xs"
            icon="i-lucide-plus"
            :label="t('Chen.ProgramRecordColumn')"
            :disabled="resultColumns.length >= 100"
            @click="
              resultColumns.push({ name: '', type: { schema: 'pg_catalog', name: '' } });
              dirty = true;
            "
          />
          <div v-for="(col, index) in resultColumns" :key="index" class="flex gap-2">
            <UInput v-model="col.name" :placeholder="t('Chen.ColumnName')" :aria-label="t('Chen.ColumnName')" />
            <UInput v-model="col.type.schema" :aria-label="t('Chen.Schema')" />
            <UInput v-model="col.type.name" :placeholder="t('Chen.Type')" :aria-label="t('Chen.Type')" />
            <UButton
              icon="i-lucide-x"
              variant="ghost"
              :aria-label="t('Chen.Delete')"
              @click="resultColumns.splice(index, 1)"
            />
          </div>
        </div>
        <UFormField v-if="action === 'setState'" :label="t('Chen.Status')">
          <USelect v-model="state" :items="states" @update:model-value="dirty = true" />
        </UFormField>
        <p v-if="loading">{{ t("Chen.GoV1Loading") }}</p>
        <p v-if="error" class="whitespace-pre-wrap text-error" role="alert">{{ error }}</p>
        <UButton
          v-if="baselineChanged && !sourceBaseline"
          size="xs"
          variant="soft"
          :disabled="busy || loading"
          :label="t('Chen.ProgramReloadDraft')"
          @click="
            dirty = true;
            reloadBaseline++;
          "
        />
        <UButton
          v-if="conflict && !sourceCreate"
          size="xs"
          variant="soft"
          :disabled="busy || loading"
          :label="t('Chen.ProgramEditExisting', { object: conflictLabel })"
          @click="editConflict"
        />
        <section v-if="preview" class="space-y-2">
          <div class="flex flex-wrap items-center gap-2 text-muted">
            <h3 v-if="functionComment" class="mr-auto font-medium text-highlighted">{{ t("Chen.SqlPreview") }}</h3>
            <span class="wrap-anywhere" :class="{ 'text-xs': functionComment }">
              {{ t(preview.manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}<template v-if="!functionComment"> · {{ preview.ref.database }}</template>
            </span>
            <GoProgramHelp
              v-if="action === 'invoke'"
              :label="t('RightPanel.ActionPerm')"
              :text="t('Chen.ProgramInvokeScope')"
            />
          </div>
          <p v-if="action === 'invoke' && preview.execution_user">
            {{ t("Chen.ProgramExecutionUser", { user: preview.execution_user }) }}
          </p>
          <UCheckbox
            v-if="preview.requires_implicit_commit"
            v-model="confirmCommit"
            :label="t('Chen.Transaction.ImplicitDescription')"
          />
          <p v-if="mysqlFamily && action === 'edit' && preview.steps.length > 1" class="text-warning">
            {{ t("Chen.ProgramRebuildImpact") }}
          </p>
          <div class="max-h-[50vh] overflow-auto rounded bg-elevated p-3 text-xs">
            <pre v-if="preview.steps.length === 1" class="whitespace-pre-wrap wrap-anywhere font-ui-mono">{{
              preview.steps[0]?.sql
            }}</pre>
            <ol v-else class="list-decimal space-y-2 pl-5">
              <li v-for="(step, index) in preview.steps" :key="index">
                <pre class="whitespace-pre-wrap wrap-anywhere font-ui-mono">{{ step.sql }}</pre>
              </li>
            </ol>
          </div>
          <p v-if="endsAt" class="text-warning">{{ t("Chen.ProgramExpired") }}</p>
        </section>
      </div>
    </template>
    <template #footer>
      <div v-if="inlineDiscard" class="flex w-full flex-wrap items-center justify-end gap-2">
        <p role="alert" class="mr-auto flex items-center gap-2 text-sm font-medium text-highlighted">
          <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-warning" />
          {{ t("Chen.DiscardUnsavedChanges") }}
        </p>
        <UButton ref="keepEditingButton" color="neutral" variant="soft" :label="t('Chen.GoSchemaCloseKeepEditing')" @click="resumeComment" />
        <UButton color="error" :label="t('Chen.Discard')" @click="emit('close')" />
      </div>
      <div v-else class="flex w-full flex-wrap items-center justify-end gap-2">
        <UButton ref="cancelButton" color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="close" />
        <UButton
          v-if="(!functionComment && !sourceBaseline && !sourceCreate && !previewDrop) || !preview || endsAt"
          :color="functionComment ? 'primary' : 'neutral'"
          :variant="functionComment ? 'solid' : 'ghost'"
          :label="t('Chen.SqlPreview')"
          :loading="busy"
          :disabled="!valid"
          @click="prepare"
        />
        <UButton
          v-if="canLocateDraft"
          :disabled="busy || loading"
          :label="t('Chen.ProgramLocateDraft')"
          @click="emit('locateDraft')"
        />
        <UButton
          v-else-if="!functionComment || (preview && !endsAt)"
          :color="action === 'drop' ? 'error' : 'primary'"
          :label="
            action === 'drop'
              ? t('Chen.ProgramAction.drop')
              : action === 'create' || action === 'edit' || action === 'rename' || action === 'setState'
                ? t('Chen.ApplyChanges')
                : action === 'invoke'
                  ? t('Chen.ProgramExecute')
                  : t(`Chen.ProgramAction.${action}`)
          "
          :disabled="!valid || !preview || endsAt || (preview.requires_implicit_commit && !confirmCommit)"
          @click="apply"
        />
      </div>
    </template>
  </UModal>
  <ChenWorkspaceModal
    v-if="!functionComment"
    v-model:open="discard"
    portal
    :title="t('Chen.DiscardUnsavedChanges')"
    :content="{
      onOpenAutoFocus: focusKeepEditing,
      onCloseAutoFocus: restoreFocus,
      onEscapeKeyDown: (event: KeyboardEvent) => event.stopPropagation()
    }"
  >
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          ref="keepEditingButton"
          color="neutral"
          variant="ghost"
          :label="t('Chen.GoSchemaCloseKeepEditing')"
          @click="discard = false"
        />
        <UButton color="error" :label="t('Chen.Discard')" @click="emit('close')" />
      </div>
    </template>
  </ChenWorkspaceModal>
</template>
