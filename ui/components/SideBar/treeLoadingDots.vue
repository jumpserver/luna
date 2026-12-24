<script setup lang="ts">
defineProps<{ parentLevel?: number; batchMode?: boolean }>();
</script>

<template>
  <div
    aria-hidden="true"
    class="tree-loading-row app-tree-row pointer-events-none flex items-center gap-1"
    :style="{ paddingLeft: `${10 + ((parentLevel || 0) + 1) * 14}px` }"
  >
    <span class="app-tree-icon-slot shrink-0" />
    <span v-if="batchMode" class="app-tree-icon-slot shrink-0" />
    <AppLoadingDots class="tree-loading-dots app-tree-icon-slot sidebar-icon-muted" />
  </div>
</template>
