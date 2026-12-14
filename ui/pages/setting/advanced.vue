<script setup lang="ts">
import { desktopInvoke, desktopListen } from "~/shared/desktop/bridge";

definePageMeta({
  middleware: () => {
    if (!isDesktopRuntime()) return navigateTo("/setting/appearance", { replace: true });
  }
});

interface FfmpegPluginStatus {
  installed: boolean;
  installing: boolean;
  version: string;
  size: number;
  downloadSize: number;
  license: string;
}

interface FfmpegPluginProgress {
  status: "downloading" | "installed" | "error";
  progress: number;
  error?: string;
}

const { t } = useI18n();
const { addErrorToast } = useErrorToast();
const toast = useToast();
const { debugLog, setDebugLog, clearLogs, copyLogs, downloadLogs, clearFeedback, copyFeedback, downloadFeedback } =
  useDebugLog();

const logActionIcon = (feedback: typeof clearFeedback.value) => {
  if (feedback === "done") return "i-lucide-check";
  if (feedback === "empty") return "i-lucide-minus";
  return undefined;
};

const logActionLabel = (feedback: typeof clearFeedback.value, idle: string, done: string) => {
  if (feedback === "done") return done;
  if (feedback === "empty") return t("Setting.LogsEmpty");
  return idle;
};
const debugLogEnabled = computed({
  get: () => debugLog.value,
  set: (value: boolean) => setDebugLog(value)
});

const ffmpegStatus = ref<FfmpegPluginStatus | null>(null);
const ffmpegProgress = ref(0);
const ffmpegBusy = ref(false);
let unlistenFfmpegProgress: (() => void) | undefined;
let disposed = false;

const formatMegabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`;

const refreshFfmpegStatus = async () => {
  if (!isDesktopRuntime()) return;
  ffmpegStatus.value = await desktopInvoke<FfmpegPluginStatus>("get_ffmpeg_plugin_status");
};

const installFfmpeg = async () => {
  ffmpegBusy.value = true;
  ffmpegProgress.value = 0;
  try {
    ffmpegStatus.value = await desktopInvoke<FfmpegPluginStatus>("install_ffmpeg_plugin");
    toast.add({ title: t("Setting.FfmpegInstallSuccess"), color: "success", icon: "i-lucide-check" });
  } catch (error) {
    addErrorToast({
      title: t("Setting.FfmpegInstallFailed"),
      description: error instanceof Error ? error.message : String(error),
      icon: "line-md:close-circle"
    });
  } finally {
    ffmpegBusy.value = false;
    await refreshFfmpegStatus();
  }
};

const uninstallFfmpeg = async () => {
  ffmpegBusy.value = true;
  try {
    ffmpegStatus.value = await desktopInvoke<FfmpegPluginStatus>("uninstall_ffmpeg_plugin");
    ffmpegProgress.value = 0;
    toast.add({ title: t("Setting.FfmpegUninstallSuccess"), color: "success", icon: "i-lucide-trash-2" });
  } catch (error) {
    addErrorToast({
      title: t("Setting.FfmpegUninstallFailed"),
      description: error instanceof Error ? error.message : String(error),
      icon: "line-md:close-circle"
    });
  } finally {
    ffmpegBusy.value = false;
  }
};

onMounted(async () => {
  if (!isDesktopRuntime()) return;
  await refreshFfmpegStatus();
  if (disposed) return;
  unlistenFfmpegProgress = await desktopListen<FfmpegPluginProgress>("ffmpeg-plugin-progress", (event) => {
    ffmpegProgress.value = event.payload.progress || 0;
  });
  if (disposed) unlistenFfmpegProgress();
});

onBeforeUnmount(() => {
  disposed = true;
  unlistenFfmpegProgress?.();
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <SettingsGroup v-if="isDesktopRuntime() && ffmpegStatus" :divided="false">
      <SettingsRow
        :title="t('Setting.FfmpegPlugin')"
        :description="t('Setting.FfmpegPluginDescription', { size: formatMegabytes(ffmpegStatus.downloadSize) })"
      >
        <template #title-suffix>
          <UBadge :color="ffmpegStatus.installed ? 'success' : 'neutral'" variant="soft" size="sm">
            {{ ffmpegStatus.installed ? t("Setting.Installed") : t("Setting.NotInstalled") }}
          </UBadge>
        </template>
        <template #detail>
          <p class="mt-1 text-xs text-dimmed">
            FFmpeg {{ ffmpegStatus.version }} · {{ ffmpegStatus.license }}
            <template v-if="ffmpegStatus.installed">· {{ formatMegabytes(ffmpegStatus.size) }}</template>
          </p>
        </template>
        <UButton
          v-if="!ffmpegStatus.installed"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-download"
          :loading="ffmpegBusy"
          :label="t('Setting.DownloadFfmpeg')"
          @click="installFfmpeg"
        />
        <UButton
          v-else
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-trash-2"
          :loading="ffmpegBusy"
          :label="t('Setting.UninstallFfmpeg')"
          @click="uninstallFfmpeg"
        />
      </SettingsRow>

      <div v-if="ffmpegBusy" class="flex items-center gap-3 px-4 pb-4">
        <UProgress :model-value="ffmpegProgress" size="sm" class="flex-1" />
        <span class="w-10 text-right text-xs tabular-nums text-muted">{{ ffmpegProgress }}%</span>
      </div>
    </SettingsGroup>

    <SettingsGroup v-if="isDesktopRuntime()" :divided="false">
      <SettingsRow :title="t('Setting.DebugLog')" :description="t('Setting.DebugLogDescription')">
        <USwitch v-model="debugLogEnabled" :aria-label="t('Setting.DebugLog')" />
      </SettingsRow>
      <div class="flex flex-wrap justify-end gap-2 px-4 pb-4">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          class="shrink-0"
          :class="clearFeedback !== 'idle' ? 'settings-log-pop' : undefined"
          @click="clearLogs"
        >
          <Transition name="settings-log-label" mode="out-in">
            <span :key="clearFeedback" class="inline-flex items-center gap-1.5">
              <UIcon v-if="logActionIcon(clearFeedback)" :name="logActionIcon(clearFeedback)!" class="size-3.5" />
              {{ logActionLabel(clearFeedback, t("Setting.ClearLogs"), t("Setting.LogsCleared")) }}
            </span>
          </Transition>
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          class="shrink-0"
          :class="copyFeedback !== 'idle' ? 'settings-log-pop' : undefined"
          @click="copyLogs"
        >
          <Transition name="settings-log-label" mode="out-in">
            <span :key="copyFeedback" class="inline-flex items-center gap-1.5">
              <UIcon v-if="logActionIcon(copyFeedback)" :name="logActionIcon(copyFeedback)!" class="size-3.5" />
              {{ logActionLabel(copyFeedback, t("Setting.CopyLogs"), t("Setting.LogsCopied")) }}
            </span>
          </Transition>
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          class="shrink-0"
          :class="downloadFeedback !== 'idle' ? 'settings-log-pop' : undefined"
          @click="downloadLogs"
        >
          <Transition name="settings-log-label" mode="out-in">
            <span :key="downloadFeedback" class="inline-flex items-center gap-1.5">
              <UIcon v-if="logActionIcon(downloadFeedback)" :name="logActionIcon(downloadFeedback)!" class="size-3.5" />
              {{ logActionLabel(downloadFeedback, t("Setting.DownloadLogs"), t("Setting.LogsDownloaded")) }}
            </span>
          </Transition>
        </UButton>
      </div>
    </SettingsGroup>
  </div>
</template>
