<script setup lang="ts">
import type { MongoQueryDraft, MongoQueryField } from "./mongoQuery";
import { computed, nextTick, ref, useId } from "vue";
import { useI18n } from "vue-i18n";
import MongoFilterEditor from "../mongoPreview/MongoFilterEditor.client.vue";
import { isMongoFieldInvalid, mongoFieldLabels } from "./mongoQuery";

const props = withDefaults(
  defineProps<{
    draft: MongoQueryDraft;
    connected: boolean;
    active: boolean;
    canCopy: boolean;
    canPaste: boolean;
    fields?: string[];
    busy?: boolean;
    succeeded?: boolean;
    canRun: boolean;
    canReset: boolean;
    unavailableReason?: string;
    errorField?: string;
  }>(),
  { fields: () => [] }
);
const emit = defineEmits<{
  edit: [field: MongoQueryField, value: string];
  run: [];
  stop: [];
  reset: [];
}>();
const optionsOpen = defineModel<boolean>("optionsOpen", { default: false });
const { t } = useI18n();
const labels = computed(() => mongoFieldLabels(t));
const optionsId = useId();
const host = ref<HTMLElement>();
const options = [
  { key: "projection", example: '{ "field": 1 }' },
  { key: "sort", example: '{ "field": -1 } / [["field", -1]]' },
  { key: "maxTimeMS", example: "60000" },
  { key: "collation", example: '{ "locale": "simple" }' },
  { key: "skip", example: "0" },
  { key: "limit", example: "0" },
  { key: "hint", example: '{ "field": 1 } / "indexName"' }
] as const;
type Option = (typeof options)[number]["key"];

function numeric(key: Option) {
  return key === "maxTimeMS" || key === "skip" || key === "limit";
}
function isConfigured(key: Option) {
  const text = props.draft[key].trim();
  if (!text) return false;
  if (numeric(key)) return Number(text) !== (key === "maxTimeMS" ? 60000 : 0);
  return key === "projection" || key === "sort" ? !/^\{\s*\}$/.test(text) : true;
}
const configuredCount = computed(() => options.filter(({ key }) => isConfigured(key)).length);
const firstOptionError = computed(
  () => options.find(({ key }) => isMongoFieldInvalid(key, props.draft[key]) || props.errorField === key)?.key
);
const optionsState = computed(() =>
  firstOptionError.value ? "error" : configuredCount.value ? "configured" : "default"
);
const runnable = computed(
  () =>
    props.active &&
    props.connected &&
    props.canRun &&
    !isMongoFieldInvalid("filter", props.draft.filter) &&
    !options.some(({ key }) => isMongoFieldInvalid(key, props.draft[key]))
);
const runTitle = computed(
  () => props.unavailableReason || (props.succeeded ? t("Chen.MongoDetails.QuerySucceeded") : undefined)
);
const optionsTitle = computed(() => {
  if (firstOptionError.value) {
    const label = labels.value[firstOptionError.value];
    return t("Chen.MongoDetails.CheckOption", { label });
  }
  return configuredCount.value
    ? t("Chen.MongoDetails.OptionCount", { count: configuredCount.value })
    : t("Chen.MongoDetails.DefaultOptions");
});
function focusField(key: MongoQueryField) {
  if (key !== "filter") optionsOpen.value = true;
  const selector = key === "filter" ? "[data-mongo-filter] textarea" : `[data-mongo-option="${key}"]`;
  void nextTick(() => host.value?.querySelector<HTMLElement>(selector)?.focus());
}
defineExpose({ focusField });
function toggleOptions() {
  if (!optionsOpen.value && firstOptionError.value) focusField(firstOptionError.value);
  else optionsOpen.value = !optionsOpen.value;
}
function run() {
  if (runnable.value && !props.busy) emit("run");
}
function shortcut(event: KeyboardEvent) {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    run();
  }
}
</script>

