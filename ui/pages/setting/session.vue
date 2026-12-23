<script setup lang="ts">
import type { CharsetType } from "~/types";

import { useRdpResolutionPreference } from "~/composables/useRdpResolutionPreference";
import { useSettingManager } from "~/composables/useSettingManager";
import { requestNotificationPermission } from "~/composables/useTerminalAlarms";
import {
  clearTerminalCommandHistory,
  getAuthenticatedTerminalCommandHistoryScope
} from "~/composables/useTerminalCommandHistory";
import { message as lionMessages } from "~/lion/locales/modules";
import { keyboardLayoutOptions } from "~/lion/utils/keyboard";
import { completionSourceOptions } from "~/shared/terminalCompletion";
import { useUserInfoStore } from "~/store/modules/userInfo";

const { t, locale } = useI18n();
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
const {
  charset,
  backspaceAsCtrlH,
  rightClickQuickPaste,
  terminalInputCompatibility,
  terminalOscNotifications,
  terminalHibernateDelay,
  terminalCommandSuggestionsEnabled,
  terminalCompletionMode,
  terminalCompletionSources,
  terminalUnreadOutput,
  setTerminalCompletionSource,
  setTerminalCompletionMode,
  setTerminalUnreadOutput,
  setCharsetPreference,
  setBackspacePreference,
  setRightClickQuickPaste,
  setTerminalInputCompatibility,
  setTerminalOscNotifications,
  setTerminalHibernateDelay,
  setTerminalCommandSuggestionsEnabled
} = useSettingManager();
const oscNotificationsBlocked = ref(false);

async function setOscNotifications(enabled: boolean) {
  oscNotificationsBlocked.value = false;
  if (enabled && !(await requestNotificationPermission())) {
    oscNotificationsBlocked.value = true;
    return;
  }
  setTerminalOscNotifications(enabled);
}

