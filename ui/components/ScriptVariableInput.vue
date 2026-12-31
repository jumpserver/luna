<script setup lang="ts">
import type { SnippetValue, SnippetVariableDefinition } from "~/utils/snippetVariables";
import { snippetOptions } from "~/utils/snippetVariables";

const props = defineProps<{ variable: SnippetVariableDefinition; placeholder?: string; disabled?: boolean }>();
const model = defineModel<SnippetValue>();
const { t } = useI18n();
const options = computed(() => snippetOptions(props.variable.options));
const booleans = [true, false].map((value) => ({ label: String(value), value: String(value) }));
const text = computed(() => (typeof model.value === "string" ? model.value : ""));
</script>

<template>
  <p v-if="variable.unsupportedType" class="text-xs text-warning">{{ t("Snippets.VariableUnsupported") }}</p>
  <USelectMenu
    v-else-if="variable.type === 'multi_select'"
    :model-value="Array.isArray(model) ? model : []"
    multiple
    value-key="value"
    :items="options"
    class="w-full"
    :placeholder="t('Snippets.VariableSelectPlaceholder')"
    @update:model-value="model = $event"
  />
  <USelectMenu
    v-else-if="variable.type === 'select' || variable.type === 'bool'"
    :model-value="model == null || model === '' ? undefined : String(model)"
    :items="variable.type === 'bool' ? booleans : options"
    :search-input="false"
    value-key="value"
    clear
    class="w-full"
    :placeholder="t('Snippets.VariableSelectPlaceholder')"
    @update:model-value="model = $event == null ? null : variable.type === 'bool' ? $event === 'true' : $event"
  />
  <UTextarea
    v-else-if="variable.type === 'textarea'"
    :model-value="text"
    :rows="3"
    class="w-full"
    @update:model-value="model = $event"
  />
  <UInput
    v-else-if="variable.type === 'number'"
    :model-value="model == null ? '' : String(model)"
    type="number"
    :min="Number(variable.rules?.min ?? -1e15)"
    :max="Number(variable.rules?.max ?? 1e15)"
    :step="variable.rules?.integer === false ? 'any' : 1"
    class="w-full"
    @update:model-value="model = $event === '' ? null : Number($event)"
  />
  <UInput
    v-else
    :model-value="text"
    :type="variable.type === 'secret' ? 'password' : 'text'"
    :autocomplete="variable.type === 'secret' ? 'new-password' : 'off'"
    :placeholder="placeholder"
    :disabled="disabled"
    class="w-full"
    @update:model-value="model = String($event)"
  />
</template>
