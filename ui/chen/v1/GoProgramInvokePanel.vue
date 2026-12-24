<script setup lang="ts">
import type { ChenGoApi, GoProgramArgument, GoProgramDetail, GoProgramPlan, GoProgramRequest } from "./api";
import type { ProgramInvokeDraft } from "./programInvocation";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { chenErrorText } from "~/chen/utils/errorMessages";
import { programParameterType } from "./api";
import { sameProgramRef } from "./catalogIdentity";
import { needsRecordColumns } from "./programActions";
import {
  invocationInputs,
  invocationSQL,
  missingInvocationValue,
  newInvokeDraft,
  programInvocationSignature,
  programInvokeRequest
} from "./programInvocation";

const props = defineProps<{
  api: ChenGoApi;
  consoleId?: string;
  dialect: string;
  manual?: boolean;
  revision?: number;
  definitionVersion?: string;
  sourceText: string;
  detail: GoProgramDetail;
  draft?: ProgramInvokeDraft | null;
  allowed: boolean;
  disabled: boolean;
  canPaste: boolean;
  compact?: boolean;
}>();
const emit = defineEmits<{
  draft: [value: ProgramInvokeDraft];
  choose: [];
  preflightError: [cause: unknown];
  invoke: [plan: GoProgramPlan, request: GoProgramRequest, signature: string, confirmImplicit: boolean];
}>();
const { t } = useI18n();
const signature = computed(() => programInvocationSignature(props.detail));
const inputs = computed(() => invocationInputs(props.detail));
const outputs = computed(() => (props.detail.parameters || []).filter((p) => ["OUT", "INOUT", "TABLE"].includes(p.mode)));
const columnsRequired = computed(() => needsRecordColumns(props.detail));
const signatureChanged = ref(false);
watch(
  signature,
  (value) => {
    if (props.draft?.signature === value) return;
    signatureChanged.value = !!props.draft;
    emit("draft", newInvokeDraft(props.detail, props.dialect));
  },
  { immediate: true }
);
const request = computed(
  () =>
    props.draft &&
    programInvokeRequest(props.detail, props.draft, props.dialect === "mysql" ? props.definitionVersion : undefined)
);
const showSQL = ref(false);
const logicalSQL = computed(() => props.draft ? invocationSQL(props.detail, props.draft, props.dialect) : "");
const invalidArgument = ref(-1);
const fields = new Map<number, HTMLInputElement>();
function rememberField(index: number, component: unknown) {
  const input = (component as { inputRef?: HTMLInputElement } | null)?.inputRef;
  if (input) fields.set(index, input); else fields.delete(index);
}
let lastInput = 0;
async function focusArgument(index = lastInput) {
  await nextTick();
  const input = fields.get(index) || fields.values().next().value;
  input?.focus();
  input?.select();
}
const error = ref("");
const preview = ref<GoProgramPlan | null>(null);
const inlinePlan = ref<GoProgramPlan | null>(null);
const preparing = ref<"preview" | "execute" | null>(null);
const expired = ref(false);
// Previewing an expired plan again keeps the confirmation open instead of sending the user back to the panel.
const repreviewing = ref(false);
const confirmImplicit = ref(false);
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController | undefined;
function invalidate() {
  controller?.abort();
  controller = undefined;
  clearTimeout(expiryTimer);
  preparing.value = null;
  repreviewing.value = false;
  preview.value = null;
  inlinePlan.value = null;
  if (props.compact) showSQL.value = false;
  expired.value = false;
  confirmImplicit.value = false;
  error.value = "";
}
watch(
  [
    request,
    () => props.consoleId,
    () => props.revision,
    () => props.allowed,
    () => props.sourceText,
    () => props.definitionVersion,
    () => props.disabled
  ],
  invalidate,
  { flush: "sync" }
);
onBeforeUnmount(invalidate);
function changeArgument(index: number, change: Partial<GoProgramArgument>) {
  if (!props.draft) return;
  invalidArgument.value = -1;
  emit("draft", {
    ...props.draft,
    arguments: props.draft.arguments.map((arg, i) => (i === index ? { ...arg, ...change } : arg))
  });
}
function changeMode(index: number, mode: string | undefined) {
  if (mode === "value" || mode === "null" || mode === "default") changeArgument(index, { mode });
}
type ResultColumn = ProgramInvokeDraft["resultColumns"][number];
function updateColumn(index: number, value?: ResultColumn) {
  if (!props.draft) return;
  const resultColumns = [...props.draft.resultColumns];
  if (value) resultColumns[index] = value;
  else resultColumns.splice(index, 1);
  emit("draft", { ...props.draft, resultColumns });
}
function togglePreview() {
  if (!props.compact) showSQL.value = !showSQL.value;
  else if (showSQL.value) showSQL.value = false;
  else if (inlinePlan.value && Date.parse(inlinePlan.value.expires_at) > Date.now()) showSQL.value = true;
  else void prepare(true);
}
async function prepare(previewOnly = false) {
  if (!props.allowed) {
    emit("choose");
    return;
  }
  if (props.disabled || preparing.value || !props.draft || !props.consoleId) return;
  invalidArgument.value = missingInvocationValue(props.detail, props.draft);
  if (invalidArgument.value >= 0) { await focusArgument(invalidArgument.value); return; }
  if (!request.value) { error.value = t("Chen.ProgramSignatureChanged"); return; }
  const again = expired.value && !!preview.value;
  const cached = inlinePlan.value;
  invalidate();
  const current = new AbortController();
  controller = current;
  preparing.value = previewOnly ? "preview" : "execute";
  repreviewing.value = again;
  try {
    const plan = cached && Date.parse(cached.expires_at) > Date.now()
      ? cached
      : await props.api.previewProgram(props.consoleId, request.value, current.signal);
    if (current.signal.aborted) return;
    if (!sameProgramRef(props.detail.ref, plan.ref)) {
      error.value = t("Chen.ProgramDefinitionChanged");
      return;
    }
    if (plan.action !== "invoke" || plan.transaction_revision !== (props.revision ?? 0)) {
      error.value = t("Chen.ProgramExpired");
      return;
    }
    const delay = Date.parse(plan.expires_at) - Date.now();
    if (previewOnly) {
      if (!(delay > 0)) {
        error.value = t("Chen.ProgramExpired");
        return;
      }
      inlinePlan.value = plan;
      showSQL.value = true;
      expiryTimer = setTimeout(invalidate, delay);
      return;
    }
    preview.value = plan;
    expired.value = !(delay > 0);
    if (!expired.value && props.dialect === "mysql" && plan.ref.kind === "function" &&
      !plan.requires_implicit_commit && plan.invoke_effect === "verified_calculation") {
      confirm();
      return;
    }
    if (!expired.value)
      expiryTimer = setTimeout(() => {
        expired.value = true;
      }, delay);
  } catch (cause) {
    if (!current.signal.aborted) {
      error.value = chenErrorText(cause, t);
      if (!previewOnly) emit("preflightError", cause);
    }
  } finally {
    if (controller === current) {
      controller = undefined;
      preparing.value = null;
      repreviewing.value = false;
    }
  }
}
function confirm() {
  const plan = preview.value;
  const body = request.value;
  if (!plan || !body || !props.allowed || props.disabled || expired.value || Date.parse(plan.expires_at) <= Date.now())
    return;
  const confirmed = confirmImplicit.value;
  if (plan.requires_implicit_commit && !confirmed) return;
  invalidate();
  emit("invoke", plan, body, signature.value, confirmed);
}
defineExpose({ prepare, focusArgument });
</script>

