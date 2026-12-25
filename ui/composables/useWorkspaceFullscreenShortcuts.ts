import { useEventListener, useTimeoutFn } from "@vueuse/core";
import { getLionWorkspaceSession } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { desktopListen, desktopWindow, useDesktopSubscription } from "~/shared/desktop/bridge";

export function useWorkspaceFullscreenShortcuts() {
  const shortcuts = useAppShortcuts();
  const {
    activeTabId,
    activePaneId,
    enterFullscreenMode,
    exitFocusMode,
    focusMode,
    nativeFullscreen,
    workspaceFullscreen
  } = useWorkspaceTabs();

  const toggleFullscreen = async () => {
    if (workspaceFullscreen.value) {
      await exitFocusMode();
      return;
    }
    if (nativeFullscreen.value) {
      if (isDesktopRuntime()) await desktopWindow.setFullscreen(false);
      return;
    }
    if (activeTabId.value) {
      await enterFullscreenMode(activeTabId.value);
      return;
    }
    if (isDesktopRuntime()) await desktopWindow.toggleFullscreen();
  };

  const canExit = computed(() => focusMode.value || workspaceFullscreen.value || nativeFullscreen.value);
  const escapeHold = useTimeoutFn(
    () => {
      if (workspaceFullscreen.value || nativeFullscreen.value) void toggleFullscreen();
      else if (focusMode.value) void exitFocusMode();
    },
    800,
    { immediate: false }
  );

  // Consume the entire takeover press, even after the desktop unlocks.
  let takeoverPress = false;
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (event.type === "keyup") escapeHold.stop();
    else if (!event.repeat) {
      takeoverPress = false;
      if (shortcuts.blocked(event)) return;
      const target = event.target;
      if (typeof Element !== "undefined" && target instanceof Element && target.closest("[data-asset-search]")) return;
      const desktop = getLionWorkspaceSession(activePaneId.value)?.computerUse;
      const outsidePane =
        typeof Element !== "undefined" &&
        target instanceof Element &&
        target !== document.body &&
        target.closest("[data-pane-id]")?.getAttribute("data-pane-id") !== activePaneId.value;
      if (!desktop?.isLocked() || outsidePane) {
        if (canExit.value) escapeHold.start();
        return;
      }
      escapeHold.stop();
      takeoverPress = true;
      desktop.takeOver();
    }
    if (!takeoverPress) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "keyup") takeoverPress = false;
  };

  const handleFullscreenShortcut = (event: KeyboardEvent) => {
    if (shortcuts.blocked(event) || !shortcuts.matches("fullscreen", event)) return;
    if (!workspaceFullscreen.value && !nativeFullscreen.value && !activeTabId.value) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void toggleFullscreen();
  };

  useEventListener(window, ["keydown", "keyup"], handleEscape, { capture: true });
  useEventListener(window, "blur", escapeHold.stop);
  watch(canExit, (active) => {
    if (!active) escapeHold.stop();
  });
  useEventListener(window, "keydown", handleFullscreenShortcut, { capture: true });

  onMounted(() =>
    useDesktopSubscription(() =>
      desktopListen<string>("desktop-menu-command", ({ payload }) => {
        if (payload === "toggle-fullscreen-mode") void toggleFullscreen();
      })
    )
  );
}
