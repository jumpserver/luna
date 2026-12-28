<script setup lang="ts">
import type { AiContextItem, AiTimelineAction } from "./ai/types";
import { getKokoTerminalAiSession, terminalExecutionMode } from "#koko/composables/terminal/useTerminalAiSessions";
import { localCodexSettings } from "~/composables/useLocalCodex";
import { useWorkspaceAssistantPanelSession } from "~/composables/useWorkspaceAssistantPanelSession";
import {
  assertWorkspaceTerminalTaskCurrent,
  interruptWorkspaceAssistant,
  isWorkspaceAssistantBusy,
  isWorkspaceDesktopInterrupted,
  resolveWorkspaceAssistantApproval,
  submitWorkspaceAssistantPrompt,
  useWorkspaceAssistantRuntime,
  workspaceAssistantMessages,
  workspaceAssistantTerminalTargets
} from "~/composables/useWorkspaceAssistantSession";
import { resolveWorkspaceTerminalTarget } from "~/composables/useWorkspaceTerminalTasks";
import { desktopConversationKey, desktopTarget } from "~/composables/workspaceDesktopTools";
import { desktopModelErrorKey } from "~/shared/desktopModelCheck";
import AiComposer from "./ai/AiComposer.vue";
import AiPresenceHeader from "./ai/AiPresenceHeader.vue";
import { terminalAiPanelDomain } from "./ai/domains/terminal/adapter";
import { agentApprovalOptions } from "./ai/domains/types";
import { useAiConnectionNotice } from "./ai/useAiConnectionNotice";
import DesktopModelCheck from "./workspace/DesktopModelCheck.vue";
import WorkspaceAssistantTimeline from "./workspace/WorkspaceAssistantTimeline.vue";

const { t } = useI18n();
const { activePaneId, activeTab } = useWorkspaceTabs();
const { pendingTerminalPrompt, takeTerminalPrompt } = useAiPanel();
const assistantRuntime = useWorkspaceAssistantRuntime();
const { session, scopeId, desktopSuspended, conversation, switchConversation, newSession } =
  useWorkspaceAssistantPanelSession(assistantRuntime);
const approvingScopes = reactive(new Set<string>());
const approvalProcessing = computed(() => approvingScopes.has(scopeId.value));

