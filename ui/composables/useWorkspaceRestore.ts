import type { SavedSessionPane, SavedSessionTab } from "~/composables/useSavedSessionGroups";
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";
import { useDebounceFn, useEventListener } from "@vueuse/core";
import {
  getSessionGroupStorageKey,
  getWorkspaceStorageKey,
  normalizeSavedSessionTab,
  snapshotSessionTab,
  useSavedSessionGroups
} from "~/composables/useSavedSessionGroups";
import { useSettingManager } from "~/composables/useSettingManager";
import { getWorkspaceTabsForPersistence, useWorkspaceTabs } from "~/composables/useWorkspaceTabs";
import { desktopWindow } from "~/shared/desktop/bridge";
import { isDesktopRuntime } from "~/utils/runtime";

export const CLOSED_TAB_LIMIT = 20;
// ponytail: startup restore keeps the first 50 tabs; larger reusable workspaces belong in saved groups.
const RESTORED_TAB_LIMIT = 50;
const RESTORE_PREFIX = "workspace-restore";

export interface WorkspaceRestoreSnapshot {
  tabs: SavedSessionTab[];
  active: number;
}

export interface ClosedWorkspaceTab {
  scope: string;
  index: number;
  tab: SavedSessionTab;
}

const closedTabs = shallowRef<ClosedWorkspaceTab[]>([]);
const restoredScopes = new Set<string>();
const deferredPanes = new Map<string, SavedSessionPane>();
let pendingKey = "";
let suspended = false;

const reopenable = (tab: SavedSessionTab | null): tab is SavedSessionTab =>
  Boolean(tab?.panes.some((pane) => pane.kind !== "empty"));

// Memory only. Snapshots carry what the normal connection path needs (asset, account, protocol,
// connect method, split layout), never passwords, connect tokens or tickets.
export function rememberClosedTab(tab: WorkspaceSessionTab, index: number) {
  const scope = getSessionGroupStorageKey();
  const snapshot = scope ? snapshotSessionTab(tab) : null;
  if (!reopenable(snapshot)) return;
  closedTabs.value = [{ scope, index, tab: snapshot }, ...closedTabs.value].slice(0, CLOSED_TAB_LIMIT);
}

export function takeClosedTab(scope = getSessionGroupStorageKey(), wanted?: ClosedWorkspaceTab) {
  const entry = scope
    ? closedTabs.value.find((item) => item.scope === scope && (!wanted || item === wanted))
    : undefined;
  if (entry) closedTabs.value = closedTabs.value.filter((item) => item !== entry);
  return entry;
}

// Most recent first, limited to the current site + user.
export const recentClosedTabs = computed(() => {
  const scope = getSessionGroupStorageKey();
  return scope ? closedTabs.value.filter((item) => item.scope === scope) : [];
});

export const canReopenClosedTab = computed(() => recentClosedTabs.value.length > 0);

export function snapshotWorkspace(tabs: WorkspaceSessionTab[], activeTabId: string): WorkspaceRestoreSnapshot {
  const kept = tabs
    .flatMap((tab) => {
      const snapshot = snapshotSessionTab(tab);
      return reopenable(snapshot) ? [{ id: tab.id, snapshot }] : [];
    })
    .slice(0, RESTORED_TAB_LIMIT);
  return {
    tabs: kept.map((item) => item.snapshot),
    active: Math.max(
      0,
      kept.findIndex((item) => item.id === activeTabId)
    )
  };
}

export function normalizeWorkspaceRestore(value: unknown): WorkspaceRestoreSnapshot {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const tabs = (Array.isArray(raw.tabs) ? raw.tabs : []).slice(0, RESTORED_TAB_LIMIT).flatMap((item, index) => {
    const tab = normalizeSavedSessionTab(item, `restored:${index}`);
    return reopenable(tab) ? [tab] : [];
  });
  const active = Number.isInteger(raw.active) && (raw.active as number) < tabs.length ? (raw.active as number) : 0;
  return { tabs, active: Math.max(0, active) };
}

// Web keeps one workspace per browser tab: it survives a reload, but a second Luna tab does not
// reconnect the first one's sessions. The desktop main window keeps it across relaunches.
const restoreStorage = () => (isDesktopRuntime() ? localStorage : sessionStorage);
const restoreKey = () => getWorkspaceStorageKey(RESTORE_PREFIX);

function readWorkspace(key: string) {
  try {
    return normalizeWorkspaceRestore(JSON.parse(restoreStorage().getItem(key) || "null"));
  } catch {
    return normalizeWorkspaceRestore(null);
  }
}