<template>
  <section ref="host" class="mongo-query-shell" :aria-label="t('Chen.MongoDetails.QueryLabel')" data-mongo-query-bar>
    <div class="mongo-query-box">
      <div class="mongo-query-row">
        <div class="mongo-query-leading">
          <span>{{ t("Chen.Filter") }}</span>
        </div>
        <MongoFilterEditor
          class="mongo-query-editor"
          :model-value="draft.filter"
          :fields="fields"
          :can-copy="canCopy"
          :can-paste="canPaste"
          :disabled="!connected"
          :active="active"
          :server-invalid="errorField === 'filter'"
          @update:model-value="emit('edit', 'filter', $event)"
          @run="run"
        />
        <div class="mongo-query-actions">
          <div v-if="$slots.tools" class="mongo-query-tools">
            <slot name="tools" />
          </div>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            type="button"
            :label="t('Chen.Reset')"
            :disabled="!connected || busy || !canReset"
            data-mongo-reset
            @click="emit('reset')"
          />
          <UButton
            size="xs"
            type="button"
            :label="busy ? t('Chen.Stop') : t('Chen.Query')"
            :icon="busy ? 'i-lucide-square' : 'i-lucide-play'"
            :trailing-icon="succeeded && !busy ? 'i-lucide-check' : undefined"
            :title="runTitle"
            :disabled="busy ? !connected || !active : !runnable"
            data-mongo-find
            @click="busy ? emit('stop') : run()"
          />
          <UButton
            type="button"
            size="xs"
            variant="ghost"
            :color="optionsState === 'error' ? 'error' : optionsState === 'configured' ? 'success' : 'neutral'"
            :icon="optionsState === 'error' ? 'i-lucide-circle-alert' : undefined"
            :trailing-icon="optionsOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
            :aria-expanded="optionsOpen"
            :aria-controls="optionsId"
            :title="optionsTitle"
            :data-state="optionsState"
            data-mongo-options
            @click="toggleOptions"
          >
            {{ t("Chen.MongoEditor.Options") }}
            <span v-if="firstOptionError" class="mongo-option-count">{{ labels[firstOptionError] }}</span>
            <span v-else-if="configuredCount" class="mongo-option-count">{{ configuredCount }}</span>
          </UButton>
          <slot name="library" />
        </div>
      </div>
      <div v-if="optionsOpen" :id="optionsId" class="mongo-option-region" @keydown="shortcut">
        <div class="mongo-option-grid">
          <label
            v-for="option in options"
            :key="option.key"
            class="mongo-option"
            :class="{ 'mongo-numeric': numeric(option.key) }"
            :data-field="option.key"
          >
            <span>{{ labels[option.key] }}</span>
            <div class="mongo-option-input">
              <UInput
                v-if="numeric(option.key)"
                :model-value="draft[option.key]"
                size="xs"
                type="text"
                inputmode="numeric"
                class="w-full"
                :ui="{ base: 'h-7 tabular-nums' }"
                :disabled="!connected"
                :aria-label="labels[option.key]"
                :aria-invalid="isMongoFieldInvalid(option.key, draft[option.key]) || errorField === option.key"
                :aria-describedby="
                  isMongoFieldInvalid(option.key, draft[option.key]) ? optionsId + option.key : undefined
                "
                :data-mongo-option="option.key"
                :placeholder="option.example"
                autocomplete="off"
                spellcheck="false"
                @update:model-value="emit('edit', option.key, String($event))"
              />
              <UTextarea
                v-else
                :model-value="draft[option.key]"
                :rows="1"
                autoresize
                :maxrows="4"
                size="xs"
                variant="none"
                class="w-full"
                :ui="{ base: 'mongo-expression font-ui-mono' }"
                :disabled="!connected"
                :aria-label="labels[option.key]"
                :aria-invalid="isMongoFieldInvalid(option.key, draft[option.key]) || errorField === option.key"
                :aria-describedby="
                  isMongoFieldInvalid(option.key, draft[option.key]) ? optionsId + option.key : undefined
                "
                :data-mongo-option="option.key"
                :placeholder="option.example"
                autocomplete="off"
                spellcheck="false"
                @update:model-value="emit('edit', option.key, String($event))"
              />
              <p
                v-if="isMongoFieldInvalid(option.key, draft[option.key])"
                :id="optionsId + option.key"
                class="px-1.5 text-xs text-error"
                aria-live="polite"
              >
                {{ numeric(option.key) ? t("Chen.MongoDetails.IntegerRequired") : t("Chen.MongoDetails.CheckSyntax") }}
              </p>
            </div>
          </label>
        </div>
        <slot name="option-tools" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.mongo-query-shell {
  container-type: inline-size;
  flex: none;
  min-width: 0;
  padding: 0.5rem 0.625rem;
  border-bottom: 1px solid var(--ui-border);
}
.mongo-query-box {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  background: var(--editor-background);
  padding: 0.375rem 0.625rem;
  font-size: 0.8125rem;
}
.mongo-query-row {
  display: grid;
  grid-template-columns: 6.125rem minmax(0, 1fr) max-content;
  align-items: start;
  gap: 0.375rem;
}
.mongo-query-leading,
.mongo-query-actions,
.mongo-query-tools {
  display: flex;
  align-items: center;
  min-height: 1.875rem;
  gap: 0.375rem;
}
.mongo-query-leading,
.mongo-option > span {
  font-weight: 600;
}
.mongo-query-actions {
  justify-content: flex-end;
}
.mongo-query-tools {
  gap: 0.125rem;
  padding-inline-end: 0.5rem;
  margin-inline-end: 0.125rem;
  border-inline-end: 1px solid var(--ui-border);
}
.mongo-query-actions > button {
  min-height: 1.75rem;
}
.mongo-option-count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.mongo-option-region {
  max-height: 40vh;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.25rem 0.125rem 0.125rem;
}
.mongo-option-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(7rem, 16%) minmax(12rem, 23%);
  gap: 0.25rem 0.75rem;
  align-items: start;
}
.mongo-option {
  display: grid;
  grid-template-columns: 6rem minmax(0, 1fr);
  gap: 0.375rem;
  align-items: baseline;
  min-width: 0;
}
.mongo-option[data-field="projection"],
.mongo-option[data-field="hint"] {
  grid-column: 1 / -1;
}
.mongo-option[data-field="sort"] {
  grid-column: span 2;
}
.mongo-numeric {
  grid-template-columns: auto minmax(0, 1fr);
}
.mongo-option > span {
  overflow-wrap: anywhere;
}
.mongo-option-input {
  min-width: 0;
}
.mongo-option :deep(.mongo-expression) {
  border: 1px solid transparent;
  border-radius: var(--ui-radius);
  background: transparent;
  color: var(--ui-text);
  min-height: 1.75rem;
  line-height: 1.25rem;
  padding: 0.1875rem 0.375rem;
  font-size: 0.8125rem;
  resize: none;
}
.mongo-option :deep(.mongo-expression:placeholder-shown) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mongo-option :deep(.mongo-expression:hover) {
  border-color: var(--ui-border);
}
.mongo-option :deep(.mongo-expression:focus) {
  border-color: var(--ui-primary);
  outline: none;
}
.mongo-option :deep([aria-invalid="true"]) {
  outline: 1px solid var(--ui-error);
  outline-offset: -1px;
}
@container (min-width: 35.01rem) {
  .mongo-option[data-field="maxTimeMS"],
  .mongo-option[data-field="limit"] {
    grid-template-columns: 8.25rem minmax(0, 1fr);
  }
  .mongo-numeric > span {
    text-align: end;
  }
}
@container (max-width: 45rem) {
  .mongo-query-row {
    grid-template-columns: 6.125rem minmax(0, 1fr);
  }
  .mongo-query-actions {
    grid-column: 1 / -1;
    flex-wrap: wrap;
  }
  .mongo-query-tools {
    margin-inline-end: auto;
    padding-inline-end: 0;
    border-inline-end: 0;
  }
}
@container (max-width: 35rem) {
  .mongo-option-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .mongo-option[data-field="collation"] {
    grid-column: 1 / -1;
  }
  .mongo-option[data-field="sort"] {
    grid-column: span 1;
  }
  .mongo-numeric {
    grid-template-columns: auto minmax(0, 1fr);
  }
}
@container (max-width: 28rem) {
  .mongo-query-row {
    grid-template-columns: max-content minmax(0, 1fr);
    column-gap: 0.375rem;
  }
  .mongo-option-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .mongo-option,
  .mongo-numeric {
    grid-template-columns: min(8.25rem, 50%) minmax(0, 1fr);
  }
  .mongo-query-box {
    padding-inline: 0.375rem;
  }
}
</style>