const assistantName = computed(() => (localCodexSettings.value.enabled ? "Codex" : t("RightPanel.LunaAiName")));
const localShellPane = computed(
  () => activeTab.value?.panes.find((pane) => pane.id === activePaneId.value && pane.protocol === "local-shell") || null
);
const hasLocalShell = computed(() => activeTab.value?.panes.some((pane) => pane.protocol === "local-shell") || false);
const currentDesktop = computed(() => {
  if (conversation.value === "workspace") return null;
  return desktopTarget(
    activeTab.value?.panes.find((pane) => pane.id === activePaneId.value),
    session.value?.organizationId || ""
  );
});
const available = computed(() => Boolean(session.value?.enabled && session.value.agent.state.available));
const busy = computed(() => Boolean(session.value && isWorkspaceAssistantBusy(scopeId.value)));
const activeTerminalTask = computed(() => {
  const tasks = session.value?.terminalTasks;
  return tasks?.find((task) => task.active && task.status === "waiting_approval") || tasks?.find((task) => task.active);
});
const running = computed(() =>
  Boolean(session.value?.taskActive || session.value?.inputLocked || activeTerminalTask.value)
);
const connection = useAiConnectionNotice(() => session.value?.agent.state, running);
const connectionNotice = computed(() => (connection.noticeKey.value ? t(connection.noticeKey.value) : ""));
const terminalTargets = computed(() => (scopeId.value ? workspaceAssistantTerminalTargets(scopeId.value) : []));
const selectedTarget = computed({
  get: () => session.value?.target || "auto",
  set: (value: string) => {
    if (session.value) session.value.target = value;
  }
});
const modelCheckTarget = computed(() => {
  const current = session.value;
  const desktop = currentDesktop.value;
  if (
    !available.value ||
    selectedTarget.value !== "auto" ||
    !desktop ||
    !current ||
    !current.agent.state.registrationIds?.desktop_read_screen ||
    !current.agent.state.registrationIds.desktop_act
  )
    return null;
  const { loggedIn, orgId, currentSite, currentAccountId } = assistantRuntime.userInfoStore;
  if (!loggedIn || !orgId || orgId !== current.organizationId) return null;
  return {
    key: JSON.stringify([
      scopeId.value,
      current.agent.state.agentSessionId,
      desktopConversationKey(desktop),
      currentSite,
      currentAccountId,
      orgId
    ]),
    site: currentSite,
    accountId: currentAccountId,
    organizationId: orgId
  };
});
const errorMessage = computed(() => {
  const key = desktopModelErrorKey(session.value?.errorCode);
  return key ? t(key) : session.value?.errorText || session.value?.errorCode;
});
const capabilities = computed(() => [
  t("RightPanel.LunaAiCapabilitySearchAssets"),
  t("RightPanel.LunaAiCapabilityConnectSessions"),
  t("RightPanel.LunaAiCapabilityTerminalTasks"),
  ...(hasLocalShell.value ? [t("RightPanel.LunaAiCapabilityLocalShell")] : []),
  ...(currentDesktop.value && selectedTarget.value === "auto" ? [t("RightPanel.LunaAiCapabilityDesktop")] : [])
]);
const currentTarget = computed(() =>
  resolveWorkspaceTerminalTarget(terminalTargets.value, activePaneId.value, selectedTarget.value)
);
const desktopPolicyKey = computed(() =>
  !activeTerminalTask.value && modelCheckTarget.value && session.value?.agent.state.desktopApprovalModes
    ? desktopConversationKey(currentDesktop.value)
    : ""
);
const desktopMode = computed(() => {
  const choice = session.value?.desktopApproval;
  return choice?.key === desktopPolicyKey.value ? choice.mode : "auto";
});
const approvalSession = computed(() => {
  if (selectedTarget.value === "workspace") return null;
  if (!activeTerminalTask.value && selectedTarget.value === "auto" && currentDesktop.value) return null;
  if (running.value) {
    const task = activeTerminalTask.value;
    if (task) {
      return task.session.connected && getKokoTerminalAiSession(task.session.paneId) === task.session
        ? task.session
        : null;
    }
    const capturedTarget = session.value?.runContext?.default_terminal_target as typeof currentTarget.value;
    const target = terminalTargets.value.find((target) => target.target_id === capturedTarget?.target_id);
    return target ? getKokoTerminalAiSession(target.session_id) : null;
  }
  const paneId = currentTarget.value?.session_id || localShellPane.value?.id;
  return paneId ? getKokoTerminalAiSession(paneId) : null;
});
const terminalPolicy = computed(() => {
  const current = approvalSession.value;
  return current
    ? terminalAiPanelDomain.describe(current, { paneId: current.paneId, surface: null, now: Date.now(), t }, [])
    : null;
});
const targetOptions = computed(() => [
  { value: "auto", label: t("RightPanel.LunaAiAutomatic"), icon: "i-lucide-sparkles" },
  { value: "workspace", label: t("RightPanel.LunaAiWorkspaceOnly"), icon: "i-lucide-layout-dashboard" },
  ...terminalTargets.value.map((target) => ({
    value: target.target_id,
    label: `${target.label} · ${target.account}`,
    icon: "i-lucide-terminal",
    disabled: !target.available
  })),
  ...(!["auto", "workspace"].includes(selectedTarget.value) && !currentTarget.value
    ? [
        {
          value: selectedTarget.value,
          label: t("RightPanel.LunaAiTargetChanged"),
          icon: "i-lucide-unplug",
          disabled: true
        }
      ]
    : [])
]);
const messages = computed(() => workspaceAssistantMessages(session.value));
const hasError = computed(() =>
  Boolean(session.value?.runError || session.value?.errorCode || session.value?.errorText)
);
const draft = computed({
  get: () => session.value?.draft || "",
  set: (value: string) => {
    if (session.value) session.value.draft = value;
  }
});
const waitingStatus = computed(() => {
  const activeTasks = session.value?.terminalTasks.filter((task) => task.active) || [];
  if (isWorkspaceDesktopInterrupted(scopeId.value)) return "RightPanel.LunaAiDesktopInterrupted";
  if (
    (session.value?.taskActive && session.value.runtimeState === "waiting_approval") ||
    activeTasks.some((task) => task.status === "waiting_approval")
  )
    return "RightPanel.AIStatusAwaitingApproval";
  if (activeTasks.some((task) => task.status === "waiting_input")) return "RightPanel.AIStatusWaitingInput";
  return "";
});
const statusTone = computed<"ready" | "active" | "warning" | "error" | "success">(() => {
  if (connection.blocked.value) return "warning";
  if (hasError.value) return "error";
  if (!available.value) return "warning";
  if (waitingStatus.value) return "warning";
  if (running.value) return "active";
  if (session.value?.runtimeState === "completed") return "success";
  return "ready";
});
const statusLabel = computed(() => {
  if (connection.statusKey.value) return t(connection.statusKey.value);
  if (hasError.value) return t("RightPanel.AIStatusFailed");
  if (!available.value) return t("RightPanel.SessionStatusConnecting");
  if (waitingStatus.value) return t(waitingStatus.value);
  if (running.value) return t("RightPanel.AIStatusRunning");
  if (session.value?.runtimeState === "completed") return t("RightPanel.AIStatusCompleted");
  return t("RightPanel.AIStatusReady");
});
const displayedTarget = computed(() =>
  running.value
    ? activeTerminalTask.value?.target ||
      (session.value?.runContext?.default_terminal_target as typeof currentTarget.value)
    : currentTarget.value
);
const desktopLabel = computed(() => {
  if (activeTerminalTask.value) return "";
  if (running.value) return (session.value?.runContext?.desktop_target as { label: string } | undefined)?.label || "";
  return selectedTarget.value === "auto" ? currentDesktop.value?.label || "" : "";
});
const contextItems = computed<AiContextItem[]>(() => {
  if (desktopLabel.value)
    return [{ key: "desktop", icon: "i-lucide-monitor", label: `@${desktopLabel.value}`, title: desktopLabel.value }];
  const target = displayedTarget.value;
  if (!target && localShellPane.value) {
    return [
      {
        key: "local-shell",
        icon: "i-lucide-square-terminal",
        label: `@${localShellPane.value.assetName}`,
        title: localShellPane.value.assetName
      }
    ];
  }
  if (!target) return [];
  const protocol = target.protocol || currentTarget.value?.protocol || "";
  return [
    { key: "terminal", icon: "i-lucide-terminal", label: `@${target.label}`, title: target.label },
    ...(protocol ? [{ key: "protocol", icon: "i-lucide-network", label: `@${protocol}`, title: protocol }] : []),
    { key: "account", icon: "i-lucide-user-key", label: target.account, title: target.account }
  ];
});
const targetLabel = computed(() => {
  const label = displayedTarget.value?.label;
  if (selectedTarget.value === "workspace")
    return [t("RightPanel.LunaAiWorkspaceOnly"), label].filter(Boolean).join(" · ");
  if (selectedTarget.value === "auto")
    return desktopLabel.value || label || localShellPane.value?.assetName || t("RightPanel.AIContext");
  return label || t("RightPanel.LunaAiTargetChanged");
});
function terminalAction(taskId: string, action: AiTimelineAction) {
  const task = session.value?.terminalTasks.find((item) => item.id === taskId);
  if (!task) return;
  try {
    if (!["set-step-expanded", "set-execution-override"].includes(action.type))
      assertWorkspaceTerminalTaskCurrent(scopeId.value, taskId);
    terminalAiPanelDomain.handleTimelineAction(task.session, action, {
      paneId: task.session.paneId,
      surface: null,
      now: Date.now(),
      t
    });
  } catch {
    session.value!.errorText = t("RightPanel.LunaAiTargetChanged");
  }
}