function flushWorkspace() {
  const key = pendingKey;
  pendingKey = "";
  if (!key || key !== restoreKey()) return;
  const { tabs, activeTabId } = useWorkspaceTabs();
  const snapshot = snapshotWorkspace(getWorkspaceTabsForPersistence(tabs.value), activeTabId.value);
  try {
    if (snapshot.tabs.length) restoreStorage().setItem(key, JSON.stringify(snapshot));
    else restoreStorage().removeItem(key);
  } catch {
    // Storage full or unavailable: restore is best effort and never blocks the workspace.
  }
}

function clearSavedWorkspaces() {
  pendingKey = "";
  try {
    const storage = restoreStorage();
    for (const key of Object.keys(storage)) if (key.startsWith(`${RESTORE_PREFIX}:`)) storage.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}

// Leaving a site or account force-closes its tabs. Keep its last workspace for the next launch
// instead of saving that teardown; persistence resumes once tabs open again.
export function suspendWorkspacePersistence() {
  flushWorkspace();
  suspended = true;
}

export function useWorkspaceRestore() {
  const workspace = useWorkspaceTabs();
  const { connectSavedPanes } = useSavedSessionGroups();

  const reopenClosedTab = async (wanted?: ClosedWorkspaceTab) => {
    const entry = takeClosedTab(undefined, wanted);
    if (!entry) return false;
    const [tab] = workspace.openSavedTabs([entry.tab], entry.index);
    if (!tab) return false;
    workspace.setActiveSession(tab.id);
    await connectSavedPanes(tab.panes.map((pane, index) => ({ tab, pane, source: entry.tab.panes[index]! })));
    return true;
  };

  return { canReopenClosedTab, recentClosedTabs, reopenClosedTab };
}

// Main workspace only. Restores once per site + user per page lifetime: the active tab connects
// right away, every other restored pane connects when its tab is first activated.
export function useWorkspaceStartupRestore(ready: () => boolean) {
  if (isDesktopRuntime() && desktopWindow.label() !== "main") return;
  const workspace = useWorkspaceTabs();
  const { connectSavedPanes } = useSavedSessionGroups();
  const { restoreWorkspaceOnStartup: enabled, isHydrated } = useSettingManager();
  const scheduleFlush = useDebounceFn(flushWorkspace, 1000);

  const connectDeferred = () => {
    const tab = workspace.activeTab.value;
    const targets =
      tab?.panes.flatMap((pane) => {
        const source = deferredPanes.get(pane.id);
        if (!source) return [];
        deferredPanes.delete(pane.id);
        return [{ tab, pane, source }];
      }) || [];
    if (targets.length) void connectSavedPanes(targets);
  };
  watch(() => [workspace.activeTabId.value, workspace.activeTab.value?.panes.length], connectDeferred);

  watch(
    [restoreKey, ready, isHydrated],
    ([key, isReady, hydrated]) => {
      if (!key || !isReady || !hydrated || restoredScopes.has(key)) return;
      restoredScopes.add(key);
      const snapshot = enabled.value ? readWorkspace(key) : null;
      if (!snapshot?.tabs.length) return;
      // ponytail: tabs come back ungrouped; named groups still reopen from the add-session menu.
      const opened = workspace.openSavedTabs(snapshot.tabs);
      if (!opened.length) return;
      opened.forEach((tab, tabIndex) =>
        tab.panes.forEach((pane, paneIndex) => deferredPanes.set(pane.id, snapshot.tabs[tabIndex]!.panes[paneIndex]!))
      );
      if (workspace.pinnedPage.value === "files" || workspace.homeTab.value === "assetList") return;
      workspace.setActiveSession((opened[snapshot.active] || opened[0]!).id);
      connectDeferred();
    },
    { immediate: true }
  );

  const schedule = () => {
    const key = restoreKey();
    if (!enabled.value || !key || !restoredScopes.has(key)) return;
    if (suspended) {
      if (!workspace.tabs.value.length) return;
      suspended = false;
    }
    pendingKey = key;
    void scheduleFlush();
  };
  watch(
    () => [
      workspace.activeTabId.value,
      workspace.tabs.value.map((tab) => [
        tab.id,
        tab.title,
        tab.paneLayout,
        tab.panes.map((pane) => [pane.id, pane.mode, pane.assetId, pane.protocol, pane.account, pane.connectMethod])
      ])
    ],
    schedule,
    { deep: true }
  );
  watch(enabled, (on) => (on ? schedule() : clearSavedWorkspaces()));
  useEventListener(window, "pagehide", flushWorkspace);
}
