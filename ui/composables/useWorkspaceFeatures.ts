import type { Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { computed, onScopeDispose, shallowRef, watch } from "vue";
import { getPublicSettings } from "~/composables/useApiRequest";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { useLocalCodex } from "~/composables/useLocalCodex";
import { setWorkspaceAiEnabled } from "~/shared/aiAvailability";
import { connectionRequestsEnabled } from "~/utils/connection";

export const workspacePublicSettings = shallowRef<Awaited<ReturnType<typeof getPublicSettings>>>();

// Read once per authenticated context, then refresh when returning from system settings.
// This runs in app.vue so web, desktop and standalone asset windows share the policy.
export function useWorkspaceFeatures(authReady: Ref<boolean>) {
  useLocalCodex(authReady);
  const userInfoStore = useUserInfoStore();
  const sessionReady = useClientSessionReady(() => userInfoStore.currentAccountId);
  const context = computed(() =>
    authReady.value && userInfoStore.loggedIn
      ? JSON.stringify([userInfoStore.currentSite, userInfoStore.currentAccountId, userInfoStore.orgId])
      : ""
  );
  let generation = 0;
  let pending: Promise<void> | null = null;

  function refresh() {
    if (!context.value || !sessionReady.value) return Promise.resolve();
    if (pending) return pending;
    const currentGeneration = generation;
    const request = getPublicSettings()
      .then((settings) => {
        if (generation !== currentGeneration) return;
        workspacePublicSettings.value = settings;
        setWorkspaceAiEnabled(settings.CHAT_AI_ENABLED === true);
        userInfoStore.canRequestConnection = connectionRequestsEnabled(settings);
        userInfoStore.setCommandExecutionEnabled(settings.SECURITY_COMMAND_EXECUTION === true);
      })
      .catch(() => {
        if (generation !== currentGeneration) return;
        workspacePublicSettings.value = undefined;
        setWorkspaceAiEnabled(false);
        userInfoStore.canRequestConnection = false;
        userInfoStore.setCommandExecutionEnabled(false);
      })
      .finally(() => {
        if (pending === request) pending = null;
      });
    pending = request;
    return request;
  }

  watch(
    [context, sessionReady],
    ([currentContext], previous) => {
      generation += 1;
      pending = null;
      if (currentContext !== previous?.[0]) {
        workspacePublicSettings.value = undefined;
        setWorkspaceAiEnabled(false);
        userInfoStore.canRequestConnection = undefined;
      }
      void refresh();
    },
    { immediate: true, flush: "sync" }
  );
  useEventListener("focus", refresh);
  useEventListener(
    () => globalThis.document,
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") void refresh();
    }
  );
  onScopeDispose(() => {
    generation += 1;
    workspacePublicSettings.value = undefined;
    userInfoStore.canRequestConnection = undefined;
    setWorkspaceAiEnabled(false);
  });

  return { refresh };
}
