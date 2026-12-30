<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { WorkspacePane, WorkspaceSessionTab, WorkspaceTabGroup } from "~/composables/useWorkspaceTabs";
import { useResizeObserver } from "@vueuse/core";
import {
  isKokoBroadcastAvailable,
  setKokoBroadcastSource,
  stopKokoTerminalBroadcast,
  useKokoTerminalBroadcast
} from "#koko/composables/terminal/useTerminalBroadcast";
import { useAssetIcon } from "~/composables/useAssetIcon";

import { sessionGroupSaveError } from "~/composables/useSavedSessionGroups";
import { hasUnreadTerminalAlarm, hasUnreadTerminalNotification } from "~/composables/useTerminalAlarms";
import { hasUnreadTerminalOutput } from "~/composables/useTerminalUnreadOutput";
import { workbenchIcons } from "~/composables/useWorkbench";
import { useWorkspaceRestore } from "~/composables/useWorkspaceRestore";
import { useUserInfoStore } from "~/store/modules/userInfo";

const props = withDefaults(defineProps<{ standalone?: boolean }>(), { standalone: false });

const { t } = useI18n();
const workbench = useOptionalWorkbench();
const pinnedPages = ["home", "files"] as const;
const toast = useToast();
watch(sessionGroupSaveError, (error) => {
  if (error) toast.add({ title: t(error), color: "error" });
});
const resolveAssetIcon = useAssetIcon();
const { isMacOS } = usePlatform();
const shortcuts = useAppShortcuts();
const userInfoStore = useUserInfoStore();
const { loggedIn } = storeToRefs(userInfoStore);
const showAddSession = computed(() => !props.standalone && (loggedIn.value || isDesktopRuntime()));
const {
  activeTabId,
  activePaneId,
  setActivePane,
  swapPanes,
  closePane,
  toSurfaceTab,
  tabs,
  tabGroups,
  createTabGroup,
  groupTabs,
  moveTabToGroup,
  renameTabGroup,
  toggleTabGroup,
  ungroupTabs,
  canSplitWorkspace,
  draggedTabId,
  enterFocusMode,
  enterFullscreenMode,
  reorderTabs,
  renameTabTitle,
  closeAllSessions,
  closeLeftSessions,
  closeOtherSessions,
  closeRightSessions,
  closeSession,
  setActiveSession
} = useWorkspaceTabs();
const { cloneSession, reconnectSession, splitSession } = useWorkspaceTabMenu();
const { canReopenClosedTab, reopenClosedTab } = useWorkspaceRestore();
const { broadcast } = useKokoTerminalBroadcast();
const { focusPaneSurface } = useWorkspacePaneSurfaceRegistry();
const broadcastDialogOpen = ref(false);
const broadcastDialogTabId = ref("");
const broadcastDialogPaneId = ref("");
const broadcastDialogTab = computed(() => tabs.value.find((tab) => tab.id === broadcastDialogTabId.value));
const broadcastDialogPane = computed(() =>
  broadcastDialogTab.value?.panes.find((pane) => pane.id === broadcastDialogPaneId.value)
);

const tabStripRef = shallowRef<HTMLElement | null>(null);
const hasOverflow = ref(false);
const hasLeftHidden = ref(false);
const hasRightHidden = ref(false);
const contextMenuVisible = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const contextMenuTab = ref<WorkspaceSessionTab | null>(null);
const contextMenuPaneId = ref("");
const contextMenuTabIndex = ref(-1);
const contextMenuGroupId = ref("");
const dragOverGroupId = ref("");
const groupEditorOpen = ref(false);
const groupEditorId = ref("");
const groupEditorTabId = ref("");
const groupName = ref("");
const dragOverTabId = ref("");
const dragOverTabPlacement = ref<"before" | "after" | "group">("before");
const renameModalOpen = ref(false);
const renameTabId = ref("");
const renameValue = ref("");
const showShortcutHints = ref(false);

const TAB_GAP = 4;
const groupElements: Ref<HTMLElement[]> = ref([]);
const groupLabelsWidth = ref(0);
function updateGroupLabelsWidth() {
  groupLabelsWidth.value = groupElements.value.reduce((sum, element) => sum + element.getBoundingClientRect().width, 0);
}
watchPostEffect(updateGroupLabelsWidth);
useResizeObserver(groupElements, () => requestAnimationFrame(updateGroupLabelsWidth));
type TabStripEntry =
  | { kind: "group"; group: WorkspaceTabGroup; count: number; active: boolean }
  | { kind: "tab"; tab: WorkspaceSessionTab; index: number; hidden: boolean };
const tabStripEntries = computed<TabStripEntry[]>(() => {
  const entries: TabStripEntry[] = [];
  tabs.value.forEach((tab, index) => {
    const group = props.standalone ? undefined : tab.group;
    if (group && tabs.value[index - 1]?.group?.id !== group.id) {
      const members = tabs.value.filter((item) => item.group?.id === group.id);
      entries.push({
        kind: "group",
        group,
        count: members.length,
        active: members.some((item) => item.id === activeTabId.value)
      });
    }
    // Keep tab icons mounted across collapse/expand so their images are not requested again.
    entries.push({ kind: "tab", tab, index, hidden: !!group?.collapsed });
  });
  return entries;
});
const tabStripIdealWidth = computed(() => {
  const entries = tabStripEntries.value.filter((entry) => entry.kind === "group" || !entry.hidden);
  const count = entries.filter((entry) => entry.kind === "tab").length;
  const spacing = groupLabelsWidth.value + Math.max(0, entries.length - 1) * TAB_GAP;
  return `calc(${count} * var(--workspace-session-tab-width) + ${spacing}px)`;
});

