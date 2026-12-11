<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string;
    description?: string;
    help?: string;
    fluid?: boolean;
  }>(),
  {
    fluid: false
  }
);
</script>

<template>
  <div
    class="settings-row grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-2 px-4 py-3"
    :class="{ 'settings-row--fluid': fluid }"
  >
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-x-2">
        <p class="text-sm font-medium text-highlighted">
          {{ title }}
          <UTooltip v-if="help" :text="help" :ui="{ content: 'h-auto max-w-sm whitespace-pre-line' }">
            <UButton
              icon="i-lucide-circle-help"
              color="neutral"
              variant="link"
              size="xs"
              :aria-label="help"
              class="ml-1 inline-flex p-0 align-middle"
            />
          </UTooltip>
        </p>
        <slot name="title-suffix" />
      </div>
      <p v-if="description" class="mt-0.5 text-xs leading-5 text-muted">{{ description }}</p>
      <slot name="detail" />
    </div>
    <div class="settings-row__control flex min-w-0 items-center justify-end [&>*]:max-w-full"><slot /></div>
    <div v-if="$slots.action" class="settings-row__action min-w-0 justify-self-end"><slot name="action" /></div>
    <div v-if="$slots.feedback" class="settings-row__feedback min-w-0 break-words empty:hidden">
      <slot name="feedback" />
    </div>
  </div>
</template>

<style scoped>
@container settings (min-width: 42rem) {
  .settings-row {
    grid-template-columns: minmax(0, 1fr) var(--settings-action-column, 0px) minmax(
        0,
        var(--settings-control-column, max-content)
      );
  }

  .settings-row--fluid {
    --settings-control-column: 1fr;
  }

  .settings-row__control {
    grid-area: 1 / 3;
  }

  .settings-row__action {
    grid-area: 1 / 2;
  }

  .settings-row__feedback {
    grid-column: 3;
  }
}
</style>
