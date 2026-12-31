<script setup lang="ts">
import type { SnippetVariableDefinition, SnippetVariableType } from "~/utils/snippetVariables";
import { snippetVariableTypes, validSnippetDefinition } from "~/utils/snippetVariables";

const model = defineModel<SnippetVariableDefinition[]>({ required: true });
const { t } = useI18n();
const labels = computed(() => ({
  text: t("Snippets.VariableTypeText"),
  textarea: t("Snippets.VariableTypeTextarea"),
  number: t("Snippets.VariableTypeNumber"),
  bool: t("Snippets.VariableTypeBool"),
  select: t("Snippets.VariableTypeSelect"),
  multi_select: t("Snippets.VariableTypeMultiSelect"),
  secret: t("Snippets.VariableTypeSecret")
}));
const typeItems = computed(() => snippetVariableTypes.map((value) => ({ value, label: labels.value[value] })));
const editing = ref(model.value.length === 1 ? 0 : -1);
const unsupported = computed(() => model.value.some((variable) => variable.unsupportedType));

function addVariable() {
  editing.value = model.value.length;
  model.value.push({ name: "", varName: "", type: "text", required: false, defaultValue: null, tips: "", options: "" });
}

function changeType(variable: SnippetVariableDefinition, type: SnippetVariableType) {
  if (variable.type === type) return;
  variable.type = type;
  variable.defaultValue = null;
  variable.options = "";
  variable.rules = {};
  delete variable.secretDefault;
  delete variable.clearSecretDefault;
}

function setRule(variable: SnippetVariableDefinition, key: string, value: unknown) {
  const rules = (variable.rules ??= {});
  if (value == null || value === "") delete rules[key];
  else rules[key] = value;
}

