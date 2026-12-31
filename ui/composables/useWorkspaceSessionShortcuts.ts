import { isWorkspaceTourActive } from "~/composables/useWorkspaceTour";
import { desktopInvoke, desktopListen, useDesktopSubscription } from "~/shared/desktop/bridge";
import type { WorkspaceSplitDirection } from "~/composables/useWorkspaceTabs";

export function useWorkspaceSessionShortcuts(
  enabled: () => boolean = () => true,
  openNewSession: () => void = () => {
    if (isDesktopRuntime()) void desktopInvoke("open_new_session");
  },
  reopenClosedTab?: () => void
) {
  const shortcuts = useAppShortcuts();
  const { cloneSession } = useWorkspaceTabMenu();
  const { isMacOS } = usePlatform();
  const { open: settingsOpen } = useSettingsWindow();
  const {
    activeTabId,
    tabs,
    closeSession,
    focusMode,
    enterFocusMode,
    exitFocusMode,
    activateAdjacentSession,
    setActiveSession,
    canSplitWorkspace,
    splitWorkspace
  } = useWorkspaceTabs();
  const toggleFocus = () => {
    if (focusMode.value) void exitFocusMode();
    else if (activeTabId.value) enterFocusMode(activeTabId.value);
  };
  const split = (direction: WorkspaceSplitDirection) => {
    if (!canSplitWorkspace(activeTabId.value, direction)) return;
    splitWorkspace(activeTabId.value, direction);
    setActiveSession(activeTabId.value);
  };

  useEventListener(
    window,
    "keydown",
    (event: KeyboardEvent) => {
      if (shortcuts.blocked(event)) return;
      if (shortcuts.matches("newSession", event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) openNewSession();
        return;
      }
      // Works with no tab open: that is when reopening the last closed tab matters most.
      if (reopenClosedTab && enabled() && shortcuts.matches("reopenClosedTab", event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) reopenClosedTab();
        return;
      }
      if (!enabled() || !tabs.value.length) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const editable =
        target &&
        !target.closest(".xterm") &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], .cm-editor'));
      let action: (() => void) | undefined;
      if (activeTabId.value && shortcuts.matches("closeTab", event)) {
        if (target?.closest(".cm-editor") && event.code === "KeyW" && (event.metaKey || event.ctrlKey)) return;
        action = () => {
          void closeSession(activeTabId.value);
        };
      } else if (activeTabId.value && shortcuts.matches("focus", event)) {
        action = toggleFocus;
      } else if (activeTabId.value && !editable && shortcuts.matches("cloneTab", event)) {
        action = () => {
          const tab = tabs.value.find((tab) => tab.id === activeTabId.value);
          if (tab && (tab.payload?.id || tab.payload?.token?.id)) void cloneSession(tab);
        };
      } else if (activeTabId.value && !editable && shortcuts.matches("splitVertical", event)) {
        action = () => split("vertical");
      } else if (activeTabId.value && !editable && shortcuts.matches("splitHorizontal", event)) {
        action = () => split("horizontal");
      } else if (!editable && (!activeTabId.value || tabs.value.length >= 2)) {
        if (shortcuts.matches("previousTab", event)) action = () => activateAdjacentSession("previous");
        else if (shortcuts.matches("nextTab", event)) action = () => activateAdjacentSession("next");
        else if (shortcuts.sessionDigitShortcuts.value) {
          const primary = isMacOS.value ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
          const digit =
            primary && !event.altKey && !event.shiftKey && event.code.match(/^(?:Digit|Numpad)([1-9])$/)?.[1];
          if (digit) {
            const index =
              Number(digit) === 9 ? tabs.value.length - 1 : Math.min(Number(digit) - 1, tabs.value.length - 1);
            action = () => setActiveSession(tabs.value[index]!.id);
          }
        }
      }
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) action();
    },
    { capture: true }
  );

  onMounted(() =>
    useDesktopSubscription(() =>
      desktopListen<string>("desktop-menu-command", ({ payload }) => {
        if (!enabled() || settingsOpen.value || isWorkspaceTourActive()) return;
        if (payload === "close-current-tab" && activeTabId.value) void closeSession(activeTabId.value);
        if (payload === "toggle-focus-mode") toggleFocus();
      })
    )
  );
}