<template>
  <div
    class="min-w-0 px-3 text-xs"
    :class="compact ? 'space-y-2 py-3' : 'min-h-0 flex-1 space-y-3 overflow-auto py-2'"
    @paste.capture="(event) => !canPaste && event.preventDefault()"
  >
    <h3 v-if="compact" class="flex min-h-5 items-center font-medium text-highlighted">{{ t("Chen.ProgramInvocationParameters") }}</h3>
    <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h3 class="font-medium wrap-anywhere text-highlighted">
        {{ detail.ref.schema }}.{{ detail.ref.name }}({{ (detail.parameters || []).map((p) => [p.mode, p.name, programParameterType(p)].filter(Boolean).join(" ")).join(", ") }})
      </h3>
      <span v-if="dialect === 'mysql' && detail.ref.kind === 'function' && detail.properties.return_type" class="text-muted">
        {{ t("Chen.ProgramProperty.return_type") }} · {{ detail.properties.return_type }}
      </span>
      <UTooltip
        v-if="consoleId"
        :text="[t('Chen.RunSession'), consoleId, t(manual ? 'Chen.Transaction.Manual' : 'Chen.Transaction.Auto')].join(' · ')"
        :ui="{ content: 'h-auto max-w-[min(28rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
      >
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-info" :aria-label="t('Chen.RunSession')" />
      </UTooltip>
    </div>
    <p v-if="!inputs.length" class="text-muted">{{ t("Chen.InvocationNoInputs") }}</p>
    <p v-if="signatureChanged" role="status" class="text-warning">{{ t("Chen.ProgramSignatureChanged") }}</p>
    <div v-for="(p, index) in inputs" :key="p.position" class="flex flex-wrap items-center gap-2">
      <template v-if="draft?.arguments[index]">
        <UTooltip
          v-if="compact"
          :text="[p.name || `$${p.position}`, p.mode, programParameterType(p)].join(' · ')"
          :ui="{ content: 'h-auto max-w-[min(32rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
        >
          <span tabindex="0" class="w-28 max-w-full cursor-help truncate font-medium">{{ p.name || `$${p.position}` }}</span>
        </UTooltip>
        <span v-else class="w-36 max-w-full wrap-anywhere">
          <span class="font-medium">{{ p.name || `$${p.position}` }}</span>
          <span class="text-muted"> · {{ p.mode }} · {{ programParameterType(p) }}</span>
        </span>
        <USelect
          :model-value="draft.arguments[index]!.mode"
          :items="[
            { value: 'value', label: t('Chen.Value') },
            { value: 'null', label: 'NULL' },
            ...(dialect === 'postgresql' && p.has_default ? [{ value: 'default', label: 'DEFAULT' }] : [])
          ]"
          :aria-label="`${p.name || `$${p.position}`} · ${t('Chen.ProgramMode')}`"
          @update:model-value="changeMode(index, $event)"
        />
        <UInput
          v-if="draft.arguments[index]!.mode === 'value'"
          :ref="(el) => rememberField(index, el)"
          :aria-invalid="invalidArgument === index"
          :model-value="draft.arguments[index]!.value"
          class="min-w-32 flex-1"
          :aria-label="`${p.name || `$${p.position}`} · ${t('Chen.Value')}`"
          @focus="lastInput = index"
          @update:model-value="changeArgument(index, { value: String($event) })"
        />
        <span v-if="invalidArgument === index" class="text-error" role="alert">{{ t('Chen.InvocationRequiredValue') }}</span>
        <template v-if="p.type_kind === 'p' && draft.arguments[index]!.mode !== 'default'">
          <UInput
            :model-value="draft.arguments[index]!.actual_type?.schema"
            :aria-label="t('Chen.GoV1Schema')"
            @update:model-value="
              changeArgument(index, {
                actual_type: { name: draft!.arguments[index]!.actual_type?.name || '', schema: String($event) }
              })
            "
          />
          <UInput
            :model-value="draft.arguments[index]!.actual_type?.name"
            :aria-label="t('Chen.GoV1DataType')"
            @update:model-value="
              changeArgument(index, {
                actual_type: { schema: draft!.arguments[index]!.actual_type?.schema || '', name: String($event) }
              })
            "
          />
        </template>
      </template>
    </div>
    <h4 v-if="outputs.length" class="font-medium">{{ t('Chen.ProgramResult.output_parameters') }}</h4>
    <ul v-if="outputs.length" :aria-label="t('Chen.ProgramResult.output_parameters')" class="space-y-1">
      <li v-for="p in outputs" :key="p.position">
        {{ p.name || `$${p.position}` }} · {{ p.mode }} · {{ programParameterType(p) }}
      </li>
    </ul>
    <template v-if="columnsRequired && draft">
      <div v-for="(col, i) in draft.resultColumns" :key="i" class="flex items-center gap-2">
        <UInput
          :model-value="col.name"
          :aria-label="t('Chen.ColumnName')"
          @update:model-value="updateColumn(i, { ...col, name: String($event) })"
        />
        <UInput
          :model-value="col.type.schema"
          :aria-label="t('Chen.Schema')"
          @update:model-value="updateColumn(i, { ...col, type: { ...col.type, schema: String($event) } })"
        />
        <UInput
          :model-value="col.type.name"
          :aria-label="t('Chen.GoV1DataType')"
          @update:model-value="updateColumn(i, { ...col, type: { ...col.type, name: String($event) } })"
        />
        <UButton icon="i-lucide-x" variant="ghost" :aria-label="t('Chen.Delete')" @click="updateColumn(i)" />
      </div>
      <UButton
        size="xs"
        variant="soft"
        icon="i-lucide-plus"
        :label="t('Chen.ProgramRecordColumn')"
        :disabled="draft.resultColumns.length >= 100"
        @click="updateColumn(draft.resultColumns.length, { name: '', type: { schema: 'pg_catalog', name: '' } })"
      />
    </template>
    <p v-if="error" role="alert" class="whitespace-pre-wrap text-error">{{ error }}</p>
    <div class="flex flex-wrap items-center justify-end gap-2">
      <UTooltip
        :disabled="compact"
        :text="t('Chen.InvocationLocalSQLHint')"
        :ui="{ content: 'h-auto max-w-[min(24rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
      >
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-code"
          :aria-expanded="showSQL"
          :label="t(showSQL ? 'Chen.InvocationHideSQL' : 'Chen.SqlPreview')"
          :loading="preparing === 'preview'"
          :disabled="compact && (disabled || !!preparing || !draft)"
          @click="togglePreview"
        />
      </UTooltip>
      <UButton
        size="xs"
        icon="i-lucide-play"
        :label="t('Chen.ProgramExecute')"
        :loading="preparing === 'execute'"
        :disabled="disabled || !!preparing || !draft"
        @click="prepare()"
      />
    </div>
    <section v-if="showSQL" class="space-y-2 border-t border-default pt-3">
      <h4 v-if="!compact" class="font-medium">{{ t("Chen.InvocationLocalSQL") }}</h4>
      <pre class="max-h-48 overflow-auto rounded bg-elevated p-3 font-ui-mono text-xs whitespace-pre-wrap wrap-anywhere">{{ compact ? inlinePlan?.sql : logicalSQL }}</pre>
    </section>
    <UModal
      :open="!!preview || repreviewing"
      :title="t('Chen.InvocationConfirm')"
      :ui="{ overlay: compact ? 'z-50' : '', content: compact ? 'z-50' : '', footer: 'flex-wrap justify-end gap-2' }"
      @update:open="(open) => !open && invalidate()"
    >
      <template v-if="compact" #title>
        <span class="flex flex-wrap items-baseline gap-x-3 pr-6">
          {{ t("Chen.InvocationConfirm") }}
          <code class="font-ui-mono text-sm font-medium wrap-anywhere">{{ detail.ref.schema }}.{{ detail.ref.name }}</code>
        </span>
      </template>
      <template #body>
        <div v-if="preview" class="space-y-3 text-sm">
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1" :class="{ 'text-xs': compact }">
            <span v-if="!compact" class="font-medium wrap-anywhere text-highlighted">{{ detail.ref.schema }}.{{ detail.ref.name }}</span>
            <span v-else-if="preview.execution_user" class="text-muted">
              {{ t("Chen.InvocationAccount") }} <code class="font-ui-mono wrap-anywhere text-default">{{ preview.execution_user }}</code>
            </span>
            <span class="text-muted" :class="{ 'order-last': compact }">{{ t(preview.manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}</span>
            <UTooltip
              v-if="consoleId"
              :text="consoleId"
              :ui="{ content: 'z-50 h-auto max-w-[min(24rem,calc(100vw-2rem))]', text: 'whitespace-normal wrap-anywhere' }"
            >
              <span tabindex="0" class="text-muted">{{ t("Chen.RunSession") }} <code class="font-ui-mono">{{ consoleId.slice(0, 8) }}</code></span>
            </UTooltip>
          </div>
          <p v-if="!compact && preview.execution_user" class="wrap-anywhere">{{ t("Chen.ProgramExecutionUser", { user: preview.execution_user }) }}</p>
          <pre class="max-h-[50vh] overflow-auto rounded bg-elevated p-3 font-ui-mono whitespace-pre-wrap wrap-anywhere" :class="compact ? 'text-sm text-highlighted' : 'text-xs'">{{ preview.sql }}</pre>
          <template v-if="preview.invoke_effect !== 'verified_calculation'">
            <p v-if="compact" class="flex items-center gap-1.5 text-xs text-warning">
              <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0" />
              {{ t("Chen.InvocationFunctionRisk") }}
            </p>
            <p v-else class="text-warning">{{ t("Chen.InvocationUnknownEffects") }}</p>
          </template>
          <p v-if="detail.ref.kind === 'procedure'">
            {{
              t(
                dialect === "postgresql"
                  ? preview.manual
                    ? "Chen.ProgramProcedureManualCall"
                    : "Chen.ProgramProcedureAutoCall"
                  : "Chen.ProgramMySQLCallNotice"
              )
            }}
          </p>
          <UCheckbox
            v-if="preview.requires_implicit_commit"
            v-model="confirmImplicit"
            :label="
              t(
                preview.transaction_state === 'idle'
                  ? 'Chen.InvocationImplicitIdle'
                  : !preview.transaction_state || preview.transaction_state === 'unknown'
                    ? 'Chen.InvocationImplicitUnknown'
                    : compact ? 'Chen.InvocationCommitFirst' : 'Chen.Transaction.ImplicitDescription'
              )
            "
          />
          <p v-if="expired" role="alert" class="text-warning">{{ t("Chen.ProgramExpired") }}</p>
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="invalidate" />
        <UButton
          v-if="expired || repreviewing"
          icon="i-lucide-refresh-cw"
          :label="t('Chen.GoV1Preview')"
          :loading="repreviewing"
          @click="prepare()"
        />
        <UButton
          v-else
          :label="t('Chen.ProgramExecute')"
          :disabled="disabled || expired || (preview?.requires_implicit_commit && !confirmImplicit)"
          @click="confirm"
        />
      </template>
    </UModal>
  </div>
</template>
