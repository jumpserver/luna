<script setup lang="ts">
import type { SnippetVariableDefinition } from "~/utils/snippetVariables";
import { renderSnippetCommand } from "~/utils/snippetVariables";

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
const fields = computed<SnippetVariableDefinition[]>(() => {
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
});
const values = reactive<Record<string, string>>(
  Object.fromEntries(fields.value.map((field) => [field.varName, field.defaultValue]))
);
const missing = computed(() => fields.value.some((field) => field.required && !values[field.varName]?.trim()));
const preview = computed(() => renderSnippetCommand(props.command, values));

function selectItems(options: string) {
  return options
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.lastIndexOf(":");
      return separator > 0
        ? { label: line.slice(0, separator).trim(), value: line.slice(separator + 1).trim() }
        : { label: line, value: line };
    });
}

function submit() {
  if (!missing.value) emit("close", preview.value);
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
    @update:open="(open) => !open && emit('close', null)"
  >
    <template #body>
      <form class="space-y-3" @submit.prevent="submit">
        <UFormField
          v-for="field in fields"
          :key="field.varName"
          :label="field.name"
          :help="field.tips"
          :required="field.required"
        >
          <USelect
            v-if="field.type === 'select'"
            v-model="values[field.varName]"
            :items="selectItems(field.options)"
            class="w-full"
          />
          <UInput v-else v-model="values[field.varName]" class="w-full" autofocus />
        </UFormField>
        <p v-if="count > 1" role="alert" class="font-medium text-warning">
          {{ t("RightPanel.CommandsBroadcast", { count }) }}
        </p>
        <p v-if="riskyPaste" class="text-muted">{{ t("ClipboardHistory.RiskDescription") }}</p>
        <pre
          class="max-h-32 overflow-auto rounded-md bg-elevated px-2.5 py-2 font-ui-mono text-[11px] whitespace-pre-wrap break-all"
          >{{ preview }}</pre>
        <button type="submit" class="hidden" />
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="emit('close', null)" />
      <UButton
        color="primary"
        :label="t(run ? 'RightPanel.CommandsRun' : 'ClipboardHistory.ConfirmPaste')"
        :disabled="missing"
        @click="submit"
      />
    </template>
  </UModal>
</template>
