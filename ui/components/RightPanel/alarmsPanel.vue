<script setup lang="ts">
import type { TerminalAlarmEvent } from "~/shared/terminalAlarms";

import { clearTerminalAlarms, markTerminalAlarmsRead, useTerminalAlarms } from "~/composables/useTerminalAlarms";
import { useWorkspacePaneSurfaceRegistry } from "~/composables/useWorkspacePaneSurfaceRegistry";

const { t, locale } = useI18n();
const { events } = useTerminalAlarms();
const { open, activeTab } = useRightPanel();
const { setActivePane, tabs } = useWorkspaceTabs();
const { activeWorkspaceMode } = useWorkspaceMode();
const { focusPaneSurface } = useWorkspacePaneSurfaceRegistry();
const { openSettings } = useSettingsWindow();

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
        <li v-for="event in events" :key="event.id" class="border-t border-[var(--app-border)]">
          <button
            type="button"
            class="flex w-full flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-[var(--app-hover)] disabled:cursor-default disabled:opacity-60"
            :disabled="!openPaneIds.has(event.sessionId)"
            :title="openPaneIds.has(event.sessionId) ? undefined : t('TerminalAlarm.SessionClosed')"
            @click="void focusSession(event)"
          >
            <span class="flex min-w-0 items-center gap-2 text-xs">
              <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ event.sessionName }}</span>
              <UBadge v-if="event.count > 1" :label="`×${event.count}`" size="sm" color="neutral" variant="soft" />
              <span class="shrink-0 tabular-nums text-muted">{{ timeFormat.format(event.lastAt) }}</span>
            </span>
            <span class="truncate font-mono text-[11px] text-error">{{ event.pattern }}</span>
            <span class="line-clamp-2 break-all font-mono text-[11px] text-muted">{{ event.line }}</span>
          </button>
        </li>
      </ul>
    </template>
  </div>
</template>