const hibernateDelayItems = computed(() => {
  const seconds = new Intl.NumberFormat(locale.value.replace("_", "-"), { style: "unit", unit: "second" });
  const minutes = new Intl.NumberFormat(locale.value.replace("_", "-"), { style: "unit", unit: "minute" });
  return [
    { value: 0, label: t("Setting.Disable") },
    ...[5, 30].map((value) => ({ value, label: seconds.format(value) })),
    ...[60, 300, 600].map((value) => ({ value, label: minutes.format(value / 60) }))
  ];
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

const commandHistoryCleared = ref(false);
let commandHistoryFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

onBeforeUnmount(() => {
  if (commandHistoryFeedbackTimer) clearTimeout(commandHistoryFeedbackTimer);
});

const commandSuggestionsEnabled = computed<boolean>({
  get: () => terminalCommandSuggestionsEnabled.value ?? true,
  set: (value: boolean) => setTerminalCommandSuggestionsEnabled(!!value)
});

async function clearCommandHistory() {
  const scope = commandHistoryScope.value;
  if (!scope || clearingCommandHistory.value) return;
  clearingCommandHistory.value = true;
  try {
    await clearTerminalCommandHistory(scope);
    commandHistoryConfirmOpen.value = false;
    commandHistoryCleared.value = true;
    if (commandHistoryFeedbackTimer) clearTimeout(commandHistoryFeedbackTimer);
    commandHistoryFeedbackTimer = setTimeout(() => {
      commandHistoryCleared.value = false;
    }, 1600);
  } finally {
    clearingCommandHistory.value = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <SettingsSection :title="t('Setting.TerminalSettings')">
      <SettingsGroup>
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

        <SettingsRow
          :title="t('Setting.TerminalInputCompatibility')"
          :description="t('Setting.TerminalInputCompatibilityDescription')"
        >
          <USwitch
            :model-value="terminalInputCompatibility"
            :aria-label="t('Setting.TerminalInputCompatibility')"
            @update:model-value="setTerminalInputCompatibility($event)"
          />
        </SettingsRow>

        <SettingsRow
          :title="t('Setting.TerminalOscNotifications')"
          :description="t('Setting.TerminalOscNotificationsDescription')"
        >
          <USwitch
            :model-value="terminalOscNotifications"
            :aria-label="t('Setting.TerminalOscNotifications')"
            @update:model-value="void setOscNotifications($event)"
          />
          <template v-if="oscNotificationsBlocked" #feedback>
            <p class="text-xs text-error">{{ t("Setting.TerminalAlarmNotificationsBlocked") }}</p>
          </template>
        </SettingsRow>

        <SettingsRow :title="t('Setting.TerminalHibernate')" :description="t('Setting.TerminalHibernateDescription')">
          <USelect
            :model-value="terminalHibernateDelay"
            :items="hibernateDelayItems"
            :aria-label="t('Setting.TerminalHibernate')"
            size="sm"
            class="w-48"
            @update:model-value="setTerminalHibernateDelay(Number($event))"
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          :title="t('Setting.TerminalCommandSuggestions')"
          :description="t('Setting.TerminalCommandSuggestionsDescription')"
        >
          <USwitch v-model="commandSuggestionsEnabled" :aria-label="t('Setting.TerminalCommandSuggestions')" />
        </SettingsRow>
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
        <div class="flex justify-end px-4 py-3">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            class="shrink-0"
            :class="commandHistoryCleared ? 'settings-log-pop' : undefined"
            :disabled="!commandHistoryScope"
            @click="commandHistoryConfirmOpen = true"
          >
            <Transition name="settings-log-label" mode="out-in">
              <span :key="String(commandHistoryCleared)" class="inline-flex items-center gap-1.5">
                <UIcon v-if="commandHistoryCleared" name="i-lucide-check" class="size-3.5" />
                {{
                  commandHistoryCleared
                    ? t("Setting.TerminalCommandHistoryCleared")
                    : t("Setting.ClearTerminalCommandHistory")
                }}
              </span>
            </Transition>
          </UButton>
        </div>
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          :title="t('Setting.TerminalUnreadOutput')"
          :description="t('Setting.TerminalUnreadOutputDescription')"
        >
          <USwitch
            :model-value="terminalUnreadOutput"
            :aria-label="t('Setting.TerminalUnreadOutput')"
            @update:model-value="setTerminalUnreadOutput($event)"
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>

    <SettingsTerminalHighlightRules />

    <SettingsTerminalAlarmRules />

    <SettingsSection :title="t('Setting.RemoteDesktop')">
      <SettingsGroup>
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

        <SettingsRow
          :title="t('Setting.RdpPrintersRedirect')"
          :description="t('Setting.RdpPrintersRedirectDescription')"
        >
          <USwitch
            v-model="selectedPrintersRedirect"
            :disabled="graphicsBusy"
            :aria-label="t('Setting.RdpPrintersRedirect')"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup :title="t('Setting.LocalRdpClient')" :description="t('Setting.RdpLocalClientDescription')">
        <SettingsRow :title="t('Setting.RdpColorQuality')">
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

        <SettingsRow :title="t('Setting.RdpSmartSize')">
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

        <template v-if="hasXPack">
          <SettingsRow :title="t('Setting.RdpFullScreen')">
            <USwitch v-model="selectedFullScreen" :disabled="graphicsBusy" :aria-label="t('Setting.RdpFullScreen')" />
          </SettingsRow>
          <SettingsRow :title="t('Setting.RdpMultiScreen')">
            <USwitch v-model="selectedMultiScreen" :disabled="graphicsBusy" :aria-label="t('Setting.RdpMultiScreen')" />
          </SettingsRow>
          <SettingsRow :title="t('Setting.RdpDrivesRedirect')">
            <USwitch
              v-model="selectedDrivesRedirect"
              :disabled="graphicsBusy"
              :aria-label="t('Setting.RdpDrivesRedirect')"
            />
          </SettingsRow>
        </template>
      </SettingsGroup>
    </SettingsSection>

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
