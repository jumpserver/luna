<script setup lang="ts">
import type { TerminalAlarmEvent } from "~/shared/terminalAlarms";

import {
  canExplainKokoTerminalAlarm,
  readKokoTerminalAlarmContext
} from "#koko/composables/terminal/terminalAlarmContext";
import { getKokoTerminalAiSession } from "#koko/composables/terminal/useTerminalAiSessions";
import { clearTerminalAlarms, markTerminalAlarmsRead, useTerminalAlarms } from "~/composables/useTerminalAlarms";
import { useWorkspacePaneSurfaceRegistry } from "~/composables/useWorkspacePaneSurfaceRegistry";
import { workspaceAiEnabled } from "~/shared/aiAvailability";
import { useUserInfoStore } from "~/store/modules/userInfo";

const { t, locale } = useI18n();
const { events } = useTerminalAlarms();
const { open, activeTab } = useRightPanel();
const { setActivePane, tabs } = useWorkspaceTabs();
const { activeWorkspaceMode } = useWorkspaceMode();
const { focusPaneSurface } = useWorkspacePaneSurfaceRegistry();
const { openSettings } = useSettingsWindow();
const { requestTerminalPrompt, openAi } = useAiPanel();
const userInfo = useUserInfoStore();

const visible = computed(() => open.value && activeTab.value === "alarms");
const openPaneIds = computed(() => new Set(tabs.value.flatMap((tab) => tab.panes.map((pane) => pane.id))));
const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { timeStyle: "medium" }));

// Alarms the user can see in the list are read; new ones arriving while it is open are read too.
watch([visible, events], ([shown]) => shown && markTerminalAlarmsRead(), { immediate: true });

async function focusSession(event: TerminalAlarmEvent) {
  if (!openPaneIds.value.has(event.sessionId)) return;
  if (activeWorkspaceMode.value !== "assets") await navigateTo("/");
  setActivePane(event.sessionId);
  await nextTick();
  focusPaneSurface(event.sessionId);
}

const canExplain = (event: TerminalAlarmEvent) =>
  workspaceAiEnabled.value &&
  openPaneIds.value.has(event.sessionId) &&
  canExplainKokoTerminalAlarm(event.sessionId, event.lastAt);

/** Drafts a Terminal AI prompt with the alarm line and the lines before it; the user reviews and sends it. */
async function explainAlarm(event: TerminalAlarmEvent) {
  if (!canExplain(event)) return;
  const session = getKokoTerminalAiSession(event.sessionId);
  const text = readKokoTerminalAlarmContext(event.sessionId, event.line);
  if (!session || text === null) return;
  await focusSession(event);
  const quote = text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  requestTerminalPrompt(session.paneId, `${t("TerminalAlarm.ExplainPrompt", { rule: event.pattern })}\n\n${quote}`, {
    draftOnly: true,
    resourceId: session.agent.state.resourceSessionId,
    agentId: session.agent.state.agentSessionId,
    loginContext: JSON.stringify([userInfo.currentSite, userInfo.currentAccountId, userInfo.orgId])
  });
  openAi();
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div v-if="events.length === 0" class="grid min-h-0 flex-1 place-items-center px-4 text-center">
      <UEmpty
        icon="i-lucide-bell-off"
        size="sm"
        variant="naked"
        :title="t('TerminalAlarm.EmptyTitle')"
        :description="t('TerminalAlarm.EmptyDescription')"
        :actions="[
          {
            label: t('Setting.TerminalAlarmRules'),
            color: 'neutral',
            variant: 'outline',
            size: 'xs',
            onClick: () => openSettings('/setting/session')
          }
        ]"
      />
    </div>

    <template v-else>
      <div class="flex shrink-0 items-center justify-end gap-1 px-3 py-1.5">
        <UButton
          icon="i-lucide-settings"
          color="neutral"
          variant="ghost"
          size="xs"
          :label="t('Setting.TerminalAlarmRules')"
          @click="openSettings('/setting/session')"
        />
        <UButton
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="xs"
          :label="t('TerminalAlarm.Clear')"
          @click="clearTerminalAlarms"
        />
      </div>

      <ul class="min-h-0 flex-1 overflow-y-auto" :aria-label="t('RightPanel.Alarms')">
        <li v-for="event in events" :key="event.id" class="relative border-t border-[var(--app-border)]">
          <button
            type="button"
            class="flex w-full flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-[var(--app-hover)] disabled:cursor-default disabled:opacity-60"
            :class="{ 'pr-10': canExplain(event) }"
            :disabled="!openPaneIds.has(event.sessionId)"
            :title="openPaneIds.has(event.sessionId) ? undefined : t('TerminalAlarm.SessionClosed')"
            @click="void focusSession(event)"
          >
            <span class="flex min-w-0 items-center gap-2 text-xs">
              <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ event.sessionName }}</span>
              <UBadge v-if="event.count > 1" :label="`×${event.count}`" size="sm" color="neutral" variant="soft" />
              <span class="shrink-0 tabular-nums text-muted">{{ timeFormat.format(event.lastAt) }}</span>
            </span>
            <span class="truncate font-mono text-2xs text-error">{{ event.pattern }}</span>
            <span class="line-clamp-2 break-all font-mono text-2xs text-muted">{{ event.line }}</span>
          </button>
          <UTooltip v-if="canExplain(event)" :text="t('TerminalAlarm.ExplainWithAi')">
            <UButton
              icon="i-lucide-sparkles"
              color="neutral"
              variant="ghost"
              size="xs"
              class="absolute right-2 bottom-1.5"
              :aria-label="t('TerminalAlarm.ExplainWithAi')"
              @click="void explainAlarm(event)"
            />
          </UTooltip>
        </li>
      </ul>
    </template>
  </div>
</template>
