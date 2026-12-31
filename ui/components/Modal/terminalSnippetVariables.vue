<script setup lang="ts">
import type { SnippetValue, SnippetVariableDefinition } from "~/utils/snippetVariables";
import { isSnippetValueValid, renderSnippetCommand } from "~/utils/snippetVariables";

const props = defineProps<{
  name: string;
  command: string;
  variables: SnippetVariableDefinition[];
  count: number;
  run: boolean;
  riskyPaste: boolean;
}>();
const emit = defineEmits<{ close: [command: string | null] }>();
const { t } = useI18n();

/** Declared variables, plus any `{{ jms_x }}` placeholder the snippet uses without declaring it. */
function commandVariables(): SnippetVariableDefinition[] {
  if (!props.name) return [];
  const declared = props.variables.filter((variable) => variable.varName);
  const known = new Set(declared.map((variable) => variable.varName));
  const undeclared = [...props.command.matchAll(/\{\{\s*jms_(\w+)\s*\}\}/g)]
    .map((match) => match[1]!)
    .filter((name, index, names) => !known.has(name) && names.indexOf(name) === index)
    .map((varName) => ({
      name: varName,
      varName,
      type: "text" as const,
      required: true,
      defaultValue: "",
      tips: "",
      options: ""
    }));
  return [...declared, ...undeclared];
}

const fields = reactive(
  commandVariables().map((variable) => {
    const value: SnippetValue = variable.type === "secret" ? "" : variable.defaultValue;
    return { variable, value: Array.isArray(value) ? [...value] : value };
  })
);
const hasSecret = fields.some(({ variable }) => variable.type === "secret");
const confirmBroadcast = ref(false);
const validation = computed(() =>
  fields.map(({ variable, value }) => {
    const empty = value == null || value === "" || (Array.isArray(value) && !value.length);
    const blank = variable.required && variable.type === "text" && typeof value === "string" && !value.trim();
    const valid = !blank && isSnippetValueValid(variable, value);
    const message = variable.rules?.pattern_message;
    const error =
      !valid && !empty && !variable.unsupportedType
        ? (typeof message === "string" && message) || t("Snippets.VariableValueInvalid")
        : undefined;
    return { valid, error };
  })
);
const canSend = computed(
  () => (!hasSecret || props.count === 1 || confirmBroadcast.value) && validation.value.every(({ valid }) => valid)
);

function renderCommand(maskSecrets: boolean) {
  const values = fields.map(({ variable, value }) => [
    variable.varName,
    maskSecrets && variable.type === "secret" ? "••••••" : String(value ?? "")
  ]);
  return renderSnippetCommand(props.command, Object.fromEntries(values));
}

const preview = computed(() => renderCommand(true));
const warnPaste = computed(
  () => props.riskyPaste || (!props.run && /\p{Cc}/u.test(preview.value.replace(/\r?\n$/, "")))
);

function close(command: string | null) {
  for (const field of fields) if (field.variable.type === "secret") field.value = "";
  emit("close", command);
}

function submit() {
  if (canSend.value) close(renderCommand(false));
}
</script>

<template>
  <UModal
    :title="
      name
        ? t('Snippets.TerminalVariablesTitle', { name })
        : t(run ? 'RightPanel.CommandsRun' : 'ClipboardHistory.RiskTitle')
    "
    :description="name ? t('Snippets.TerminalVariablesDescription') : undefined"
    :ui="{ footer: 'justify-end gap-2' }"
    @update:open="(open) => !open && close(null)"
  >
    <template #body>
      <form class="space-y-3" @submit.prevent="submit">
        <UFormField
          v-for="(field, index) in fields"
          :key="field.variable.varName"
          :label="field.variable.name"
          :help="field.variable.tips"
          :required="field.variable.required"
          :error="validation[index]?.error"
        >
          <ScriptVariableInput v-model="field.value" :variable="field.variable" />
        </UFormField>
        <p v-if="hasSecret" role="alert" class="text-warning">{{ t("Snippets.TerminalSecretWarning") }}</p>
        <UCheckbox
          v-if="hasSecret && count > 1"
          v-model="confirmBroadcast"
          :label="t('RightPanel.CommandsBroadcast', { count })"
        />
        <p v-else-if="count > 1" role="alert" class="font-medium text-warning">
          {{ t("RightPanel.CommandsBroadcast", { count }) }}
        </p>
        <p v-if="warnPaste" class="text-muted">{{ t("ClipboardHistory.RiskDescription") }}</p>
        <pre
          class="max-h-32 overflow-auto rounded-md bg-elevated px-2.5 py-2 font-ui-mono text-2xs whitespace-pre-wrap break-all"
          >{{ preview }}</pre>
        <button type="submit" class="hidden" />
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="close(null)" />
      <UButton
        color="primary"
        :label="t(run ? 'RightPanel.CommandsRun' : 'ClipboardHistory.ConfirmPaste')"
        :disabled="!canSend"
        @click="submit"
      />
    </template>
  </UModal>
</template>
