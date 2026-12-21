<script setup lang="ts">
import type { TerminalAlarmRule } from "~/shared/terminalAlarms";

type PatternFields = Pick<TerminalAlarmRule, "pattern" | "caseSensitive">;

const props = defineProps<{ rule: PatternFields; placeholder: string; autofocus?: boolean }>();
const emit = defineEmits<{ update: [patch: Partial<PatternFields>] }>();

const MAX_PATTERN_LENGTH = 200;

const { t } = useI18n();
</script>

<template>
  <UInput
    :model-value="props.rule.pattern"
    :placeholder="props.placeholder"
    :maxlength="MAX_PATTERN_LENGTH"
    :aria-label="t('Setting.TerminalRulePattern')"
    :autofocus="props.autofocus"
    size="sm"
    class="min-w-48 flex-1"
    :ui="{ base: 'font-mono', trailing: 'pe-1' }"
    @update:model-value="emit('update', { pattern: String($event) })"
  >
    <template #trailing>
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-case-sensitive"
        :class="props.rule.caseSensitive ? 'bg-[var(--app-hover-strong)]' : ''"
        :title="t('koko.search.caseSensitive')"
        :aria-label="t('koko.search.caseSensitive')"
        :aria-pressed="props.rule.caseSensitive"
        @click="emit('update', { caseSensitive: !props.rule.caseSensitive })"
      />
    </template>
  </UInput>
</template>
