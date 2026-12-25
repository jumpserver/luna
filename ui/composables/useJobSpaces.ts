import { apiRequest } from "~/composables/useApiRequest";
import { spaceRef } from "~/utils/workbenchRoutes";
import type { JobSpace } from "~/utils/workbenchRoutes";

export function useJobSpaces(scope: Ref<string>, enabled: Ref<boolean>, orgId: Ref<string>) {
  const spaces = shallowRef<JobSpace[]>([]);
  const failed = ref(false);
  const revision = ref(0);
  watch(
    [scope, enabled, revision],
    async ([key, allowed], _, onCleanup) => {
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      spaces.value = [];
      failed.value = false;
      if (!key || !allowed) return;
      try {
        const result: JobSpace[] = [];
        while (true) {
          const data = await apiRequest<JobSpace[] | { count: number; results: JobSpace[] }>({
            method: "GET",
            orgId: orgId.value,
            path: "/api/v1/workspaces/my-workspaces/",
            query: { limit: 100, offset: result.length }
          });
          if (stale) return;
          if (Array.isArray(data)) {
            result.push(...data);
            break;
          }
          result.push(...data.results);
          if (!data.results.length || result.length >= data.count) break;
        }
        if (!result.length) failed.value = true;
        if (!stale)
          spaces.value = result.sort((a, b) => Number(spaceRef(b) === "personal") - Number(spaceRef(a) === "personal"));
      } catch {
        if (!stale) failed.value = true;
      }
    },
    { immediate: true }
  );
  const findSpace = (id?: string) => spaces.value.find((space) => spaceRef(space) === id);
  async function resolveSpace(id: string) {
    if (findSpace(id) || id === "personal" || !spaces.value.length) return;
    const current = spaces.value;
    // Administrators can follow links to teams they do not belong to.
    const team = await apiRequest<JobSpace>({
      method: "GET",
      path: `/api/v1/workspaces/my-workspaces/${encodeURIComponent(id)}/`,
      orgId: orgId.value
    }).catch(() => null);
    if (team && current === spaces.value && spaceRef(team) === id) spaces.value = [...current, team];
  }
  return { spaces, findSpace, resolveSpace, spaceError: failed, reloadSpaces: () => revision.value++ };
}
