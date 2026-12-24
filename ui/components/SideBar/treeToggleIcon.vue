<script setup lang="ts">
import TreeNodeLoadingIcon from "~/icons/TreeNodeLoadingIcon.vue";

defineProps<{ open?: boolean; loading?: boolean }>();
</script>

<template>
  <TreeNodeLoadingIcon v-if="loading" class="app-tree-toggle-icon sidebar-icon-sm" />
  <UIcon
    v-else
    name="i-lucide-chevron-right"
    class="app-tree-toggle-icon sidebar-icon-sm transition-transform duration-100 ease-out motion-reduce:transition-none"
    :class="open ? 'rotate-90' : ''"
  />
</template>