const { activeTab } = useWorkspaceTabs();
const renameDisabled = computed(() => {
  const target = tabs.value.find((tab) => tab.id === renameTabId.value);
  const current = (target?.title || target?.assetName || "").trim();
  const next = renameValue.value.trim();
  return !target || !next || next === current;
});

function tabIcon(tab: WorkspaceSessionTab) {
  return resolveAssetIcon({
    type: tab.assetType,
    platform: tab.assetPlatform,
    category: tab.assetCategory,
    icon_url: tab.assetIconUrl
  });
}

function tabDisplayTitle(tab: WorkspaceSessionTab) {
  return tab.title || tab.assetName || t("Common.Untitled");
}

function groupDisplayTitle(group: WorkspaceTabGroup) {
  return group.title || t("TabMenu.TemporaryGroup");
}

function tabTooltip(tab: WorkspaceSessionTab) {
  const title = tabDisplayTitle(tab);
  const label = tab.address && tab.address !== "-" ? `${title} · ${tab.address}` : title;
  if (broadcast.value?.tabId !== tab.id) return label;
  const source = tab.panes.find((pane) => pane.id === broadcast.value?.sourceId);
  return `${label} · ${source?.assetName || ""} · ${t("TerminalBroadcast.Active", { count: broadcast.value.targetIds.length })}`;
}

function usesPrimaryTabModifier(event: KeyboardEvent) {
  return isMacOS.value
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    : event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

function shouldShowShortcutHint(index: number) {
  if (!shortcuts.sessionDigitShortcuts.value || !showShortcutHints.value) return false;
  if (tabs.value.length <= 9) return index < tabs.value.length;
  return index < 8 || index === tabs.value.length - 1;
}

function shortcutHintLabel(index: number) {
  const modifier = isMacOS.value ? "⌘" : "Ctrl";
  const digit = tabs.value.length > 9 && index === tabs.value.length - 1 ? 9 : index + 1;
  return `${modifier}${digit}`;
}

const tabDropdownUi = {
  content: "p-1",
  item: "gap-2 items-center",
  itemLeadingIcon: "size-4 w-4 shrink-0 text-[var(--app-muted)]",
  itemWrapper: "min-w-0 flex-1",
  itemLabel: "min-w-0"
};

const TAB_MENU_ICON_PLACEHOLDER = "i-lucide-circle";

function tabMenuItem(item: DropdownMenuItem, icon?: string): DropdownMenuItem {
  if (!icon) {
    return {
      ...item,
      icon: TAB_MENU_ICON_PLACEHOLDER,
      ui: {
        itemLeadingIcon: "size-4 w-4 shrink-0 opacity-0 pointer-events-none"
      }
    };
  }

  return {
    ...item,
    icon,
    ui: {
      itemLeadingIcon: "size-4 w-4 shrink-0 text-[var(--app-muted)]"
    }
  };
}

function hideContextMenu() {
  contextMenuVisible.value = false;
  contextMenuTab.value = null;
  contextMenuPaneId.value = "";
  contextMenuTabIndex.value = -1;
  contextMenuGroupId.value = "";
}

function openGroupEditor(tabId = "", group?: WorkspaceTabGroup) {
  hideContextMenu();
  groupEditorTabId.value = tabId;
  groupEditorId.value = group?.id || "";
  groupName.value = group?.title || "";
  groupEditorOpen.value = true;
}

function submitGroup() {
  if (!groupName.value.trim()) return;
  if (groupEditorId.value) renameTabGroup(groupEditorId.value, groupName.value);
  else createTabGroup(groupEditorTabId.value, groupName.value);
  groupEditorOpen.value = false;
}

function openGroupContextMenu(group: WorkspaceTabGroup, event: MouseEvent) {
  hideContextMenu();
  contextMenuGroupId.value = group.id;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  contextMenuPosition.value =
    event.type === "contextmenu" ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom };
  contextMenuVisible.value = true;
}

const closeTab = async (tab: WorkspaceSessionTab) => {
  await closeSession(tab.id).catch(() => undefined);
};

function openRenameModal(tab: WorkspaceSessionTab) {
  hideContextMenu();
  renameTabId.value = tab.id;
  renameValue.value = tab.title || tab.assetName || "";
  renameModalOpen.value = true;
}

function submitRename() {
  if (renameDisabled.value) return;
  renameTabTitle(renameTabId.value, renameValue.value);
  renameModalOpen.value = false;
}

function updateRenameModal(open: boolean) {
  renameModalOpen.value = open;
  if (!open) {
    renameTabId.value = "";
    renameValue.value = "";
  }
}