function summary(variable: SnippetVariableDefinition) {
  if (variable.type === "secret") {
    return !variable.clearSecretDefault && (variable.hasSecretDefault || variable.secretDefault) ? "••••••" : "—";
  }
  const value = variable.defaultValue;
  return (Array.isArray(value) ? value.join(", ") : String(value ?? "")) || "—";
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex items-center gap-2">
      <p class="mr-auto text-xs text-muted">
        {{ t(unsupported ? "Snippets.VariableUnsupported" : "Snippets.VariableEditorHint") }}
      </p>
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-plus"
        :disabled="unsupported"
        :label="t('Snippets.VariableAdd')"
        @click="addVariable"
      />
    </div>
    <UEmpty
      v-if="!model.length"
      icon="i-lucide-braces"
      size="sm"
      variant="naked"
      :title="t('Snippets.VariableEmpty')"
    />
    <div v-else class="divide-y divide-default overflow-hidden rounded-lg border border-default">
      <div class="variable-row bg-elevated/50 px-3 py-2 pr-20 text-xs font-medium text-muted">
        <span>{{ t("Snippets.VariableName") }}</span>
        <span>{{ t("Snippets.VariableKey") }}</span>
        <span>{{ t("Snippets.VariableType") }}</span>
        <span>{{ t("Snippets.VariableDefault") }}</span>
      </div>
      <section v-for="(variable, index) in model" :key="variable.id || index">
        <header class="flex items-center gap-1 pr-2">
          <button
            type="button"
            :aria-expanded="editing === index"
            :disabled="unsupported"
            class="variable-row min-w-0 flex-1 px-3 py-3 text-left text-sm hover:bg-elevated/50"
            @click="editing = editing === index ? -1 : index"
          >
            <span class="truncate font-medium" :class="{ 'text-error': !validSnippetDefinition(variable) }">
              {{ variable.name || t("Snippets.VariableName") }}
              <span v-if="variable.required" class="ml-1 text-error">*</span>
            </span>
            <code class="truncate text-xs text-muted">{{ variable.varName || "—" }}</code>
            <span class="truncate">{{ variable.unsupportedType || labels[variable.type] }}</span>
            <span class="truncate text-muted">{{ summary(variable) }}</span>
          </button>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="editing === index ? 'i-lucide-chevron-up' : 'i-lucide-pencil'"
            :disabled="unsupported"
            :aria-label="t('Snippets.Edit')"
            @click="editing = editing === index ? -1 : index"
          />
          <UButton
            size="xs"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            :disabled="unsupported"
            :aria-label="t('ContextMenu.Delete')"
            @click="
              model.splice(index, 1);
              editing = -1;
            "
          />
        </header>
        <div v-if="editing === index && !unsupported" class="space-y-3 border-t border-default bg-elevated/30 p-3">
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('Snippets.VariableName')" required>
              <UInput v-model="variable.name" class="w-full" />
            </UFormField>
            <UFormField :label="t('Snippets.VariableKey')" required>
              <UInput
                :model-value="variable.varName"
                class="w-full"
                :maxlength="64"
                :ui="{ leading: 'pointer-events-none' }"
                @update:model-value="variable.varName = String($event).replace(/^jms_/, '')"
              >
                <template #leading><span class="font-mono text-xs text-muted">jms_</span></template>
              </UInput>
            </UFormField>
            <UFormField :label="t('Snippets.VariableType')">
              <USelect
                :model-value="variable.type"
                :items="typeItems"
                class="w-full"
                :disabled="['credential', 'environment'].includes(String(variable.rules?.usage))"
                @update:model-value="changeType(variable, $event)"
              />
            </UFormField>
            <div class="flex items-end gap-3">
              <UFormField class="flex-1" :label="t('Snippets.VariableGroup')">
                <UInput v-model="variable.group" :maxlength="128" class="w-full" />
              </UFormField>
              <USwitch v-model="variable.required" class="mb-2" :label="t('Snippets.VariableRequired')" />
            </div>
            <UFormField
              v-if="variable.type === 'select' || variable.type === 'multi_select'"
              class="sm:col-span-2"
              :label="t('Snippets.VariableOptions')"
              required
            >
              <UTextarea
                v-model="variable.options"
                :rows="3"
                class="w-full"
                :placeholder="t('Snippets.VariableOptionsHint')"
              />
            </UFormField>
            <div v-if="variable.rules?.usage !== 'credential'">
              <UFormField :label="t('Snippets.VariableDefault')">
                <ScriptVariableInput
                  v-if="variable.type === 'secret'"
                  :variable="variable"
                  :model-value="variable.secretDefault"
                  :placeholder="
                    variable.hasSecretDefault && !variable.clearSecretDefault ? t('Snippets.SecretKeep') : undefined
                  "
                  :disabled="variable.clearSecretDefault"
                  @update:model-value="variable.secretDefault = String($event ?? '')"
                />
                <ScriptVariableInput v-else v-model="variable.defaultValue" :variable="variable" />
              </UFormField>
              <UCheckbox
                v-if="variable.type === 'secret' && variable.hasSecretDefault"
                class="mt-2"
                :model-value="!!variable.clearSecretDefault"
                :label="t('Snippets.SecretClear')"
                @update:model-value="
                  variable.clearSecretDefault = Boolean($event);
                  variable.secretDefault = '';
                "
              />
            </div>
            <UFormField :label="t('Snippets.VariableTips')">
              <UInput v-model="variable.tips" class="w-full" />
            </UFormField>
          </div>
          <div v-if="variable.type === 'number'" class="grid grid-cols-3 items-end gap-3">
            <UFormField :label="t('Snippets.VariableMin')">
              <UInput
                type="number"
                step="any"
                class="w-full"
                :model-value="String(variable.rules?.min ?? '')"
                @update:model-value="setRule(variable, 'min', $event)"
              />
            </UFormField>
            <UFormField :label="t('Snippets.VariableMax')">
              <UInput
                type="number"
                step="any"
                class="w-full"
                :model-value="String(variable.rules?.max ?? '')"
                @update:model-value="setRule(variable, 'max', $event)"
              />
            </UFormField>
            <UCheckbox
              class="mb-2"
              :label="t('Snippets.VariableInteger')"
              :model-value="variable.rules?.integer !== false"
              @update:model-value="setRule(variable, 'integer', $event)"
            />
          </div>
          <div
            v-if="['text', 'textarea', 'secret'].includes(variable.type) && variable.rules?.usage !== 'credential'"
            class="grid grid-cols-2 gap-3"
          >
            <UFormField :label="t('Snippets.VariableMinLength')">
              <UInput
                type="number"
                :min="0"
                class="w-full"
                :model-value="String(variable.rules?.min_length ?? '')"
                @update:model-value="setRule(variable, 'min_length', $event)"
              />
            </UFormField>
            <UFormField :label="t('Snippets.VariableMaxLength')">
              <UInput
                type="number"
                :min="1"
                class="w-full"
                :model-value="String(variable.rules?.max_length ?? '')"
                @update:model-value="setRule(variable, 'max_length', $event)"
              />
            </UFormField>
            <template v-if="variable.type !== 'secret'">
              <UFormField :label="t('Snippets.VariablePattern')">
                <UInput
                  :maxlength="256"
                  class="w-full"
                  :model-value="String(variable.rules?.pattern ?? '')"
                  @update:model-value="setRule(variable, 'pattern', $event)"
                />
              </UFormField>
              <UFormField :label="t('Snippets.VariablePatternMessage')">
                <UInput
                  :maxlength="256"
                  class="w-full"
                  :model-value="String(variable.rules?.pattern_message ?? '')"
                  @update:model-value="setRule(variable, 'pattern_message', $event)"
                />
              </UFormField>
            </template>
          </div>
          <p v-if="!validSnippetDefinition(variable)" role="alert" class="text-sm text-error">
            {{ t("Snippets.VariableValueInvalid") }}
          </p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.variable-row {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 1fr);
  align-items: center;
  gap: 0.75rem;
}
</style>
