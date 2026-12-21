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
const preparing = ref(false);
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
  preparing.value = false;
  repreviewing.value = false;
  preview.value = null;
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
async function prepare() {
  if (!props.allowed) {
    emit("choose");
    return;
  }
  if (props.disabled || preparing.value || !props.draft || !props.consoleId) return;
  invalidArgument.value = missingInvocationValue(props.detail, props.draft);
  if (invalidArgument.value >= 0) { await focusArgument(invalidArgument.value); return; }
  if (!request.value) { error.value = t("Chen.ProgramSignatureChanged"); return; }
  const again = expired.value && !!preview.value;
  invalidate();
  const current = new AbortController();
  controller = current;
  preparing.value = true;
  repreviewing.value = again;
  try {
    const plan = await props.api.previewProgram(props.consoleId, request.value, current.signal);
    if (current.signal.aborted) return;
    if (!sameProgramRef(props.detail.ref, plan.ref)) {
      error.value = t("Chen.ProgramDefinitionChanged");
      return;
    }
    if (plan.action !== "invoke" || plan.transaction_revision !== (props.revision ?? 0)) {
      error.value = t("Chen.ProgramExpired");
      return;
    }
    preview.value = plan;
    const delay = Date.parse(plan.expires_at) - Date.now();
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
    if (!current.signal.aborted) { error.value = chenErrorText(cause, t); emit("preflightError", cause); }
  } finally {
    if (controller === current) {
      controller = undefined;
      preparing.value = false;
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
    class="min-h-0 flex-1 space-y-3 overflow-auto px-3 py-2 text-xs"
    @paste.capture="(event) => !canPaste && event.preventDefault()"
  >
    <p class="break-all font-medium">{{ detail.ref.schema }}.{{ detail.ref.name }}({{ (detail.parameters || []).map((p) => [p.mode, p.name, programParameterType(p)].filter(Boolean).join(" ")).join(", ") }})</p>
    <p v-if="!inputs.length" class="text-muted">{{ t("Chen.InvocationNoInputs") }}</p>
    <p v-if="dialect === 'mysql' && detail.ref.kind === 'function' && detail.properties.return_type" class="text-muted">
      {{ t("Chen.ProgramProperty.return_type") }} · {{ detail.properties.return_type }}
    </p>
    <p v-if="signatureChanged" role="status" class="text-warning">{{ t("Chen.ProgramSignatureChanged") }}</p>
    <div v-for="(p, index) in inputs" :key="p.position" class="flex flex-wrap items-center gap-2">
      <template v-if="draft?.arguments[index]">
        <span class="min-w-36 font-medium">
          {{ p.name || `$${p.position}` }} · {{ p.mode }} · {{ programParameterType(p) }}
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
    <div class="flex flex-wrap items-center gap-2">
      <UButton
        size="xs"
        icon="i-lucide-play"
        :label="t('Chen.ProgramExecute')"
        :loading="preparing"
        :disabled="disabled || preparing || !draft"
        @click="prepare"
      />
      <UButton
        size="xs"
        variant="ghost"
        icon="i-lucide-code"
        :aria-expanded="showSQL"
        :label="t(showSQL ? 'Chen.InvocationHideSQL' : 'Chen.SqlPreview')"
        @click="showSQL = !showSQL"
      />
      <span class="break-all text-muted">
        {{ detail.ref.schema }}.{{ detail.ref.name }} · {{ t("Chen.RunSession") }} {{ consoleId }} ·
        {{ t(manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}
      </span>
    </div>
    <section v-if="showSQL" class="space-y-1">
      <h4>{{ t("Chen.InvocationLocalSQL") }}</h4>
      <pre class="overflow-auto whitespace-pre-wrap rounded border border-default p-2">{{ logicalSQL }}</pre>
    </section>
    <UModal :open="!!preview || repreviewing" :title="t('Chen.InvocationConfirm')" @update:open="(open) => !open && invalidate()">
      <template #body>
        <div v-if="preview" class="space-y-3 text-sm">
          <p class="break-all font-medium">
            {{ detail.ref.schema }}.{{ detail.ref.name }} · {{ t("Chen.RunSession") }} {{ consoleId }} ·
            {{ t(preview.manual ? "Chen.Transaction.Manual" : "Chen.Transaction.Auto") }}
          </p>
          <p v-if="preview.execution_user">{{ t("Chen.ProgramExecutionUser", { user: preview.execution_user }) }}</p>
          <pre class="overflow-auto whitespace-pre-wrap">{{ preview.sql }}</pre>
          <p v-if="preview.invoke_effect !== 'verified_calculation'">{{ t("Chen.InvocationUnknownEffects") }}</p>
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
                    : 'Chen.Transaction.ImplicitDescription'
              )
            "
          />
          <p v-if="expired" role="alert" class="text-warning">{{ t("Chen.ProgramExpired") }}</p>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" :label="t('Common.Cancel')" @click="invalidate" />
        <UButton
          v-if="expired || repreviewing"
          icon="i-lucide-refresh-cw"
          :label="t('Chen.GoV1Preview')"
          :loading="repreviewing"
          @click="prepare"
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