function handleTabDragStart(event: DragEvent, tabId: string) {
  draggedTabId.value = tabId;
  event.dataTransfer?.setData("application/x-workspace-tab", tabId);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function handleTabDragEnd() {
  draggedTabId.value = "";
  dragOverTabId.value = "";
  dragOverTabPlacement.value = "before";
  dragOverGroupId.value = "";
}

function handleTabDragOver(event: DragEvent, targetTabId: string) {
  if (!draggedTabId.value || draggedTabId.value === targetTabId) return;
  dragOverGroupId.value = "";
  const currentTarget = event.currentTarget as HTMLElement | null;
  if (!currentTarget) return;

  const rect = currentTarget.getBoundingClientRect();
  const centerOffset = event.clientX - (rect.left + rect.width / 2);
  dragOverTabId.value = targetTabId;
  // Reserve only the central 24 px for grouping so most of the tab still reorders.
  const allowGroup = !tabs.value.some((tab) => tab.page && (tab.id === targetTabId || tab.id === draggedTabId.value));
  dragOverTabPlacement.value =
    allowGroup && Math.abs(centerOffset) <= 12 ? "group" : centerOffset < 0 ? "before" : "after";
}

function handleTabDrop(targetTabId: string) {
  if (!draggedTabId.value || draggedTabId.value === targetTabId) {
    dragOverTabId.value = "";
    return;
  }
  if (dragOverTabPlacement.value === "group") groupTabs(draggedTabId.value, targetTabId);
  else reorderTabs(draggedTabId.value, targetTabId, dragOverTabPlacement.value);
  handleTabDragEnd();
}

function handleGroupDragOver(event: DragEvent, groupId: string) {
  if (!draggedTabId.value) return;
  event.preventDefault();
  dragOverTabId.value = "";
  dragOverGroupId.value = groupId;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}

function handleGroupDrop(groupId: string) {
  if (draggedTabId.value) moveTabToGroup(draggedTabId.value, groupId);
  handleTabDragEnd();
}

function openContextMenu(tab: WorkspaceSessionTab, index: number, event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();

  contextMenuGroupId.value = "";
  contextMenuTab.value = tab;
  contextMenuPaneId.value = (activeTabId.value === tab.id ? activePaneId.value : "") || tab.panes[0]?.id || "";
  contextMenuTabIndex.value = index;
  contextMenuPosition.value = { x: event.clientX, y: event.clientY };
  contextMenuVisible.value = true;
}

function paneLabel(tab: WorkspaceSessionTab, pane: WorkspacePane) {
  const name = pane.assetName || t(pane.mode === "empty" ? "WorkspacePane.EmptyTitle" : "WorkspacePane.SetupTitle");
  return `${tab.panes.indexOf(pane) + 1}. ${name}${pane.account ? ` · ${pane.account}` : ""}`;
}

function focusMenuPane(paneId: string) {
  setActivePane(paneId);
  nextTick(() => focusPaneSurface(paneId));
}

function openBroadcastDialog(tab: WorkspaceSessionTab, pane: WorkspacePane) {
  hideContextMenu();
  setActivePane(pane.id);
  broadcastDialogTabId.value = tab.id;
  broadcastDialogPaneId.value = pane.id;
  broadcastDialogOpen.value = true;
}

function broadcastActions(tab: WorkspaceSessionTab, pane: WorkspacePane): DropdownMenuItem[] {
  const group = broadcast.value;
  if (group?.tabId === tab.id)
    return [
      tabMenuItem(
        {
          label: t("TerminalBroadcast.EditTargets"),
          onSelect: () => {
            const source = tab.panes.find((item) => item.id === group.sourceId);
            if (source) openBroadcastDialog(tab, source);
          }
        },
        "i-lucide-list-checks"
      ),
      tabMenuItem(
        {
          label: t("TerminalBroadcast.Stop"),
          onSelect: () => {
            hideContextMenu();
            stopKokoTerminalBroadcast();
          }
        },
        "i-lucide-square"
      ),
      tabMenuItem(
        {
          label: t("TerminalBroadcast.MakeSource"),
          children: tab.panes
            .filter((item) => item.id === group.sourceId || group.targetIds.includes(item.id))
            .map((item) => ({
              label: paneLabel(tab, item),
              icon: item.id === group.sourceId ? "i-lucide-check" : "i-lucide-terminal",
              disabled: item.id === group.sourceId || !isKokoBroadcastAvailable(item.id),
              onSelect: () => {
                hideContextMenu();
                if (setKokoBroadcastSource(item.id)) {
                  swapPanes(tab.id, group.sourceId, item.id);
                  focusMenuPane(item.id);
                }
              }
            }))
        },
        "i-lucide-radio"
      )
    ];
  if (pane.protocol !== "ssh") return [];
  return [
    tabMenuItem(
      {
        label: t("TerminalBroadcast.Title"),
        disabled: !isKokoBroadcastAvailable(pane.id) || pane.status !== "connected" || Boolean(pane.connectionProgress),
        onSelect: () => {
          openBroadcastDialog(tab, pane);
        }
      },
      "i-lucide-radio"
    )
  ];
}

function layoutActions(tab: WorkspaceSessionTab, pane: WorkspacePane): DropdownMenuItem[] {
  if (broadcast.value?.tabId === tab.id) return [{ type: "separator" }, ...broadcastActions(tab, pane)];
  const items: DropdownMenuItem[] = [];
  if (tab.panes.length > 1) items.push({ type: "label", label: paneLabel(tab, pane) });
  for (const [direction, label, icon] of [
    ["vertical", "TabMenu.SplitVertically", "i-lucide-columns-2"],
    ["horizontal", "TabMenu.SplitHorizontally", "i-lucide-rows-2"]
  ] as const) {
    if (!canSplitWorkspace(tab.id, direction)) continue;
    items.push(
      tabMenuItem(
        {
          label: t(label),
          kbds: shortcuts.kbds(direction === "vertical" ? "splitVertical" : "splitHorizontal"),
          onSelect: () => {
            hideContextMenu();
            splitSession(tab, direction, pane.id);
          }
        },
        icon
      )
    );
  }
  if (tab.panes.length > 1)
    items.push(
      tabMenuItem(
        {
          label: t("WorkspacePane.ClosePane"),
          onSelect: () => {
            hideContextMenu();
            void closePane(pane.id);
          }
        },
        "i-lucide-panel-top-close"
      )
    );
  items.push(...broadcastActions(tab, pane));
  return items.length ? [{ type: "separator" }, ...items] : [];
}

const contextMenuItems = computed<DropdownMenuItem[]>(() => {
  const group = tabGroups.value.find((item) => item.id === contextMenuGroupId.value);
  if (group)
    return [
      tabMenuItem(
        {
          label: t(group.collapsed ? "TabMenu.ExpandGroup" : "TabMenu.CollapseGroup"),
          onSelect: () => {
            toggleTabGroup(group.id);
            hideContextMenu();
          }
        },
        "i-lucide-fold-vertical"
      ),
      tabMenuItem(
        {
          label: t(group.saved ? "TabMenu.RenameGroup" : "TabMenu.NameAndSaveGroup"),
          onSelect: () => openGroupEditor("", group)
        },
        "i-lucide-pencil"
      ),
      tabMenuItem(
        {
          label: t("TabMenu.Ungroup"),
          onSelect: () => {
            ungroupTabs(group.id);
            hideContextMenu();
          }
        },
        "i-lucide-ungroup"
      )
    ];
  const tab = contextMenuTab.value;
  const index = contextMenuTabIndex.value;
  if (!tab || index < 0) return [];

  const pane = tab.panes.find((item) => item.id === contextMenuPaneId.value) || tab.panes[0];
  if (tab.page)
    return [
      tabMenuItem(
        {
          label: t("TabMenu.CloseCurrent"),
          kbds: shortcuts.kbds("closeTab"),
          onSelect: () => {
            hideContextMenu();
            void closeTab(tab);
          }
        },
        "i-lucide-x"
      ),
      tabMenuItem(
        {
          label: t("TabMenu.CloseOther"),
          disabled: tabs.value.length < 2,
          onSelect: () => {
            hideContextMenu();
            void closeOtherSessions(tab.id);
          }
        },
        "i-lucide-copy-x"
      )
    ];
  if (!pane) return [];
  const surface = toSurfaceTab(pane);
  const hasToken = Boolean(pane.payload?.id || pane.payload?.token?.id);

  if (props.standalone) {
    return [
      tabMenuItem(
        {
          label: t("TabMenu.CloneConnect"),
          kbds: shortcuts.kbds("cloneTab"),
          disabled: !hasToken,
          onSelect: () => {
            hideContextMenu();
            void cloneSession(surface);
          }
        },
        "i-lucide-copy"
      ),
      tabMenuItem(
        {
          label: t("TabMenu.Reconnect"),
          disabled: !hasToken,
          onSelect: () => {
            hideContextMenu();
            void reconnectSession(surface);
          }
        },
        "i-lucide-refresh-cw"
      ),
      tabMenuItem(
        {
          label: t("TabMenu.RenameTitle"),
          onSelect: () => openRenameModal(tab)
        },
        "i-lucide-pencil"
      ),
      tabMenuItem(
        {
          label: t("TabMenu.FullscreenCurrent"),
          kbds: shortcuts.kbds("fullscreen"),
          onSelect: () => {
            hideContextMenu();
            void enterFullscreenMode(tab.id);
          }
        },
        "i-lucide-fullscreen"
      ),
      ...layoutActions(tab, pane),
      { type: "separator" as const },
      tabMenuItem(
        {
          label: t("TabMenu.CloseCurrent"),
          kbds: shortcuts.kbds("closeTab"),
          onSelect: () => {
            hideContextMenu();
            void closeTab(tab);
          }
        },
        "i-lucide-x"
      )
    ];
  }

  return [
    tabMenuItem(
      {
        label: t("TabMenu.FocusCurrent"),
        kbds: shortcuts.kbds("focus"),
        onSelect: () => {
          hideContextMenu();
          enterFocusMode(tab.id);
        }
      },
      "i-lucide-maximize-2"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.FullscreenCurrent"),
        kbds: shortcuts.kbds("fullscreen"),
        onSelect: () => {
          hideContextMenu();
          void enterFullscreenMode(tab.id);
        }
      },
      "i-lucide-fullscreen"
    ),
    { type: "separator" as const },
    tabMenuItem(
      {
        label: t("TabMenu.CloneConnect"),
        kbds: shortcuts.kbds("cloneTab"),
        disabled: !hasToken,
        onSelect: () => {
          hideContextMenu();
          void cloneSession(surface);
        }
      },
      "i-lucide-copy"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.Reconnect"),
        disabled: !hasToken,
        onSelect: () => {
          hideContextMenu();
          void reconnectSession(surface);
        }
      },
      "i-lucide-refresh-cw"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.RenameTitle"),
        onSelect: () => {
          openRenameModal(tab);
        }
      },
      "i-lucide-pencil"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.AddToGroup"),
        children: [
          { label: t("TabMenu.NewGroup"), icon: "i-lucide-plus", onSelect: () => openGroupEditor(tab.id) },
          ...tabGroups.value.map((group) => ({
            label: groupDisplayTitle(group),
            icon: "i-lucide-group",
            disabled: tab.group?.id === group.id,
            onSelect: () => {
              moveTabToGroup(tab.id, group.id);
              hideContextMenu();
            }
          }))
        ]
      },
      "i-lucide-group"
    ),
    ...(tab.group
      ? [
          tabMenuItem(
            {
              label: t("TabMenu.RemoveFromGroup"),
              onSelect: () => {
                moveTabToGroup(tab.id);
                hideContextMenu();
              }
            },
            "i-lucide-ungroup"
          )
        ]
      : []),
    ...layoutActions(tab, pane),
    { type: "separator" as const },
    tabMenuItem(
      {
        label: t("TabMenu.CloseCurrent"),
        kbds: shortcuts.kbds("closeTab"),
        onSelect: () => {
          hideContextMenu();
          void closeTab(tab);
        }
      },
      "i-lucide-x"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.CloseMore"),
        children: [
          tabMenuItem({
            label: t("TabMenu.CloseOther"),
            disabled: tabs.value.length <= 1,
            onSelect: () => {
              hideContextMenu();
              closeOtherSessions(tab.id);
            }
          }),
          tabMenuItem({
            label: t("TabMenu.CloseLeft"),
            disabled: index === 0,
            onSelect: () => {
              hideContextMenu();
              closeLeftSessions(tab.id);
            }
          }),
          tabMenuItem({
            label: t("TabMenu.CloseRight"),
            disabled: index === tabs.value.length - 1,
            onSelect: () => {
              hideContextMenu();
              closeRightSessions(tab.id);
            }
          }),
          { type: "separator" as const },
          tabMenuItem({
            label: t("TabMenu.CloseAll"),
            disabled: tabs.value.length === 0,
            onSelect: () => {
              hideContextMenu();
              closeAllSessions();
            }
          })
        ]
      },
      "i-lucide-copy-x"
    ),
    tabMenuItem(
      {
        label: t("TabMenu.ReopenClosed"),
        kbds: shortcuts.kbds("reopenClosedTab"),
        disabled: !canReopenClosedTab.value,
        onSelect: () => {
          hideContextMenu();
          void reopenClosedTab();
        }
      },
      "i-lucide-history"
    )
  ];
});

