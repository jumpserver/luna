import { getAuthorizationExpiry } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";

const TICK_INTERVAL_MS = 1_000;
const POLL_INTERVAL_MS = 60_000;

export function useAuthorizationExpiry() {
  const userInfoStore = useUserInfoStore();
  const { loggedIn } = storeToRefs(userInfoStore);
  const { authReady } = useAuthSession();

  const expiresAt = ref<number | null>(null);
  const serverOffsetMs = ref(0);
  const warningMinutes = ref(0);
  const permissionName = ref<string | null>(null);
  const nowMs = ref(Date.now());
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let loadGeneration = 0;

  const active = computed(() => Boolean(loggedIn.value && authReady.value));
  const context = computed(() =>
    active.value ? JSON.stringify([userInfoStore.currentSite, userInfoStore.currentAccountId]) : ""
  );

  const remainingSeconds = computed<number | null>(() => {
    if (!active.value || expiresAt.value === null || warningMinutes.value <= 0) return null;
    const remainingMs = expiresAt.value - (nowMs.value + serverOffsetMs.value);
    if (remainingMs > warningMinutes.value * 60_000) return null;
    return Math.max(0, Math.ceil(remainingMs / 1000));
  });

  function reset() {
    expiresAt.value = null;
    warningMinutes.value = 0;
    permissionName.value = null;
  }

  function clearTimers() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function syncTimers() {
    clearTimers();
    if (!active.value) return;
    pollTimer = setInterval(() => void load(), POLL_INTERVAL_MS);
    tickTimer = setInterval(() => {
      nowMs.value = Date.now();
    }, TICK_INTERVAL_MS);
  }

  async function load() {
    if (!active.value || !context.value) return;
    const token = ++loadGeneration;
    try {
      const data = await getAuthorizationExpiry();
      if (token !== loadGeneration) return;
      const serverNowMs = Date.parse(data.server_time);
      const nextExpiryMs = data.expires_at ? Date.parse(data.expires_at) : null;
      warningMinutes.value = Number(data.warning_minutes) || 0;
      permissionName.value = data.permission_name || null;
      expiresAt.value = nextExpiryMs !== null && Number.isFinite(nextExpiryMs) ? nextExpiryMs : null;
      if (Number.isFinite(serverNowMs)) serverOffsetMs.value = serverNowMs - Date.now();
      nowMs.value = Date.now();
    } catch {
      // Keep the last known deadline; auth failures are handled by apiRequest.
    }
  }

  watch(
    active,
    (value) => {
      if (!value) reset();
      syncTimers();
    },
    { immediate: true }
  );

  watch(
    context,
    ([currentContext], previous) => {
      loadGeneration += 1;
      if (currentContext !== previous?.[0]) reset();
      if (currentContext) void load();
    },
    { immediate: true, flush: "sync" }
  );

  onScopeDispose(() => {
    loadGeneration += 1;
    clearTimers();
  });

  return {
    remainingSeconds,
    warningMinutes,
    permissionName,
    refresh: load
  };
}
