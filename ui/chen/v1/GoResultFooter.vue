<script setup lang="ts">
import type { GoBrowseRequest, GoQueryPageRequest, GoSession } from "./api";
import type { GoResultLoadingSettings, QueryWorkspaceTab } from "./workspace";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { executionActive } from "./api";
import { editDirty } from "./dataEditing";
import { hasMoreResultRows, lastPageOffset, resultLoadingLocked } from "./workspace";
const props = defineProps<{ query: QueryWorkspaceTab; session: GoSession; awaitingRefresh?: boolean }>();
const emit = defineEmits<{
  browse: [request: GoBrowseRequest];
  queryPage: [request: GoQueryPageRequest];
  cached: [];
  loadMore: [];
  rows: [id: string, offset: number];
  loadingSettings: [settings: GoResultLoadingSettings];
}>();
const { t } = useI18n();
const table = computed(() => !!props.query.browseObject);
const browse = computed(() => (table.value ? props.query.rows?.browse : undefined));
const page = computed(() => (table.value ? undefined : props.query.rows?.query_page));
const database = computed(() => page.value?.mode === "database");
const server = computed(() => (browse.value?.supported ? browse.value : database.value ? page.value : undefined));
const locked = computed(() => props.session.state !== "ready" || resultLoadingLocked(props.query));
const paged = computed(() => database.value || props.query.loadingSettings.mode === "page");
const size = computed(() => server.value?.page_size || props.query.loadingSettings.batchSize);
const offset = computed(() => server.value?.offset ?? props.query.rows?.offset ?? 0);
// Cache size is not a table count. Only use a server count for the result it belongs to.
const total = computed(() => {
  if (!server.value) return table.value ? undefined : props.query.rows?.total_rows.toString();
  const count = table.value ? props.query.browseCount : props.query.queryCount;
  return count && count.source_result_id === props.query.rows?.id && /^\d+$/.test(count.total)
    ? count.total
    : undefined;
});
const truncatedCache = computed(() => !server.value && props.query.rows?.truncated);
const pages = computed(() =>
  total.value === undefined
    ? undefined
    : String((BigInt(total.value) + BigInt(size.value) - 1n) / BigInt(size.value) || 1n)
);
const last = computed(() =>
  lastPageOffset(total.value, size.value, server.value?.max_offset ?? Number.MAX_SAFE_INTEGER)
);
const summary = computed(() => {
  const count = props.query.rows?.rows.length || 0;
  if (!count) return t("Chen.GoV1EmptyRows");
  if (!paged.value)
    return !table.value || total.value === undefined
      ? t("Chen.GoBrowseLoaded", { rows: count })
      : `${t("Chen.RowsShownTotal", { shown: count, total: total.value })} · ${t("Chen.GoBrowseContinuous")}`;
  const range = { first: offset.value + 1, last: offset.value + count };
  return total.value === undefined
    ? t("Chen.GoTableRange", range)
    : t("Chen.RowRange", { ...range, total: total.value + (truncatedCache.value ? "+" : "") });
});
const duration = computed(() => {
  const execution = props.query.resultExecution;
  if (!execution?.started_at || !execution.finished_at) return "";
  const ms = Date.parse(execution.finished_at) - Date.parse(execution.started_at);
  return !Number.isFinite(ms) || ms < 0 ? "" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
});
const modes = computed(() => [
  {
    label: t("Chen.GoQueryPageCache"),
    icon: "i-lucide-table-2",
    type: "checkbox" as const,
    checked: !database.value,
    disabled: locked.value || !database.value || !props.query.cachedResult,
    onSelect: () => {
      if (!locked.value && database.value && props.query.cachedResult) emit("cached");
    }
  },
  {
    label: t("Chen.GoQueryPageDatabase"),
    icon: "i-lucide-database",
    type: "checkbox" as const,
    checked: database.value,
    disabled: locked.value || database.value || !page.value?.supported,
    description: page.value?.supported ? undefined : page.value?.reason,
    onSelect: () => request("page", 0)
  }
]);
const sizes = computed(() =>
  [...new Set([50, 100, 200, 500, 1000, size.value])]
    .filter((value) => value > 0 && value <= (server.value?.max_page_size || page.value?.max_page_size || 1000))
    .sort((a, b) => a - b)
    .map((value) => ({
      label: t(paged.value ? "Chen.GoResultPageSize" : "Chen.GoResultBatchSize", { size: value }),
      value
    }))
);
function request(action: "page" | "count", target = 0) {
  if (locked.value || !page.value?.supported || !props.query.rows) return;
  emit("queryPage", {
    source_result_id: props.query.rows.id,
    action,
    offset: target,
    page_size: size.value
  });
}
const next = computed(() => {
  const source = server.value;
  if (!source) return props.query.rows?.next_offset;
  const target = offset.value + size.value;
  return source.has_more && target <= source.max_offset ? target : undefined;
});
const countForLastPage = computed(() => {
  const source = server.value;
  return (
    source &&
    total.value === undefined &&
    offset.value + size.value <= source.max_offset &&
    (table.value ? source.has_more === true : source.has_more !== false)
  );
});
const lastPageSource = ref<string>();
function navigate(target: number | undefined) {
  if (locked.value || !props.query.rows || target === undefined || !Number.isSafeInteger(target) || target < 0) return;
  if (server.value && target > server.value.max_offset) return;
  if (database.value) request("page", target);
  else if (browse.value?.supported) emit("browse", { source_result_id: props.query.rows.id, offset: target });
  else emit("rows", props.query.rows.id, target);
}
function count() {
  if (locked.value || !props.query.rows) return;
  if (database.value) request("count");
  else if (browse.value?.supported) emit("browse", { source_result_id: props.query.rows.id, action: "count" });
}
function goToLastPage() {
  if (last.value !== null) navigate(last.value);
  else if (countForLastPage.value && !locked.value) {
    lastPageSource.value = props.query.rows?.id;
    count();
  }
}
// A count may arrive on SSE before its HTTP submission releases the controls.
watch(
  [() => props.query.rows?.id, total, locked, paged, () => props.query.error, () => props.session.state],
  ([id, count, busy, isPaged, error, state]) => {
    if (!lastPageSource.value) return;
    if (lastPageSource.value !== id || !isPaged || error || state !== "ready") {
      lastPageSource.value = undefined;
      return;
    }
    if (busy) return;
    lastPageSource.value = undefined;
    if (count !== undefined && last.value !== null && last.value !== offset.value) navigate(last.value);
  }
);
function changeSize(value: unknown) {
  if (locked.value || typeof value !== "number" || !sizes.value.some((item) => item.value === value)) return;
  emit("loadingSettings", { mode: props.query.loadingSettings.mode, batchSize: value });
}
</script>

