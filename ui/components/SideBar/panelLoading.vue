<script setup lang="ts">
defineProps<{ spinner?: boolean }>();
</script>

<template>
  <div class="panel-loading grid h-full place-items-center">
    <UIcon v-if="spinner" name="i-lucide-loader-circle" class="sidebar-icon animate-spin" />
    <AppLoadingDots v-else class="sidebar-icon relative -top-[10%]" />
  </div>
</template>
