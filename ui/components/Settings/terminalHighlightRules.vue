<script setup lang="ts">
import type { TerminalHighlightRule } from "~/shared/terminalHighlights";

import { useSettingManager } from "~/composables/useSettingManager";
import {
  compileTerminalHighlightPattern,
  compileTerminalHighlightRules,
  createTerminalHighlightRule,
  findTerminalHighlightSpans
} from "~/shared/terminalHighlights";

type ColorKey = "foreground" | "background";

const SWATCHES = [
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#06b6d4",
  "#3b82f6",
  "#a855f7",
  "#ec4899",
  "#7f1d1d",
  "#713f12",
  "#14532d",
  "#1e3a8a"
];
const PREVIEW_TEXT = "10:42:07 ERROR Connection refused by 10.0.0.12, WARN retrying in 5s: java.io.IOException";

const { t } = useI18n();
const { terminalHighlightRules, setTerminalHighlightRules } = useSettingManager();
const previewText = ref(PREVIEW_TEXT);
const addedRuleId = ref("");

const matchOptions = computed(() => [
  { key: "caseSensitive" as const, icon: "i-lucide-case-sensitive", label: t("koko.search.caseSensitive") },
  { key: "regex" as const, icon: "i-lucide-regex", label: t("koko.search.regex") }
]);

const colorControls = computed(() => [
  {
    key: "foreground" as ColorKey,
    icon: "i-lucide-baseline",
    fallback: "#ef4444",
    add: t("Setting.HighlightTextColor"),
    remove: t("Setting.RemoveHighlightTextColor")
  },
  {
    key: "background" as ColorKey,
    icon: "i-lucide-paint-bucket",
    fallback: "#7f1d1d",
    add: t("Setting.HighlightBackgroundColor"),
    remove: t("Setting.RemoveHighlightBackgroundColor")
  }
]);

const updateRule = (id: string, patch: Partial<TerminalHighlightRule>) =>
  setTerminalHighlightRules(
    terminalHighlightRules.value.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule))
  );

const toggleOption = (rule: TerminalHighlightRule, key: "caseSensitive" | "regex") =>
  updateRule(rule.id, key === "regex" ? { regex: !rule.regex } : { caseSensitive: !rule.caseSensitive });

const setColor = (id: string, key: ColorKey, color: string | null) =>
  updateRule(id, key === "foreground" ? { foreground: color } : { background: color });

function addRule() {
  const rule = createTerminalHighlightRule(SWATCHES[terminalHighlightRules.value.length % 8]);
  addedRuleId.value = rule.id;
  setTerminalHighlightRules([...terminalHighlightRules.value, rule]);
}

const removeRule = (id: string) =>
  setTerminalHighlightRules(terminalHighlightRules.value.filter((rule) => rule.id !== id));

const isInvalid = (rule: TerminalHighlightRule) =>
  rule.regex && rule.pattern !== "" && !compileTerminalHighlightPattern(rule);

const previewSegments = computed(() => {
  const text = previewText.value;
  const segments: Array<{ text: string; style?: Record<string, string> }> = [];
  let index = 0;
  for (const span of findTerminalHighlightSpans(text, compileTerminalHighlightRules(terminalHighlightRules.value))) {
    if (span.start > index) segments.push({ text: text.slice(index, span.start) });
    const style: Record<string, string> = {};
    if (span.rule.foreground) style.color = span.rule.foreground;
    if (span.rule.background) style.backgroundColor = span.rule.background;
    segments.push({ text: text.slice(span.start, span.end), style });
    index = span.end;
  }
  if (index < text.length) segments.push({ text: text.slice(index) });
  return segments;
});
</script>

<template>
  <SettingsSection
    :title="t('Setting.TerminalHighlightRules')"
    :description="t('Setting.TerminalHighlightRulesDescription')"
  >
    <template #actions>
      <UButton icon="i-lucide-plus" color="neutral" variant="outline" size="sm" @click="addRule">
        {{ t("Setting.AddHighlightRule") }}
      </UButton>
    </template>

    <SettingsGroup>
      <p v-if="terminalHighlightRules.length === 0" class="px-4 py-3 text-xs text-muted">
        {{ t("Setting.NoHighlightRules") }}
      </p>

      <div v-for="rule in terminalHighlightRules" :key="rule.id" class="flex flex-wrap items-start gap-2 px-4 py-3">
        <USwitch
          class="mt-1.5"
          :model-value="rule.enabled"
          :aria-label="t('Setting.EnableHighlightRule')"
          @update:model-value="updateRule(rule.id, { enabled: $event })"
        />

        <div class="min-w-48 flex-1">
          <UInput
            :model-value="rule.pattern"
            placeholder="ERROR"
            :aria-label="t('Setting.HighlightPattern')"
            :color="isInvalid(rule) ? 'error' : 'neutral'"
            :highlight="isInvalid(rule)"
            :autofocus="rule.id === addedRuleId"
            size="sm"
            class="w-full"
            :ui="{ base: 'font-mono', trailing: 'gap-0.5 pe-1' }"
            @update:model-value="updateRule(rule.id, { pattern: String($event) })"
          >
            <template #trailing>
              <UButton
                v-for="option in matchOptions"
                :key="option.key"
                color="neutral"
                variant="ghost"
                size="xs"
                :icon="option.icon"
                :class="rule[option.key] ? 'bg-[var(--app-hover-strong)]' : ''"
                :title="option.label"
                :aria-label="option.label"
                :aria-pressed="rule[option.key]"
                @click="toggleOption(rule, option.key)"
              />
            </template>
          </UInput>
          <p v-if="isInvalid(rule)" class="mt-1 text-xs text-error">{{ t("Setting.HighlightInvalidRegex") }}</p>
        </div>

        <div v-for="control in colorControls" :key="control.key" class="flex items-center">
          <template v-if="rule[control.key]">
            <ColorPicker
              compact
              :model-value="rule[control.key] || ''"
              :colors="SWATCHES"
              @update:model-value="setColor(rule.id, control.key, $event)"
            />
            <UTooltip :text="control.remove">
              <UButton
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="control.remove"
                @click="setColor(rule.id, control.key, null)"
              />
            </UTooltip>
          </template>
          <UTooltip v-else :text="control.add">
            <UButton
              :icon="control.icon"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              :aria-label="control.add"
              @click="setColor(rule.id, control.key, control.fallback)"
            />
          </UTooltip>
        </div>

        <UTooltip :text="t('Setting.DeleteHighlightRule')">
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="sm"
            square
            :aria-label="t('Setting.DeleteHighlightRule')"
            @click="removeRule(rule.id)"
          />
        </UTooltip>
      </div>

      <div v-if="terminalHighlightRules.length > 0" class="space-y-2 px-4 py-3">
        <p class="text-xs font-medium text-muted">{{ t("Setting.HighlightPreview") }}</p>
        <UInput
          v-model="previewText"
          size="sm"
          class="w-full"
          :ui="{ base: 'font-mono' }"
          :aria-label="t('Setting.HighlightPreview')"
        />
        <pre
          class="whitespace-pre-wrap break-all rounded-[length:var(--app-radius)] bg-[var(--terminal-background)] px-3 py-2 font-mono text-xs text-[var(--terminal-foreground)]"
        ><span v-for="(segment, index) in previewSegments" :key="index" :style="segment.style">{{ segment.text }}</span></pre>
      </div>
    </SettingsGroup>
  </SettingsSection>
</template>