const tabMenuItems = computed(
  () =>
    [
      ...tabs.value.map((tab) => ({
        label: tab.group ? `${groupDisplayTitle(tab.group)} · ${tabDisplayTitle(tab)}` : tabDisplayTitle(tab),
        type: "checkbox" as const,
        checked: activeTabId.value === tab.id,
        onSelect: () => selectTab(tab.id)
      })),
      {
        type: "separator" as const
      },
      {
        label: t("TabMenu.CloseCurrent"),
        icon: "i-lucide-x",
        kbds: shortcuts.kbds("closeTab"),
        ui: { itemLeadingIcon: "size-4 w-4 shrink-0 text-[var(--app-muted)]" },
        disabled: !activeTab.value,
        onSelect: () => {
          if (activeTab.value) closeSession(activeTab.value.id);
        }
      },
      {
        label: t("TabMenu.CloseOther"),
        icon: "i-lucide-copy-x",
        ui: { itemLeadingIcon: "size-4 w-4 shrink-0 text-[var(--app-muted)]" },
        disabled: !activeTab.value || tabs.value.length < 2,
        onSelect: () => {
          if (activeTab.value) closeOtherSessions(activeTab.value.id);
        }
      },
      {
        label: t("TabMenu.CloseAll"),
        icon: "i-lucide-trash-2",
        ui: { itemLeadingIcon: "size-4 w-4 shrink-0 text-[var(--app-muted)]" },
        disabled: tabs.value.length === 0,
        onSelect: () => {
          void closeAllSessions();
        }
      }
    ] as DropdownMenuItem[]
);

