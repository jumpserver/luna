import type { useWorkspaceAssistantRuntime } from "./useWorkspaceAssistantSession";
import { desktopConnection, desktopConversationKey } from "./workspaceDesktopTools";
import { workspaceAiEnabled } from "~/shared/aiAvailability";
import {
  getActiveKokoTerminalAiTargetId,
  getKokoTerminalAiSessions
} from "#koko/composables/terminal/useTerminalAiSessions";
import {
  disposeWorkspaceAssistantSession,
  ensureWorkspaceAssistantSession,
  interruptWorkspaceAssistant,
  isWorkspaceAssistantBusy,
  workspaceAssistantScopeId
} from "./useWorkspaceAssistantSession";

const sessions = shallowReactive(
  new Map<
    string,
    { targetId: string; session: ReturnType<typeof ensureWorkspaceAssistantSession>; firstDesktop?: string }
  >()
);
const session = shallowRef<ReturnType<typeof ensureWorkspaceAssistantSession> | null>(null);
let subscribers = 0;

function sessionKey(tabId: string, targetId: string) {
  return JSON.stringify([tabId, targetId]);
}

export function useWorkspaceAssistantPanelSession(runtime: ReturnType<typeof useWorkspaceAssistantRuntime>) {
  const scopeId = computed(() => session.value?.scopeId || "");
  const activeTabId = computed(() => runtime.tabs.activeTabId.value);
  const activeDesktop = computed(() => {
    const paneId = runtime.tabs.activePaneId.value;
    const pane = runtime.tabs.tabs.value
      .find((tab) => tab.id === activeTabId.value)
      ?.panes.find((item) => item.id === paneId);
    return desktopConnection(pane, runtime.userInfoStore.orgId);
  });
  const desktopKey = computed(() => {
    const desktop = activeDesktop.value;
    if (!desktop) return "";
    const key = desktopConversationKey(desktop);
    // A new desktop conversation needs the tools registered on a usable session.
    return desktop.controller.getSessionId() || sessions.has(sessionKey(activeTabId.value, key)) ? key : "";
  });
  const desktopSuspended = computed(() => Boolean(desktopKey.value && !activeDesktop.value?.controller.getSessionId()));
  const activeTargetId = computed(
    () => desktopKey.value || getActiveKokoTerminalAiTargetId(runtime.tabs.activePaneId.value) || ""
  );
  const originalWorkspace = computed(() => {
    const workspace = sessions.get(sessionKey(activeTabId.value, ""));
    return desktopKey.value && workspace?.firstDesktop === desktopKey.value ? workspace.session : null;
  });
  const conversation = computed(() => {
    if (!originalWorkspace.value) return "";
    return session.value === originalWorkspace.value ? "workspace" : "desktop";
  });
  const context = computed(() => {
    const { loggedIn, currentSite, currentAccountId, orgId } = runtime.userInfoStore;
    return workspaceAiEnabled.value && loggedIn && [currentSite, currentAccountId, orgId].some(Boolean)
      ? JSON.stringify([currentSite, currentAccountId, orgId])
      : "";
  });

  function ensureTabSession(tabId: string, targetId: string) {
    const key = sessionKey(tabId, targetId);
    const existing = sessions.get(key);
    if (existing) return existing.session;
    const created = ensureWorkspaceAssistantSession(workspaceAssistantScopeId(), runtime, tabId);
    sessions.set(key, { targetId, session: created });
    return created;
  }

  function disposeTabSession(key: string) {
    const existing = sessions.get(key)?.session;
    if (!existing) return;
    if (session.value === existing) session.value = null;
    sessions.delete(key);
    disposeWorkspaceAssistantSession(existing.scopeId);
  }

  function clear() {
    runtime.automation.clearAssetSelectionRequest();
    for (const existing of sessions.values()) disposeWorkspaceAssistantSession(existing.session.scopeId);
    sessions.clear();
    session.value = null;
  }

  function switchConversation(value: string | number) {
    if (!context.value || !originalWorkspace.value) return;
    session.value =
      value === "workspace" ? originalWorkspace.value : ensureTabSession(activeTabId.value, desktopKey.value);
  }

  function newSession() {
    if (!context.value || !session.value || desktopSuspended.value || conversation.value === "workspace") return;
    const tabId = activeTabId.value;
    const targetId = activeTargetId.value;
    const key = sessionKey(tabId, targetId);
    const previous = sessions.get(key)?.session;
    if (previous !== session.value) return;
    interruptWorkspaceAssistant(previous.scopeId);
    disposeTabSession(key);
    session.value = ensureTabSession(tabId, targetId);
  }

  watch(
    [context, activeTabId, activeTargetId],
    ([value, tabId], [previousContext, previousTabId]) => {
      if (previousContext !== undefined && value !== previousContext) clear();
      if (!value) return;
      if (tabId && !runtime.tabs.tabs.value.some((tab) => tab.id === tabId)) {
        session.value = null;
        return;
      }

      // A task started before the first tab exists follows the tab that it opens.
      const targetId = activeTargetId.value;
      const workspaceTargetId = desktopKey.value ? "" : targetId;
      const workspaceKey = sessionKey(tabId, workspaceTargetId);
      const preTabKey = sessionKey("", "");
      if (tabId && !previousTabId && sessions.has(preTabKey) && !sessions.has(workspaceKey)) {
        const preTabSession = sessions.get(preTabKey)!;
        preTabSession.session.tabId = tabId;
        preTabSession.targetId = workspaceTargetId;
        sessions.set(workspaceKey, preTabSession);
        sessions.delete(preTabKey);
      }
      const target = ensureTabSession(tabId, targetId);
      const workspace = sessions.get(workspaceKey);
      // Keep the connection task in its original scope. Only the new scope owns desktop tools.
      if (desktopKey.value && workspace && !workspace.firstDesktop) {
        const previous = workspace.session;
        if (isWorkspaceAssistantBusy(previous.scopeId) || previous.chat.messages.value.length || previous.draft)
          sessions.set(workspaceKey, { ...workspace, firstDesktop: desktopKey.value });
      }
      const original = originalWorkspace.value;
      session.value =
        original && session.value === original && isWorkspaceAssistantBusy(original.scopeId) ? original : target;
    },
    { immediate: true }
  );
  watch(
    () =>
      runtime.tabs.tabs.value.map((tab) => ({
        id: tab.id,
        targetIds: tab.panes.flatMap((pane) => {
          const ids = getKokoTerminalAiSessions(pane.id).map((target) => target.paneId);
          const desktopKey = desktopConversationKey(desktopConnection(pane, runtime.userInfoStore.orgId));
          if (desktopKey) ids.push(desktopKey);
          return ids;
        })
      })),
    (tabs, previousTabs) => {
      const openTabs = new Set(tabs.map((tab) => tab.id));
      const targets = new Set(tabs.flatMap((tab) => tab.targetIds));
      const previousTargets = new Set(previousTabs.flatMap((tab) => tab.targetIds));
      for (const [key, current] of sessions) {
        const closedTab = current.session.tabId && !openTabs.has(current.session.tabId);
        // An active target can be selected before its terminal registers.
        const closedTarget = previousTargets.has(current.targetId) && !targets.has(current.targetId);
        if (closedTab || closedTarget) disposeTabSession(key);
      }
      if (context.value && !session.value && (!activeTabId.value || openTabs.has(activeTabId.value))) {
        session.value = ensureTabSession(activeTabId.value, activeTargetId.value);
      }
    }
  );
  subscribers += 1;
  onScopeDispose(() => {
    subscribers -= 1;
    if (subscribers === 0) clear();
  });
  return { session, scopeId, desktopSuspended, conversation, switchConversation, newSession };
}

export function hasActiveAiTask(tabId?: string) {
  for (const current of sessions.values()) {
    if (tabId !== undefined && current.session.tabId !== tabId) continue;
    if (isWorkspaceAssistantBusy(current.session.scopeId)) return true;
  }
  return false;
}
