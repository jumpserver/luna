<script setup lang="ts">
import type { CharsetType } from "~/types";
import { useRdpResolutionPreference } from "~/composables/useRdpResolutionPreference";

import { useSettingManager } from "~/composables/useSettingManager";
import {
  clearTerminalCommandHistory,
  getAuthenticatedTerminalCommandHistoryScope
} from "~/composables/useTerminalCommandHistory";
import { message as lionMessages } from "~/lion/locales/modules";
import { keyboardLayoutOptions } from "~/lion/utils/keyboard";
import { desktopInvoke, desktopListen } from "~/shared/desktop/bridge";
import { completionSourceOptions } from "~/shared/terminalCompletion";
import { useUserInfoStore } from "~/store/modules/userInfo";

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

const { t, locale } = useI18n();
const settingManager = useSettingManager();
const { addErrorToast } = useErrorToast();
const userInfoStore = useUserInfoStore();
const { currentSite, currentUser, loggedIn } = storeToRefs(userInfoStore);
const commandHistoryScope = computed(() =>
  getAuthenticatedTerminalCommandHistoryScope({
    authenticated: loggedIn.value,
    site: currentSite.value,
    userId: currentUser.value?.userId || ""
  })
);
const commandHistoryConfirmOpen = ref(false);
const clearingCommandHistory = ref(false);
const toast = useToast();
const {
  charset,
  backspaceAsCtrlH,
  rightClickQuickPaste,
  terminalCommandSuggestionsEnabled,
  terminalCompletionMode,
  terminalCompletionSources,
  setTerminalCompletionSource,
  setTerminalCompletionMode,
  setCharsetPreference,
  setBackspacePreference,
  setRightClickQuickPaste,
  setTerminalCommandSuggestionsEnabled
} = settingManager;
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

const charsetItems = computed(() => {
  return [
    {
      label: t("Setting.Default"),
      id: "default"
    },
    {
      label: "UTF-8",
      id: "utf8"
    },
    {
      label: "GBK",
      id: "gbk"
    },
    {
      label: "GBK2312",
      id: "gb2312"
    },
    {
      label: "IOS-8859-1",
      id: "ios-8859-1"
    }
  ];
});

const resolutionItems = computed(() => {
  return [
    {
      label: t("Setting.Auto"),
      id: "auto"
    },
    {
      label: "1024x768",
      id: "1024x768"
    },
    {
      label: "1366x768",
      id: "1366x768"
    },
    {
      label: "1600x900",
      id: "1600x900"
    },
    {
      label: "1920x1080",
      id: "1920x1080"
    }
  ];
});

const colorQualityItems = computed(() => [
  { label: t("Setting.RdpColorQuality8"), id: "8" },
  { label: t("Setting.RdpColorQuality16"), id: "16" },
  { label: t("Setting.RdpColorQuality24"), id: "24" },
  { label: t("Setting.RdpColorQuality32"), id: "32" }
]);

const smartSizeItems = computed(() => [
  { label: t("Setting.Disable"), id: "0" },
  { label: t("Setting.Enable"), id: "1" }
]);

const keyboardHookItems = computed(() => [
  { label: t("Setting.RdpKeyboardHookLocal"), id: "0" },
  { label: t("Setting.RdpKeyboardHookRemote"), id: "1" },
  { label: t("Setting.RdpKeyboardHookFullScreen"), id: "2" }
]);

const keyboardLayoutItems = computed(() => {
  const messages = lionMessages[locale.value as keyof typeof lionMessages] || lionMessages.en;
  return keyboardLayoutOptions.map((option) => ({ value: String(option.value), label: messages[option.label] }));
});

const selectedCharset = computed<CharsetType>({
  get: () => (charset.value as CharsetType) || "default",
  set: (value) => setCharsetPreference((value || "default") as CharsetType)
});

const {
  resolution: selectedResolution,
  keyboardLayout: selectedKeyboardLayout,
  busy: graphicsBusy,
  colorQuality: selectedColorQuality,
  smartSize: selectedSmartSize,
  fullScreen: selectedFullScreen,
  multiScreen: selectedMultiScreen,
  drivesRedirect: selectedDrivesRedirect,
  printersRedirect: selectedPrintersRedirect,
  keyboardHook: selectedKeyboardHook
} = useRdpResolutionPreference();
const hasXPack = computed(() => currentUser.value?.xpackLicenseValid === true);

const selectedEnabled = computed<boolean>({
  get: () => backspaceAsCtrlH.value ?? false,
  set: (value: boolean) => setBackspacePreference(!!value)
});

const selectedRightClickQuickPaste = computed<boolean>({
  get: () => rightClickQuickPaste.value ?? true,
  set: (value: boolean) => setRightClickQuickPaste(!!value)
});

const ffmpegStatus = ref<FfmpegPluginStatus | null>(null);
const ffmpegProgress = ref(0);
const ffmpegBusy = ref(false);
let unlistenFfmpegProgress: (() => void) | undefined;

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