function updateOverflow() {
  const el = tabStripRef.value;
  if (!el) {
    hasOverflow.value = false;
    hasLeftHidden.value = false;
    hasRightHidden.value = false;
    return;
  }

  hasOverflow.value = el.scrollWidth > el.clientWidth + 1;
  hasLeftHidden.value = hasOverflow.value && el.scrollLeft > 1;
  hasRightHidden.value = hasOverflow.value && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

function scrollActiveTabIntoView(behavior: ScrollBehavior = "smooth") {
  const el = tabStripRef.value;
  if (!el || !activeTabId.value) return;

  const activeButton = [...el.querySelectorAll<HTMLElement>("[data-tab-id], [data-group-active='true']")].find(
    (button) => button.dataset.tabId === activeTabId.value || button.dataset.groupActive === "true"
  );
  if (!activeButton) return;

  const viewportRect = el.getBoundingClientRect();
  const activeRect = activeButton.getBoundingClientRect();
  const edgeZone = el.clientWidth * 0.3;
  const activeCenter = activeRect.left + activeRect.width / 2;
  const viewportCenter = viewportRect.left + viewportRect.width / 2;
  const isOutsideViewport = activeRect.left < viewportRect.left || activeRect.right > viewportRect.right;
  const isNearHiddenLeft = el.scrollLeft > 1 && activeCenter < viewportRect.left + edgeZone;
  const isNearHiddenRight =
    el.scrollLeft + el.clientWidth < el.scrollWidth - 1 && activeCenter > viewportRect.right - edgeZone;

  if (!isOutsideViewport && !isNearHiddenLeft && !isNearHiddenRight) return;

  el.scrollTo({
    left: el.scrollLeft + activeCenter - viewportCenter,
    behavior
  });
}

function selectTab(id: string) {
  setActiveSession(id);
  nextTick(scrollActiveTabIntoView);
}

function isTypingIntoEditable(event: KeyboardEvent) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".xterm")) return false;
  if (target.isContentEditable || target.closest(".cm-editor")) return true;

  const tagName = target.tagName;
  return (
    tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT" || target.getAttribute("role") === "textbox"
  );
}

function syncShortcutHintsVisibility(event: KeyboardEvent) {
  showShortcutHints.value =
    shortcuts.sessionDigitShortcuts.value &&
    tabs.value.length >= 2 &&
    !isTypingIntoEditable(event) &&
    usesPrimaryTabModifier(event);
}

function clearShortcutHints() {
  showShortcutHints.value = false;
}

function scrollTabStrip(direction: "left" | "right") {
  const el = tabStripRef.value;
  if (!el) return;

  const distance = Math.max(120, Math.round(el.clientWidth * 0.6));
  el.scrollBy({
    left: direction === "left" ? -distance : distance,
    behavior: "smooth"
  });
}

let resizeObserver: ResizeObserver | null = null;

watch(
  tabStripRef,
  (el, previous) => {
    previous?.removeEventListener("scroll", updateOverflow);
    resizeObserver?.disconnect();
    updateOverflow();
    scrollActiveTabIntoView("auto");

    if (!el) return;

    resizeObserver = new ResizeObserver(() => {
      updateOverflow();
    });
    resizeObserver.observe(el);
    el.addEventListener("scroll", updateOverflow, {
      passive: true
    });
  },
  { flush: "post" }
);

