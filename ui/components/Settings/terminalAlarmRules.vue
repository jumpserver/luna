<script setup lang="ts">
import type { TerminalAlarmRule } from "~/shared/terminalAlarms";

import { useSettingManager } from "~/composables/useSettingManager";
import { createTerminalAlarmRule } from "~/shared/terminalAlarms";
import { isDesktopRuntime } from "~/utils/runtime";

const { t } = useI18n();
const { terminalAlarmRules, terminalAlarmNotifications, setTerminalAlarmRules, setTerminalAlarmNotifications } =
  useSettingManager();
const addedRuleId = ref("");
const notificationsBlocked = ref(false);

const updateRule = (id: string, patch: Partial<TerminalAlarmRule>) =>
  setTerminalAlarmRules(terminalAlarmRules.value.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));

function addRule() {
  const rule = createTerminalAlarmRule();
  addedRuleId.value = rule.id;
  setTerminalAlarmRules([...terminalAlarmRules.value, rule]);
}

const removeRule = (id: string) => setTerminalAlarmRules(terminalAlarmRules.value.filter((rule) => rule.id !== id));

async function setNotifications(enabled: boolean) {
  notificationsBlocked.value = false;
  if (enabled && !isDesktopRuntime()) {
    const permission = typeof Notification === "undefined" ? "denied" : await Notification.requestPermission();
    if (permission !== "granted") {
      notificationsBlocked.value = true;
      return;
    }
  }
  setTerminalAlarmNotifications(enabled);
}
</script>

<template>
  <SettingsSection :title="t('Setting.TerminalAlarmRules')" :description="t('Setting.TerminalAlarmRulesDescription')">
    <template #actions>
      <UButton icon="i-lucide-plus" color="neutral" variant="outline" size="sm" @click="addRule">
        {{ t("Setting.AddTerminalRule") }}
      </UButton>
    </template>

    <SettingsGroup>
      <p v-if="terminalAlarmRules.length === 0" class="px-4 py-3 text-xs text-muted">
        {{ t("Setting.NoAlarmRules") }}
      </p>

      <div v-for="rule in terminalAlarmRules" :key="rule.id" class="flex flex-wrap items-start gap-2 px-4 py-3">
        <USwitch
          class="mt-1.5"
          :model-value="rule.enabled"
          :aria-label="t('Setting.EnableTerminalRule')"
          @update:model-value="updateRule(rule.id, { enabled: $event })"
        />
        <SettingsTerminalRulePattern
          :rule="rule"
          placeholder="Exception"
          :autofocus="rule.id === addedRuleId"
          @update="updateRule(rule.id, $event)"
        />
        <UTooltip :text="t('Setting.DeleteTerminalRule')">
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="sm"
            square
            :aria-label="t('Setting.DeleteTerminalRule')"
            @click="removeRule(rule.id)"
          />
        </UTooltip>
      </div>

      <SettingsRow
        :title="t('Setting.TerminalAlarmNotifications')"
        :description="t('Setting.TerminalAlarmNotificationsDescription')"
      >
        <USwitch
          :model-value="terminalAlarmNotifications"
          :aria-label="t('Setting.TerminalAlarmNotifications')"
          @update:model-value="void setNotifications($event)"
        />
        <template v-if="notificationsBlocked" #feedback>
          <p class="text-xs text-error">{{ t("Setting.TerminalAlarmNotificationsBlocked") }}</p>
        </template>
      </SettingsRow>
    </SettingsGroup>
  </SettingsSection>
</template>
