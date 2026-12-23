<script setup lang="ts">
defineProps<{ loading: boolean }>();
</script>

<template>
  <UButton
    color="neutral"
    variant="ghost"
    size="xs"
    class="sidebar-icon-button size-6 justify-center p-0"
    :disabled="loading"
    :aria-busy="loading"
    :aria-label="$t('ToolTips.Refresh')"
  >
    <!-- Match Lina's list-refresh glyph at the sidebar's standard action size. -->
    <svg
      class="sidebar-icon"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M17 10A7 7 0 1 1 10 3c1.96 0 3.83.78 5.24 2.13L17 6.89M17 3v3.89h-3.89" />
    </svg>
  </UButton>
</template>
