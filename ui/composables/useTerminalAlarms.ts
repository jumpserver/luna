import type { TerminalAlarmEvent, TerminalAlarmMatch } from "~/shared/terminalAlarms";
import { computed, ref, shallowRef } from "vue";
import { desktopInvoke, desktopListen } from "~/shared/desktop/bridge";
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

// Panes with a terminal notification the user has not looked at. Kept apart from alarms, which have their own panel.
const notifiedPaneIds = shallowRef<ReadonlySet<string>>(new Set());

export const hasUnreadTerminalNotification = (paneId: string) => notifiedPaneIds.value.has(paneId);

export function markTerminalNotified(paneId: string) {
  if (!notifiedPaneIds.value.has(paneId)) notifiedPaneIds.value = new Set([...notifiedPaneIds.value, paneId]);
}

export function markTerminalNotificationRead(paneId: string) {
  if (notifiedPaneIds.value.has(paneId))
    notifiedPaneIds.value = new Set([...notifiedPaneIds.value].filter((id) => id !== paneId));
}

const ATTENTION_MAX = 99;
/** Notifications shown while this window was hidden or unfocused; the page title or app badge shows the count. */
export const attentionCount = ref(0);
let attentionListening = false;

const windowAttended = () => document.visibilityState === "visible" && document.hasFocus();

function noteAttention() {
  if (typeof document === "undefined" || windowAttended()) return;
  attentionCount.value = Math.min(attentionCount.value + 1, ATTENTION_MAX);
  if (attentionListening) return;
  attentionListening = true;
  const reset = () => {
    if (windowAttended()) attentionCount.value = 0;
  };
  window.addEventListener("focus", reset);
  document.addEventListener("visibilitychange", reset);
}

/** Marks the alarms of one pane, or all alarms, as read. */
export function markTerminalAlarmsRead(paneId?: string) {
  const matches = (event: TerminalAlarmEvent) => !event.read && (!paneId || event.sessionId === paneId);
  if (!events.value.some(matches)) return;
  events.value = events.value.map((event) => (matches(event) ? { ...event, read: true } : event));
}

export function clearTerminalAlarms() {
  events.value = [];
}

/** Asks the browser for notification permission; the desktop client needs none. */
export async function requestNotificationPermission() {
  if (isDesktopRuntime()) return true;
  return typeof Notification !== "undefined" && (await Notification.requestPermission()) === "granted";
}

const notificationClicks = new Map<string, () => void>();
let notificationClickListener: Promise<unknown> | undefined;

/** Shows a system notification; a click focuses the window and calls `onClick`. Callers sanitize terminal text. */
export function showTerminalAlarmNotification(title: string, body: string, onClick?: () => void) {
  noteAttention();
  if (isDesktopRuntime()) {
    const id = onClick ? crypto.randomUUID() : undefined;
    if (id && onClick) {
      notificationClicks.set(id, onClick);
      // ponytail: only the 20 newest notifications keep a click action; older ones just focus the window.
      if (notificationClicks.size > 20) notificationClicks.delete(notificationClicks.keys().next().value!);
      notificationClickListener ??= desktopListen<string>("notification-click", ({ payload }) => {
        const click = notificationClicks.get(payload);
        notificationClicks.delete(payload);
        click?.();
      }).catch(() => (notificationClickListener = undefined));
    }
    void desktopInvoke("plugin:notification|notify", { options: { title, body, id } }).catch(() => {});
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const notification = new Notification(title, { body });
  notification.onclick = () => {
    globalThis.focus();
    notification.close();
    onClick?.();
  };
}

export const useTerminalAlarms = () => ({ events, unreadCount });
