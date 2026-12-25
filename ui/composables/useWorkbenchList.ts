import type { Ref } from "vue";
import { refDebounced } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

export function useWorkbenchList<T>(
  load: (params: { limit: number; offset: number; search?: string }) => Promise<{ count: number; results: T[] }>,
  filter?: Ref<string>,
  limit = 20
) {
  const search = ref("");
  const term = refDebounced(search, 250);
  const page = ref(1);
  const count = ref(0);
  const rows = shallowRef<T[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  const revision = ref(0);
  const refresh = () => {
    revision.value++;
  };
  const query = computed(() => JSON.stringify([term.value.trim(), filter?.value]));
  watch(query, () => {
    page.value = 1;
  });
  watch(
    [page, query, revision],
    async ([current], _, onCleanup) => {
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      loading.value = true;
      failed.value = false;
      rows.value = [];
      try {
        const result = await load({
          limit,
          offset: (current - 1) * limit,
          ...(term.value.trim() ? { search: term.value.trim() } : {})
        });
        if (stale) return;
        count.value = result.count;
        const last = Math.max(1, Math.ceil(count.value / limit));
        if (current > last) page.value = last;
        else rows.value = result.results;
      } catch {
        if (!stale) failed.value = true;
      } finally {
        if (!stale) loading.value = false;
      }
    },
    { immediate: true }
  );
  return { search, page, limit, count, rows, loading, failed, refresh };
}