async function submit() {
  const content = draft.value.trim();
  if (!content || !session.value || busy.value || !available.value || connection.blocked.value) return;
  const submittedSession = session.value;
  draft.value = "";
  try {
    await submitWorkspaceAssistantPrompt(content, submittedSession.scopeId);
  } catch {
    if (!submittedSession.taskActive) submittedSession.draft = content;
  }
}

async function decideApproval(approvalId: string, decision: "approve" | "reject") {
  if (!approvalId || approvalProcessing.value) return;
  const approvalScope = scopeId.value;
  approvingScopes.add(approvalScope);
  try {
    await resolveWorkspaceAssistantApproval(approvalId, decision, approvalScope);
  } finally {
    approvingScopes.delete(approvalScope);
  }
}

function clearError() {
  if (!session.value) return;
  session.value.errorCode = "";
  session.value.errorText = "";
  session.value.chat.clearError();
}

function updateApprovalMode(value: unknown) {
  const valueString = String(value || "auto");
  const mode = valueString === "always" || valueString === "never" ? valueString : "auto";
  if (desktopPolicyKey.value) {
    if (session.value && !busy.value && !running.value)
      session.value.desktopApproval = { key: desktopPolicyKey.value, mode };
    return;
  }
  const current = approvalSession.value;
  if (!current) return;
  void current.agent.actions.setApprovalMode(mode).catch((cause) => {
    current.errorCode = "policy_failed";
    current.errorText = cause instanceof Error ? cause.message : t("RightPanel.AIApprovalModeUpdateFailed");
  });
}

