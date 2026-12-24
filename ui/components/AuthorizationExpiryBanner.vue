<script setup lang="ts">
const { remainingSeconds, refresh } = useAuthorizationExpiry();
const { t } = useI18n();

const formatted = computed(() => {
  const total = remainingSeconds.value ?? 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const minuteText = String(minutes).padStart(2, "0");
  const secondText = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${minuteText}:${secondText}` : `${minuteText}:${secondText}`;
});

function refreshOnVisible() {
  if (document.visibilityState === "visible") void refresh();
}

onMounted(() => {
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refreshOnVisible);
});

onBeforeUnmount(() => {
  window.removeEventListener("focus", refresh);
  document.removeEventListener("visibilitychange", refreshOnVisible);
});
</script>

<template>
  <div
    v-if="remainingSeconds !== null"
    class="pointer-events-none fixed inset-x-0 top-3 z-[760] flex justify-center px-4"
    role="status"
    aria-live="polite"
    :aria-atomic="false"
  >
    <div
      class="pointer-events-auto flex items-center gap-2 rounded-[length:var(--app-radius)] bg-[var(--app-surface-overlay)] px-4 py-2 text-sm font-medium text-warning shadow-[var(--theme-shadow-soft)] ring-1 ring-warning/40 backdrop-blur-md"
    >
      <UIcon
        :name="remainingSeconds === 0 ? 'i-lucide-shield-alert' : 'i-lucide-clock-alert'"
        class="size-4 shrink-0"
      />
      <span v-if="remainingSeconds === 0" class="font-semibold">
        {{ t("AuthorizationExpiry.Expired") }}
      </span>
      <template v-else>
        <span class="font-semibold">{{ t("AuthorizationExpiry.Title") }}</span>
        <span class="tabular-nums" role="timer" aria-live="off" data-reka-toast-announce-exclude>
          {{ t("AuthorizationExpiry.Countdown", { time: formatted }) }}
        </span>
      </template>
    </div>
  </div>
</template>