const commandHistoryFeedback = ref<"idle" | "done" | "empty">("idle");
let commandHistoryFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(async () => {
  if (!isDesktopRuntime()) return;
  await refreshFfmpegStatus();
  unlistenFfmpegProgress = await desktopListen<FfmpegPluginProgress>("ffmpeg-plugin-progress", (event) => {
    ffmpegProgress.value = event.payload.progress || 0;
  });
});

onBeforeUnmount(() => {
  unlistenFfmpegProgress?.();
  if (commandHistoryFeedbackTimer) clearTimeout(commandHistoryFeedbackTimer);
});

const commandSuggestionsEnabled = computed<boolean>({
  get: () => terminalCommandSuggestionsEnabled.value ?? true,
  set: (value: boolean) => setTerminalCommandSuggestionsEnabled(!!value)
});

const flashCommandHistoryFeedback = (next: "done" | "empty") => {
  commandHistoryFeedback.value = next;
  if (commandHistoryFeedbackTimer) clearTimeout(commandHistoryFeedbackTimer);
  commandHistoryFeedbackTimer = setTimeout(() => {
    commandHistoryFeedback.value = "idle";
  }, 1600);
};

async function clearCommandHistory() {
  const scope = commandHistoryScope.value;
  if (!scope || clearingCommandHistory.value) return;
  clearingCommandHistory.value = true;
  try {
    await clearTerminalCommandHistory(scope);
    commandHistoryConfirmOpen.value = false;
    flashCommandHistoryFeedback("done");
  } finally {
    clearingCommandHistory.value = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <SettingsGroup>
      <SettingsRow :title="t('Common.Language')">
        <LanguageSelect />
      </SettingsRow>

      <SettingsRow :title="t('Setting.Charset')" :description="t('Setting.CharsetDescription')">
        <USelect
          v-model="selectedCharset"
          :items="charsetItems"
          value-key="id"
          :aria-label="t('Setting.Charset')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.TerminalBackspace')" :description="t('Setting.TerminalBackspaceDescription')">
        <USwitch v-model="selectedEnabled" :aria-label="t('Setting.TerminalBackspace')" />
      </SettingsRow>

      <SettingsRow
        :title="t('Setting.TerminalRightClickPaste')"
        :description="t('Setting.TerminalRightClickPasteDescription')"
      >
        <USwitch v-model="selectedRightClickQuickPaste" :aria-label="t('Setting.TerminalRightClickPaste')" />
      </SettingsRow>
    </SettingsGroup>

    <SettingsGroup :title="t('Setting.RemoteDesktop')">
      <SettingsRow :title="t('RightPanel.KeyboardLayout')">
        <USelect
          v-model="selectedKeyboardLayout"
          :loading="graphicsBusy"
          :disabled="graphicsBusy"
          :items="keyboardLayoutItems"
          :aria-label="t('RightPanel.KeyboardLayout')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.Resolution')" :description="t('Setting.ResolutionDescription')">
        <USelect
          v-model="selectedResolution"
          :loading="graphicsBusy"
          :disabled="graphicsBusy"
          :items="resolutionItems"
          value-key="id"
          :aria-label="t('Setting.Resolution')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.RdpColorQuality')" :description="t('Setting.RdpLocalClientDescription')">
        <USelect
          v-model="selectedColorQuality"
          :loading="graphicsBusy"
          :disabled="graphicsBusy"
          :items="colorQualityItems"
          value-key="id"
          :aria-label="t('Setting.RdpColorQuality')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.RdpSmartSize')" :description="t('Setting.RdpLocalClientDescription')">
        <USelect
          v-model="selectedSmartSize"
          :loading="graphicsBusy"
          :disabled="graphicsBusy"
          :items="smartSizeItems"
          value-key="id"
          :aria-label="t('Setting.RdpSmartSize')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.RdpKeyboardHook')" :description="t('Setting.RdpKeyboardHookDescription')">
        <USelect
          v-model="selectedKeyboardHook"
          :loading="graphicsBusy"
          :disabled="graphicsBusy"
          :items="keyboardHookItems"
          value-key="id"
          :aria-label="t('Setting.RdpKeyboardHook')"
          size="sm"
          class="w-48"
        />
      </SettingsRow>

      <SettingsRow :title="t('Setting.RdpPrintersRedirect')" :description="t('Setting.RdpPrintersRedirectDescription')">
        <USwitch
          v-model="selectedPrintersRedirect"
          :disabled="graphicsBusy"
          :aria-label="t('Setting.RdpPrintersRedirect')"
        />
      </SettingsRow>

      <template v-if="hasXPack">
        <SettingsRow :title="t('Setting.RdpFullScreen')" :description="t('Setting.RdpLocalClientDescription')">
          <USwitch v-model="selectedFullScreen" :disabled="graphicsBusy" :aria-label="t('Setting.RdpFullScreen')" />
        </SettingsRow>
        <SettingsRow :title="t('Setting.RdpMultiScreen')" :description="t('Setting.RdpLocalClientDescription')">
          <USwitch v-model="selectedMultiScreen" :disabled="graphicsBusy" :aria-label="t('Setting.RdpMultiScreen')" />
        </SettingsRow>
        <SettingsRow :title="t('Setting.RdpDrivesRedirect')" :description="t('Setting.RdpLocalClientDescription')">
          <USwitch
            v-model="selectedDrivesRedirect"
            :disabled="graphicsBusy"
            :aria-label="t('Setting.RdpDrivesRedirect')"
          />
        </SettingsRow>
      </template>
    </SettingsGroup>

    <SettingsGroup v-if="isDesktopRuntime() && ffmpegStatus" :divided="false" padded>
      <div class="flex items-start justify-between gap-6">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <p class="text-sm font-medium text-highlighted">{{ t("Setting.FfmpegPlugin") }}</p>
            <UBadge :color="ffmpegStatus.installed ? 'success' : 'neutral'" variant="soft" size="sm">
              {{ ffmpegStatus.installed ? t("Setting.Installed") : t("Setting.NotInstalled") }}
            </UBadge>
          </div>
          <p class="mt-1 text-xs leading-5 text-muted">
            {{ t("Setting.FfmpegPluginDescription", { size: formatMegabytes(ffmpegStatus.downloadSize) }) }}
          </p>
          <p class="mt-1 text-xs text-dimmed">
            FFmpeg {{ ffmpegStatus.version }} · {{ ffmpegStatus.license }}
            <template v-if="ffmpegStatus.installed">· {{ formatMegabytes(ffmpegStatus.size) }}</template>
          </p>
        </div>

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
      </div>

      <div v-if="ffmpegBusy" class="mt-4 flex items-center gap-3">
        <UProgress :value="ffmpegProgress" size="sm" class="flex-1" />
        <span class="w-10 text-right text-xs tabular-nums text-muted">{{ ffmpegProgress }}%</span>
      </div>
    </SettingsGroup>

    <SettingsGroup :divided="false" padded>
      <div class="flex items-start justify-between gap-6">
        <div class="min-w-0">
          <p class="text-sm font-medium text-highlighted">{{ t("Setting.TerminalCommandSuggestions") }}</p>
          <p class="mt-1 text-xs leading-5 text-muted">{{ t("Setting.TerminalCommandSuggestionsDescription") }}</p>
        </div>
        <USwitch v-model="commandSuggestionsEnabled" :aria-label="t('Setting.TerminalCommandSuggestions')" />
      </div>
      <SettingsRow v-if="commandSuggestionsEnabled" :title="t('Setting.CompletionDisplay')">
        <USelect
          :model-value="terminalCompletionMode"
          :items="[
            { value: 'inline' as const, label: t('Setting.CompletionInline') },
            { value: 'list' as const, label: t('Setting.CompletionList') }
          ]"
          :aria-label="t('Setting.CompletionDisplay')"
          size="sm"
          class="w-48"
          @update:model-value="setTerminalCompletionMode($event)"
        />
      </SettingsRow>
      <SettingsRow v-if="commandSuggestionsEnabled" :title="t('Setting.CompletionSources')">
        <div class="flex flex-wrap gap-3">
          <UCheckbox
            v-for="source in completionSourceOptions"
            :key="source.value"
            :label="t(source.label)"
            :model-value="terminalCompletionSources[source.value] !== false"
            @update:model-value="setTerminalCompletionSource(source.value, $event === true)"
          />
        </div>
      </SettingsRow>
      <div class="mt-3 flex flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          class="shrink-0"
          :class="commandHistoryFeedback !== 'idle' ? 'settings-log-pop' : undefined"
          :disabled="!commandHistoryScope"
          @click="commandHistoryConfirmOpen = true"
        >
          <Transition name="settings-log-label" mode="out-in">
            <span :key="commandHistoryFeedback" class="inline-flex items-center gap-1.5">
              <UIcon
                v-if="logActionIcon(commandHistoryFeedback)"
                :name="logActionIcon(commandHistoryFeedback)!"
                class="size-3.5"
              />
              {{
                logActionLabel(
                  commandHistoryFeedback,
                  t("Setting.ClearTerminalCommandHistory"),
                  t("Setting.TerminalCommandHistoryCleared")
                )
              }}
            </span>
          </Transition>
        </UButton>
      </div>
    </SettingsGroup>

    <SettingsGroup v-if="isDesktopRuntime()" :divided="false" padded>
      <div class="flex items-start justify-between gap-6">
        <div class="min-w-0">
          <p class="text-sm font-medium text-highlighted">{{ t("Setting.DebugLog") }}</p>
          <p class="mt-1 text-xs leading-5 text-muted">{{ t("Setting.DebugLogDescription") }}</p>
        </div>
        <USwitch v-model="debugLogEnabled" :aria-label="t('Setting.DebugLog')" />
      </div>
      <div class="mt-3 flex flex-wrap justify-end gap-2">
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

    <UModal
      v-model:open="commandHistoryConfirmOpen"
      :title="t('Setting.ClearTerminalCommandHistory')"
      :description="t('Setting.ClearTerminalCommandHistoryConfirm')"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('Common.Cancel')"
            @click="commandHistoryConfirmOpen = false"
          />
          <UButton
            color="error"
            :loading="clearingCommandHistory"
            :label="t('Common.Confirm')"
            @click="clearCommandHistory"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
