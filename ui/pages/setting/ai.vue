<script setup lang="ts">
import LocalCodexSettings from "~/components/Settings/localCodex.vue";
import { serverWorkspaceAiEnabled, workspaceAiEnabled } from "~/shared/aiAvailability";
import { useAiPreferences } from "~/shared/aiPreferences";

const control = { size: "sm", ui: { base: "ai-settings-control" } } as const;
const field = { ...control, class: "w-full min-w-0" };

const { t } = useI18n();
const { t: localAiText } = useLocalAiMessages();
const { enabled, commandCompletion, approvalMode, executionMode } = useAiPreferences();
const approvalItems = computed(() => [
  { value: "always", label: t("RightPanel.AIAgentApprovalAlwaysShort") },
  { value: "auto", label: t("RightPanel.AIAgentApprovalAutoShort") },
  { value: "never", label: t("RightPanel.AIAgentApprovalNeverShort") }
]);
const executionItems = computed(() => [
  { value: "auto", label: t("RightPanel.AIModeAutoShort") },
  { value: "pty", label: t("RightPanel.AIModePtyShort") },
  { value: "background", label: t("RightPanel.AIModeBackgroundShort") }
]);
</script>

<template>
  <div class="space-y-6 [--settings-control-column:18rem]">
    <UTheme :props="{ input: field, inputMenu: field, select: field, button: control, badge: control }">
      <UAlert v-if="!serverWorkspaceAiEnabled" color="neutral" :title="t('RightPanel.AIDisabled')" />
      <SettingsGroup>
        <SettingsRow :title="t('Setting.AiDeviceEnabled')">
          <USwitch v-model="enabled" :disabled="!serverWorkspaceAiEnabled" :aria-label="t('Setting.AiDeviceEnabled')" />
        </SettingsRow>
        <SettingsRow :title="t('Setting.AiTerminalCompletion')" :description="t('Setting.AiTerminalCompletionHint')">
          <USwitch
            v-model="commandCompletion"
            :disabled="!workspaceAiEnabled"
            :aria-label="t('Setting.AiTerminalCompletion')"
          />
        </SettingsRow>
        <SettingsRow :title="t('Setting.AiDefaultApproval')" :description="t('Setting.AiDefaultApprovalHint')">
          <USelect
            v-model="approvalMode"
            :items="approvalItems"
            :disabled="!workspaceAiEnabled"
            :aria-label="t('Setting.AiDefaultApproval')"
          />
        </SettingsRow>
        <SettingsRow :title="t('Setting.AiDefaultExecution')" :description="t('Setting.AiDefaultExecutionHint')">
          <USelect
            v-model="executionMode"
            :items="executionItems"
            :disabled="!workspaceAiEnabled"
            :aria-label="t('Setting.AiDefaultExecution')"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsSection
        v-if="isDesktopRuntime() && workspaceAiEnabled"
        :title="localAiText('title')"
        :description="localAiText('hint')"
      >
        <LocalCodexSettings />
      </SettingsSection>
    </UTheme>
  </div>
</template>

<style scoped>
:deep(.ai-settings-control) {
  padding-block: 0.375rem;
  font-size: var(--app-ui-font-size);
  line-height: max(1rem, 1.25em);
}

:deep(.ai-settings-action) {
  max-inline-size: 100%;
  justify-content: center;
}
</style>
