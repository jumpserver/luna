<script setup lang="ts">
defineProps<{ label: string; text: string }>();
const { t } = useI18n();
</script>

<template>
  <UTooltip
    :delay-duration="150"
    :ui="{ content: 'h-auto max-w-[min(24rem,calc(100vw-2rem))]' }"
  >
    <UButton
      type="button"
      color="neutral"
      variant="ghost"
      size="xs"
      icon="i-lucide-info"
      :aria-label="[label, t('DesktopMenu.Help')].join(' · ')"
    />
    <template #content>
      <span class="whitespace-normal wrap-anywhere">{{ text }}</span>
    </template>
  </UTooltip>
</template>