function updateExecutionMode(value: unknown) {
  const current = approvalSession.value;
  if (!current) return;
  const mode = terminalExecutionMode(value, current);
  if (mode === "background" && !current.backgroundExec) return;
  current.executionMode = mode;
}

// A shortcut carries a concrete pane; resolve its current binding once before sending.
watch(
  [available, busy, pendingTerminalPrompt],
  async () => {
    const request = pendingTerminalPrompt.value;
    if (!request || !session.value || (!request.draftOnly && (!available.value || busy.value))) return;
    const userInfo = assistantRuntime.userInfoStore;
    if (request.loginContext !== JSON.stringify([userInfo.currentSite, userInfo.currentAccountId, userInfo.orgId])) {
      takeTerminalPrompt(request.id);
      return;
    }
    const original = getKokoTerminalAiSession(request.paneId);
    const target =
      original?.agent.state.resourceSessionId === request.resourceId &&
      original.agent.state.agentSessionId === request.agentId
        ? resolveWorkspaceTerminalTarget(terminalTargets.value, original.paneId)
        : null;
    takeTerminalPrompt(request.id);
    if (request.draftOnly) {
      if (
        original &&
        original.agent.state.resourceSessionId === request.resourceId &&
        original.agent.state.agentSessionId === request.agentId &&
        (activePaneId.value === original.ownerId || activePaneId.value === original.paneId)
      ) {
        draft.value = [draft.value, request.text].filter(Boolean).join("\n\n");
        if (target?.available) selectedTarget.value = target.target_id;
      }
      return;
    }
    draft.value = request.text;
    if (!target?.available) {
      session.value.errorText = t("RightPanel.LunaAiTargetChanged");
      return;
    }
    selectedTarget.value = target.target_id;
    await submit();
  },
  { immediate: true }
);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <AiPresenceHeader
      :assistant-name="assistantName"
      :status-label="statusLabel"
      :status-tone="statusTone"
      :busy="running && !waitingStatus"
      :tool-names="capabilities"
    >
      <template #actions>
        <UTooltip v-if="session && conversation !== 'workspace'" :text="t('RightPanel.AINewSessionDescription')">
          <UButton
            icon="i-lucide-plus"
            :aria-label="t('RightPanel.AINewSession')"
            :disabled="desktopSuspended"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="newSession"
          />
        </UTooltip>
        <slot name="actions" />
      </template>
    </AiPresenceHeader>

    <div v-if="!session" class="grid min-h-0 flex-1 place-items-center p-4">
      <UEmpty
        icon="i-lucide-monitor-x"
        size="sm"
        variant="naked"
        :title="t('RightPanel.WorkspaceAssistantUnavailableTitle')"
        :description="t('RightPanel.WorkspaceAssistantUnavailableDescription')"
      />
    </div>

    <template v-else>
      <UTabs
        v-if="conversation"
        :model-value="conversation"
        :items="[
          { value: 'workspace', label: t('Common.Workspace'), icon: 'i-lucide-layout-dashboard' },
          { value: 'desktop', label: t('ConnectMethod.RemoteDesktop'), icon: 'i-lucide-monitor' }
        ]"
        :content="false"
        :aria-label="t('WorkspaceEmpty.SwitchSession')"
        color="neutral"
        size="xs"
        class="mx-3 mt-2 shrink-0"
        @update:model-value="switchConversation"
      />
      <WorkspaceAssistantTimeline
        :key="scopeId"
        :messages="messages"
        :terminal-tasks="session.terminalTasks"
        :terminal-targets="terminalTargets"
        :scope-id="scopeId"
        :has-terminal="Boolean(currentTarget || localShellPane)"
        :running="Boolean(session.taskActive && !session.terminalTasks.some((task) => task.active))"
        :model-retry="session.taskActive ? session.agent.state.modelRetry : undefined"
        :assistant-name="assistantName"
        :approval-processing="approvalProcessing"
        @decide-approval="decideApproval"
        @terminal-action="terminalAction"
        @suggest="draft = $event"
      />

      <footer class="shrink-0 space-y-2 p-3">
        <DesktopModelCheck
          v-if="modelCheckTarget"
          :key="modelCheckTarget.key"
          :site="modelCheckTarget.site"
          :account-id="modelCheckTarget.accountId"
          :organization-id="modelCheckTarget.organizationId"
        />
        <UAlert
          v-if="connectionNotice"
          icon="i-lucide-wifi-off"
          color="warning"
          variant="subtle"
          :title="connectionNotice"
          role="status"
        />
        <div
          v-else-if="session.errorCode || session.errorText"
          class="flex items-start gap-2 rounded-lg bg-error/10 p-2 text-2xs text-error"
        >
          <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-3 shrink-0" />
          <span class="min-w-0 flex-1 break-words">{{ errorMessage }}</span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :aria-label="t('Common.Close')"
            @click="clearError"
          />
        </div>
        <AiComposer
          v-model="draft"
          :show-policy="Boolean(desktopPolicyKey || approvalSession)"
          :busy="busy || !available || approvalProcessing || connection.blocked.value"
          :running="running"
          :action-label="t('RightPanel.AISend')"
          :interrupt-label="t('RightPanel.AIInterrupt')"
          :placeholder="t('RightPanel.LunaAiPlaceholder')"
          :approval-threshold="desktopPolicyKey ? desktopMode : approvalSession?.approvalMode || 'auto'"
          :approval-disabled="Boolean(desktopPolicyKey && (busy || running))"
          :execution-mode="terminalPolicy?.executionMode || 'auto'"
          :threshold-options="desktopPolicyKey ? agentApprovalOptions(t) : terminalPolicy?.thresholdOptions || []"
          :mode-options="terminalPolicy?.modeOptions || []"
          :context-items="contextItems"
          @submit="submit"
          @interrupt="interruptWorkspaceAssistant(scopeId)"
          @update-approval-threshold="updateApprovalMode"
          @update-execution-mode="updateExecutionMode"
        >
          <template #context>
            <USelect
              v-model="selectedTarget"
              :items="targetOptions"
              value-key="value"
              label-key="label"
              size="xs"
              variant="ghost"
              :disabled="running"
              :aria-label="t('RightPanel.LunaAiTarget')"
              :title="[targetLabel, ...contextItems.map((item) => item.title)].join('\n')"
              icon="i-lucide-at-sign"
              class="min-w-0 max-w-full"
              :portal="true"
              :content="{ side: 'top', align: 'start' }"
              :ui="{
                base: 'ps-6 pe-6 text-2xs',
                leading: 'ps-1',
                trailing: 'pe-1',
                content: 'min-w-64 max-w-[calc(100vw-2rem)]',
                itemLabel: 'whitespace-normal break-words'
              }"
            >
              {{ targetLabel }}
              <template v-if="contextItems.length" #content-top>
                <div class="space-y-1.5 border-b border-default px-3 py-2">
                  <p class="text-3xs font-medium text-muted">{{ t("RightPanel.AIContext") }}</p>
                  <div v-for="item in contextItems" :key="item.key" class="flex items-start gap-2 text-xs">
                    <UIcon :name="item.icon" class="mt-0.5 size-3.5 shrink-0 text-muted" />
                    <span class="min-w-0 break-all">{{ item.title || item.label }}</span>
                  </div>
                </div>
              </template>
            </USelect>
          </template>
        </AiComposer>
      </footer>
    </template>
  </div>
</template>
