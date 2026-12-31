<script setup lang="ts">
defineProps<{ loading: boolean; failed: boolean; count: number; limit: number; empty: boolean }>();
defineEmits<{ refresh: [] }>();
const page = defineModel<number>("page", { required: true });
const { t } = useI18n();
</script>

<template>
  <section class="workbench-section">
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <slot name="actions" />
      <UButton
        class="ml-auto"
        variant="ghost"
        color="neutral"
        icon="i-lucide-refresh-cw"
        :aria-label="t('Common.Refresh')"
        :loading="loading"
        @click="$emit('refresh')"
      />
    </div>
    <div v-if="loading" class="workbench-empty"><AppLoadingDots /></div>
    <div v-else-if="failed" class="workbench-empty">
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="outline"
        :label="t('UserProfile.Retry')"
        @click="$emit('refresh')"
      />
    </div>
    <div v-else-if="empty" class="workbench-empty">{{ t("Common.NoData") }}</div>
    <template v-else>
      <div class="overflow-x-auto"><slot /></div>
      <UPagination
        v-if="count > limit"
        v-model:page="page"
        :total="count"
        :items-per-page="limit"
        :sibling-count="0"
        size="xs"
        class="mt-3 flex justify-end"
      />
    </template>
  </section>
</template>

<style>
.workbench-table {
  width: 100%;
  white-space: nowrap;
  font-size: var(--text-sm);
  text-align: start;
}
.workbench-table :is(td, th) {
  text-align: start;
  padding: 0.25rem 0.5rem;
  height: calc(2em + 0.5rem);
  border-bottom: 1px solid var(--app-border);
}
.workbench-table th {
  font-weight: 500;
  color: var(--app-muted);
  font-size: var(--text-xs);
}
.workbench-table tbody tr:hover {
  background: var(--app-hover-soft);
}
.workbench-table tbody tr:last-child td {
  border-bottom: 0;
}
</style>