useEventListener(window, "keydown", syncShortcutHintsVisibility);

useEventListener(window, "keyup", (event: KeyboardEvent) => {
  syncShortcutHintsVisibility(event);
});

useEventListener(window, "blur", clearShortcutHints);
useEventListener(document, "visibilitychange", () => {
  if (document.visibilityState !== "visible") clearShortcutHints();
});

onBeforeUnmount(() => {
  tabStripRef.value?.removeEventListener("scroll", updateOverflow);
  resizeObserver?.disconnect();
  resizeObserver = null;
  clearShortcutHints();
});

watch(
  tabs,
  () =>
    nextTick(() => {
      if (!tabs.value.length || tabs.value.length < 2) clearShortcutHints();
      updateOverflow();
      scrollActiveTabIntoView();
    }),
  { deep: true }
);

watch(activeTabId, () => nextTick(scrollActiveTabIntoView));
</script>

<template>
  <div
    data-ai-context="workspace"
    class="workspace-tab-header flex h-full min-w-0 items-center gap-1 pe-1 sm:gap-2"
    :class="{ 'ps-1': !$slots.leading }"
  >
    <div
      v-if="!props.standalone && ($slots.leading || workbench?.scope.value)"
      class="workspace-tab-leading flex h-full min-w-max shrink-0 items-center gap-1.5"
    >
      <slot name="leading" />
      <nav
        v-if="workbench?.scope.value"
        class="flex shrink-0 items-center gap-0.5 sm:gap-1"
        :aria-label="t('Common.Workspace')"
      >
        <UTooltip v-for="page in pinnedPages" :key="page" :text="workbench.labels.value[page]" :delay-duration="150">
          <button
            type="button"
            class="workspace-session-tab grid size-7 shrink-0 place-items-center rounded-md transition-colors sm:w-8"
            :class="workbench.active.value === page ? 'workspace-session-tab-active' : 'text-muted'"
            :aria-label="workbench.labels.value[page]"
            :aria-current="workbench.active.value === page ? 'page' : undefined"
            @click="workbench.select(page)"
          >
            <UIcon
              :name="workbenchIcons[page]"
              class="size-4"
              :class="{ 'text-primary': workbench.active.value === page }"
            />
          </button>
        </UTooltip>
      </nav>
    </div>

    <UTooltip v-if="!props.standalone && hasLeftHidden" :text="t('TabMenu.ScrollLeft')" :delay-duration="150">
      <button
        type="button"
        class="workspace-tab-overflow hidden size-5 shrink-0 items-center justify-center rounded-lg transition-colors sm:flex disabled:cursor-default disabled:opacity-40"
        :disabled="!hasLeftHidden"
        :aria-label="t('TabMenu.ScrollLeft')"
        @click="scrollTabStrip('left')"
      >
        <UIcon name="i-lucide-chevron-left" class="size-3.5 text-[var(--app-muted)]" />
      </button>
    </UTooltip>

    <div
      v-if="tabs.length"
      class="workspace-tab-capsule flex min-w-0 max-w-full shrink items-center rounded-lg"
      :style="{ width: tabStripIdealWidth }"
    >
      <div ref="tabStripRef" class="workspace-tab-strip flex w-full min-w-0 items-center gap-1 overflow-x-auto">
        <template v-for="entry in tabStripEntries" :key="entry.kind === 'group' ? entry.group.id : entry.tab.id">
          <div
            v-if="entry.kind === 'group'"
            ref="groupElements"
            :data-group-id="entry.group.id"
            :data-group-collapsed="entry.group.collapsed"
            :data-group-active="entry.active && entry.group.collapsed"
            class="workspace-tab-group relative flex h-7 w-max min-w-0 max-w-44 shrink-0 items-center rounded-md"
            :class="{
              'workspace-tab-group-drop': dragOverGroupId === entry.group.id
            }"
            @contextmenu.prevent.stop="openGroupContextMenu(entry.group, $event)"
            @dragenter="handleGroupDragOver($event, entry.group.id)"
            @dragover="handleGroupDragOver($event, entry.group.id)"
            @dragleave="dragOverGroupId = ''"
            @drop.prevent.stop="handleGroupDrop(entry.group.id)"
          >
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              class="workspace-tab-group-label min-h-[22px] leading-none min-w-0 flex-1 gap-1 p-1 text-2xs"
              :aria-expanded="!entry.group.collapsed"
              :aria-label="`${t(entry.group.collapsed ? 'TabMenu.ExpandGroup' : 'TabMenu.CollapseGroup')}: ${groupDisplayTitle(entry.group)}`"
              :title="groupDisplayTitle(entry.group)"
              @click.stop="toggleTabGroup(entry.group.id)"
            >
              <span class="min-w-0 flex-1 truncate">{{ groupDisplayTitle(entry.group) }}</span>
              <span class="shrink-0 tabular-nums">{{ entry.count }}</span>
            </UButton>
          </div>
          <button
            v-else
            v-show="!entry.hidden"
            :data-tab-id="entry.tab.id"
            :title="tabTooltip(entry.tab)"
            :data-group-end="entry.tab.group?.id !== tabs[entry.index + 1]?.group?.id"
            type="button"
            :draggable="!props.standalone"
            class="workspace-session-tab group relative flex h-7 min-w-24 max-w-(--workspace-session-tab-width) basis-(--workspace-session-tab-width) grow shrink items-center gap-1.5 rounded-md px-2 text-left leading-none transition-colors"
            :class="[
              activeTabId === entry.tab.id ? 'workspace-session-tab-active' : 'text-[var(--app-muted)]',
              draggedTabId === entry.tab.id ? 'opacity-60' : '',
              entry.tab.group && !props.standalone ? 'workspace-session-tab-grouped' : '',
              dragOverTabId === entry.tab.id && dragOverTabPlacement === 'group' ? 'workspace-tab-group-drop' : ''
            ]"
            @click.stop="selectTab(entry.tab.id)"
            @contextmenu.prevent="openContextMenu(entry.tab, entry.index, $event)"
            @dragstart="handleTabDragStart($event, entry.tab.id)"
            @dragend="handleTabDragEnd"
            @dragenter.prevent="handleTabDragOver($event, entry.tab.id)"
            @dragover.prevent="handleTabDragOver($event, entry.tab.id)"
            @dragleave.prevent="dragOverTabId = dragOverTabId === entry.tab.id ? '' : dragOverTabId"
            @drop.prevent="handleTabDrop(entry.tab.id)"
          >
            <span
              v-if="dragOverTabId === entry.tab.id && dragOverTabPlacement !== 'group'"
              class="pointer-events-none absolute inset-y-1 z-10 w-0.5 rounded-full bg-primary"
              :class="dragOverTabPlacement === 'after' ? '-right-[3px]' : '-left-[3px]'"
            />
            <span class="relative grid size-(--sidebar-icon-size) shrink-0 place-items-center">
              <span
                v-if="shouldShowShortcutHint(entry.index)"
                class="workspace-session-tab-shortcut pointer-events-none absolute -top-2 left-1/2 z-10 -translate-x-1/2 rounded px-1 py-0.5 font-ui-mono text-[9px] font-medium leading-none"
              >
                {{ shortcutHintLabel(entry.index) }}
              </span>
              <UIcon v-if="entry.tab.page" :name="workbenchIcons[entry.tab.page]" class="size-4 text-primary" />
              <AppAssetIcon
                v-else
                :src="tabIcon(entry.tab).src"
                :fallback="tabIcon(entry.tab).fallback"
                :class="entry.tab.status === 'failed' ? 'opacity-40' : ''"
              />
              <template v-if="entry.tab.panes?.some((pane) => hasUnreadTerminalAlarm(pane.id))">
                <span
                  class="absolute -top-px -right-px size-[calc(6*var(--app-ui-unit))] rounded-full bg-error"
                  aria-hidden="true"
                />
                <span class="sr-only">{{ t("TerminalAlarm.Unread") }}</span>
              </template>
              <template v-else-if="entry.tab.panes?.some((pane) => hasUnreadTerminalNotification(pane.id))">
                <span
                  class="absolute -top-px -right-px size-[calc(6*var(--app-ui-unit))] rounded-full bg-info"
                  aria-hidden="true"
                />
                <span class="sr-only">{{ t("TerminalAlarm.UnreadNotification") }}</span>
              </template>
              <template v-else-if="entry.tab.panes?.some((pane) => hasUnreadTerminalOutput(pane.id))">
                <span
                  class="absolute -top-px -right-px size-[calc(6*var(--app-ui-unit))] rounded-full bg-(--app-fg)"
                  aria-hidden="true"
                />
                <span class="sr-only">{{ t("WorkspacePane.UnreadOutput") }}</span>
              </template>
              <span
                v-if="!entry.tab.page"
                class="workspace-session-tab-status absolute -bottom-px -right-px size-[calc(6*var(--app-ui-unit))] rounded-full"
                :class="
                  entry.tab.status === 'connected'
                    ? 'bg-success'
                    : entry.tab.status === 'ready'
                      ? 'bg-info'
                      : entry.tab.status === 'failed'
                        ? 'bg-error'
                        : 'bg-(--app-text-muted)'
                "
              />
            </span>
            <span
              class="min-w-0 flex-1 truncate font-ui-mono text-2xs tracking-[0.01em]"
              :class="activeTabId === entry.tab.id ? 'font-medium' : ''"
            >
              {{ tabDisplayTitle(entry.tab) }}
            </span>
            <UIcon
              v-if="broadcast?.tabId === entry.tab.id"
              name="i-lucide-radio"
              class="size-3 shrink-0 text-warning"
              :aria-label="t('TerminalBroadcast.Active', { count: broadcast.targetIds.length })"
            />
            <span
              class="workspace-session-tab-close flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 transition-colors hover:bg-elevated hover:text-foreground hover:opacity-100"
              @click.stop="void closeTab(entry.tab)"
            >
              <UIcon name="i-lucide-x" class="size-2.5" />
            </span>
            <span
              v-if="
                activeTabId !== entry.tab.id &&
                entry.index < tabs.length - 1 &&
                tabs[entry.index + 1]?.id !== activeTabId
              "
              class="workspace-session-tab-divider pointer-events-none absolute top-1/2 -right-[5px] hidden h-4 -translate-y-1/2 border-r"
            />
          </button>
        </template>
      </div>
    </div>

    <WorkspaceAddSessionPopover v-if="showAddSession" />

    <UTooltip v-if="!props.standalone && hasRightHidden" :text="t('TabMenu.ScrollRight')" :delay-duration="150">
      <button
        type="button"
        class="workspace-tab-overflow hidden size-5 shrink-0 items-center justify-center rounded-lg transition-colors sm:flex disabled:cursor-default disabled:opacity-40"
        :disabled="!hasRightHidden"
        :aria-label="t('TabMenu.ScrollRight')"
        @click="scrollTabStrip('right')"
      >
        <UIcon name="i-lucide-chevron-right" class="size-3.5 text-[var(--app-muted)]" />
      </button>
    </UTooltip>

    <UDropdownMenu
      v-if="!props.standalone && hasOverflow"
      :items="tabMenuItems"
      :content="{ align: 'end', side: 'bottom' }"
      :ui="{
        ...tabDropdownUi,
        content: 'min-w-64 w-max max-w-80 max-h-64 overflow-y-auto p-1',
        item: 'py-1.5 text-sm min-w-0 gap-2 items-center',
        label: 'truncate'
      }"
    >
      <button
        type="button"
        class="workspace-tab-overflow flex size-5 shrink-0 items-center justify-center rounded-lg transition-colors"
        :aria-label="t('TabMenu.SwitchTab')"
      >
        <UIcon name="i-lucide-ellipsis" class="size-3.5 text-[var(--app-muted)]" />
      </button>
    </UDropdownMenu>

    <UDropdownMenu
      :open="contextMenuVisible"
      :items="contextMenuItems"
      size="sm"
      :content="{ align: 'start', side: 'bottom' }"
      :ui="tabDropdownUi"
      @update:open="
        (open) => {
          if (!open) hideContextMenu();
          else contextMenuVisible = open;
        }
      "
    >
      <div
        class="fixed pointer-events-none"
        :style="{
          left: `${contextMenuPosition.x}px`,
          top: `${contextMenuPosition.y}px`,
          width: '1px',
          height: '1px'
        }"
      />
    </UDropdownMenu>

    <WorkspaceTerminalBroadcast
      v-if="broadcastDialogOpen && broadcastDialogTab && broadcastDialogPane"
      v-model:open="broadcastDialogOpen"
      :tab="broadcastDialogTab"
      :pane="broadcastDialogPane"
    />

    <UModal v-model:open="groupEditorOpen" :title="t(groupEditorId ? 'TabMenu.RenameGroup' : 'TabMenu.NewGroup')">
      <template #body>
        <p class="mb-3 text-sm text-muted">{{ t("SavedGroups.NameHint") }}</p>
        <UInput
          v-model="groupName"
          :aria-label="t('TabMenu.GroupName')"
          :placeholder="t('TabMenu.GroupName')"
          :maxlength="80"
          autofocus
          @keydown.enter.prevent="submitGroup"
        />
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="groupEditorOpen = false">
            {{ t("Transcode.Cancel") }}
          </UButton>
          <UButton :disabled="!groupName.trim()" @click="submitGroup">{{ t("Transcode.Confirm") }}</UButton>
        </div>
      </template>
    </UModal>

    <UModal :open="renameModalOpen" :title="t('TabMenu.RenameTitle')" @update:open="updateRenameModal">
      <template #body>
        <div class="space-y-3">
          <UInput v-model="renameValue" :placeholder="t('TabMenu.RenamePlaceholder')" autofocus />
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="updateRenameModal(false)">
            {{ t("Transcode.Cancel") }}
          </UButton>
          <UButton :disabled="renameDisabled" @click="submitRename">
            {{ t("Transcode.Confirm") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

<style scoped>
.workspace-tab-header {
  background: var(--app-header-bg);
}

.workspace-tab-leading {
  width: var(--workspace-sidebar-width, 0px);
  transition: width var(--workspace-sidebar-duration, 240ms) cubic-bezier(0.22, 1, 0.36, 1);
}

@media (prefers-reduced-motion: reduce) {
  .workspace-tab-leading {
    transition: none;
  }
}

.workspace-tab-capsule {
  background: transparent;
}

.workspace-tab-overflow {
  background: color-mix(in srgb, var(--app-surface-panel) 86%, var(--app-surface-header) 14%);
  border: 1px solid color-mix(in srgb, var(--app-border) 86%, transparent);
  color: var(--app-muted);
}

.workspace-tab-overflow:hover:not(:disabled) {
  background-color: var(--app-hover-soft);
  color: var(--app-fg);
}

.workspace-session-tab-shortcut {
  color: color-mix(in srgb, var(--app-fg) 82%, transparent);
  background: color-mix(in srgb, var(--color-bg-kbd) 82%, transparent);
  border: 1px solid color-mix(in srgb, var(--app-border) 78%, transparent);
  box-shadow: 0 6px 18px color-mix(in srgb, black 10%, transparent);
  white-space: nowrap;
}

.workspace-session-tab-active {
  background-color: color-mix(in srgb, var(--app-fg) 8%, transparent);
  border: 0;
  box-shadow: none;
  color: var(--ui-text-highlighted);
  outline: none;
}

.workspace-session-tab:hover {
  background-color: var(--app-hover-soft);
}

.workspace-session-tab-status {
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--app-surface-panel-strong) 88%, white 12%);
}

.workspace-session-tab-divider {
  border-color: color-mix(in srgb, var(--app-border) 75%, var(--app-fg) 25%);
}

.workspace-tab-group-label {
  color: var(--workspace-tab-group-foreground);
  background: var(--workspace-tab-group-accent);
}

.workspace-tab-group-drop {
  background: var(--app-hover-strong);
  outline: 2px solid var(--workspace-tab-group-accent);
  outline-offset: -2px;
}

.workspace-tab-group[data-group-collapsed="false"]::after,
.workspace-session-tab-grouped::after {
  content: "";
  position: absolute;
  bottom: -4px;
  left: 0;
  right: 0;
  border-bottom: 1px solid var(--workspace-tab-group-accent);
  pointer-events: none;
}

.workspace-session-tab-grouped::after {
  left: -4px;
}

.workspace-session-tab-grouped[data-group-end="true"]::after {
  border-bottom-right-radius: 1px;
}

.workspace-tab-strip {
  padding-block: 4px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

@media (max-width: 639px) {
  .workspace-tab-strip {
    scroll-snap-type: x mandatory;
  }

  .workspace-tab-strip > * {
    scroll-snap-align: start;
  }
}

.workspace-tab-strip::-webkit-scrollbar {
  display: none;
}
</style>