<template>
  <div
    v-if="query.rows"
    :data-chen-browse-footer="table ? '' : undefined"
    :data-chen-result-navigation="table ? undefined : ''"
    :data-continuous-status="paged ? undefined : ''"
    role="group"
    :aria-label="t(table ? 'Chen.GoBrowseFilter' : 'Chen.GoQueryPageMode')"
    class="flex min-h-9 min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-default px-2 py-1 text-xs"
  >
    <UDropdownMenu v-if="!table" :items="modes" :content="{ align: 'start', side: 'top' }">
      <UButton
        :icon="database ? 'i-lucide-database' : 'i-lucide-table-2'"
        trailing-icon="i-lucide-chevron-down"
        :label="t(database ? 'Chen.GoQueryPageDatabase' : 'Chen.GoQueryPageCache')"
        :title="t(database ? 'Chen.GoQueryPageDatabaseHint' : 'Chen.GoQueryPageCacheHint')"
        :aria-label="t('Chen.GoQueryPageMode')"
        :disabled="locked"
        size="xs"
        color="neutral"
        variant="ghost"
      />
    </UDropdownMenu>
    <span
      class="min-w-0 tabular-nums wrap-anywhere text-muted"
      :data-browse-range="table ? '' : undefined"
      :data-result-range="table ? undefined : ''"
      :title="browse?.supported && !browse.stable ? t('Chen.GoBrowseUnstable') : undefined"
    >
      {{ summary }}
      <template v-if="table && duration">· {{ t("Chen.Elapsed", { duration }) }}</template>
    </span>
    <span v-if="database && query.rows.truncated" class="text-warning" :title="t('Chen.GoQueryPageBudget')">
      {{ t("Chen.GoQueryPageTruncated") }}
    </span>
    <UButton
      v-if="browse?.supported && total === undefined"
      size="xs"
      color="neutral"
      variant="ghost"
      class="shrink-0"
      :label="t('Chen.GoTableCount')"
      :loading="query.executionBrowse?.action === 'count' && locked"
      :disabled="locked"
      @click="count"
    />
    <template v-if="!paged">
      <span
        v-if="query.loadingRows || (executionActive(query.execution) && query.executionBrowse?.action === 'append')"
        class="text-muted"
      >
        {{ t("Chen.GoBrowseLoadingMore") }}
      </span>
      <span v-else-if="awaitingRefresh" class="text-warning">{{ t("Chen.RefreshRequired") }}</span>
      <span v-else-if="editDirty(query.edit) || query.edit.refreshRequired" class="text-warning">
        {{ t("Chen.GoBrowseScrollDirty") }}
      </span>
      <span v-else-if="query.loadMoreFailed || query.resultLoadError" class="text-warning">
        {{ t("Chen.GoBrowseLoadMoreFailed") }}
      </span>
      <span v-else-if="query.rows.browse?.limit_reached === 'rows'" class="text-warning">
        {{ t("Chen.GoBrowseCacheLimit", { rows: query.rows.browse.max_loaded_rows }) }}
      </span>
      <span v-else-if="query.rows.truncated && !hasMoreResultRows(query)" class="text-warning">
        {{ t("Chen.GoBrowseCacheStopped") }}
      </span>
      <span v-else-if="!hasMoreResultRows(query)" class="text-muted">
        {{ t(query.rows.browse?.supported ? "Chen.GoBrowseEnd" : "Chen.GoBrowseCacheEnd") }}
      </span>
      <UButton
        v-if="hasMoreResultRows(query)"
        size="xs"
        color="neutral"
        variant="ghost"
        class="ml-auto"
        :label="t(query.loadMoreFailed || query.resultLoadError ? 'Chen.GoBrowseRetryMore' : 'Chen.GoBrowseLoadMore')"
        :disabled="locked"
        @click="emit('loadMore')"
      />
    </template>
    <!-- Paged controls are disabled for the same reasons; say why instead of only greying them out. -->
    <span v-else-if="awaitingRefresh" class="min-w-0 truncate text-warning">{{ t("Chen.RefreshRequired") }}</span>
    <span
      v-else-if="editDirty(query.edit) || query.edit.refreshRequired"
      class="min-w-0 truncate text-warning"
      :title="t('Chen.GoBrowseScrollDirty')"
    >
      {{ t("Chen.GoBrowseScrollDirty") }}
    </span>
    <div class="ml-auto flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap">
      <USelect
        size="xs"
        variant="none"
        :model-value="size"
        :items="sizes"
        :disabled="locked"
        :aria-label="t(paged ? 'Chen.GoBrowseSize' : 'Chen.GoBrowseBatchSize')"
        @update:model-value="changeSize"
      />
      <template v-if="paged">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevrons-left"
          :aria-label="t('Chen.FirstPage')"
          :title="t('Chen.FirstPage')"
          :disabled="locked || offset === 0"
          @click="navigate(0)"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevron-left"
          :aria-label="t('Chen.PreviousPage')"
          :title="t('Chen.PreviousPage')"
          :disabled="locked || offset === 0"
          @click="navigate(Math.max(0, offset - size))"
        />
        <span class="min-w-10 text-center tabular-nums" :data-browse-page="table ? '' : undefined">
          {{ Math.floor(offset / size) + 1 }}
          <template v-if="pages !== undefined">/ {{ pages }}</template>
        </span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevron-right"
          :aria-label="t('Chen.NextPage')"
          :title="t('Chen.NextPage')"
          :disabled="locked || next === undefined"
          @click="navigate(next)"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-chevrons-right"
          :aria-label="t('Chen.LastPage')"
          :title="t('Chen.LastPage')"
          :disabled="locked || (table && !server) || (last === null ? !countForLastPage : last <= offset)"
          @click="goToLastPage"
        />
      </template>
    </div>
  </div>
</template>
