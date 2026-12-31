<script setup lang="ts">
import { desktopInvoke } from "~/shared/desktop/bridge";

const { t } = useI18n();
const { openSettings } = useSettingsWindow();
const measurement = ref<{ milliseconds: number | null }>();
const checking = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

async function measure() {
  clearTimeout(timer);
  if (checking.value || document.hidden || disposed) return;
  checking.value = true;
  try {
    measurement.value = await desktopInvoke<{ milliseconds: number | null } | undefined>("private_access_latency");
  } catch {
    measurement.value = undefined;
  } finally {
    checking.value = false;
  }
  if (measurement.value && !disposed && !document.hidden) timer = setTimeout(measure, 30000);
}

onMounted(() => {
  document.addEventListener("visibilitychange", measure);
  void measure();
});
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", measure);
});
</script>

<template>
  <UTooltip v-if="measurement" :text="t('PrivateAccess.ProbeHint')">
    <UButton
      variant="soft"
      size="xs"
      :color="measurement.milliseconds == null ? 'warning' : 'success'"
      :icon="measurement.milliseconds == null ? 'i-lucide-wifi-off' : 'i-lucide-activity'"
      class="h-5 shrink-0 gap-1 px-1.5 text-2xs tabular-nums"
      :aria-label="t('PrivateAccess.ProbeHint')"
      @click="openSettings('/setting/network')"
    >
      <span class="hidden lg:inline">{{ t("PrivateAccess.Latency") }}</span>
      {{ measurement.milliseconds == null ? t("UserProfile.Invalid") : `${measurement.milliseconds} ms` }}
    </UButton>
  </UTooltip>
</template>
