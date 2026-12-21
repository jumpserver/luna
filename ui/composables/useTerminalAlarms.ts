import type { TerminalAlarmEvent, TerminalAlarmMatch } from "~/shared/terminalAlarms";
import { computed, shallowRef } from "vue";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { recordTerminalAlarm } from "~/shared/terminalAlarms";
import { isDesktopRuntime } from "~/utils/runtime";

// Module state: the right panel mounts lazily, and alarms must collect before it is first opened.
const events = shallowRef<TerminalAlarmEvent[]>([]);
const unreadPaneIds = computed(() => new Set(events.value.filter((event) => !event.read).map((e) => e.sessionId)));
const unreadCount = computed(() => events.value.reduce((count, event) => count + (event.read ? 0 : 1), 0));

/** Records a match and returns whether it started a new alarm; a match the user is looking at is recorded as read. */
export function recordTerminalAlarmEvent(match: TerminalAlarmMatch, seen: boolean) {
  const result = recordTerminalAlarm(events.value, match, Date.now());
  const [latest, ...rest] = result.events;
  events.value = seen && latest ? [{ ...latest, read: true }, ...rest] : result.events;
  return result.created;
}

export const hasUnreadTerminalAlarm = (paneId: string) => unreadPaneIds.value.has(paneId);

/** Marks the alarms of one pane, or all alarms, as read. */
export function markTerminalAlarmsRead(paneId?: string) {
  const matches = (event: TerminalAlarmEvent) => !event.read && (!paneId || event.sessionId === paneId);
  if (!events.value.some(matches)) return;
  events.value = events.value.map((event) => (matches(event) ? { ...event, read: true } : event));
}

export function clearTerminalAlarms() {
  events.value = [];
}

/** Shows a system notification. Callers pass only the session and rule names, never terminal output. */
export function showTerminalAlarmNotification(title: string, body: string) {
  if (isDesktopRuntime()) {
    void desktopInvoke("plugin:notification|notify", { options: { title, body } }).catch(() => {});
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const notification = new Notification(title, { body });
  notification.onclick = () => globalThis.focus();
}

export const useTerminalAlarms = () => ({ events, unreadCount });
