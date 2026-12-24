import { useEventListener, useTimeoutFn } from "@vueuse/core";
import { desktopListen, desktopWindow, useDesktopSubscription } from "~/shared/desktop/bridge";

export function useWorkspaceFullscreenShortcuts() {
  const shortcuts = useAppShortcuts();
  const { activeTabId, enterFullscreenMode, exitFocusMode, focusMode, nativeFullscreen, workspaceFullscreen } =
    useWorkspaceTabs();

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

  // Let the terminal receive Escape immediately, even when it is held.
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.repeat || !canExit.value || shortcuts.blocked(event)) return;
    const target = event.target;
    if (typeof Element !== "undefined" && target instanceof Element && target.closest("[data-asset-search]")) return;
    escapeHold.start();
  };

  const handleFullscreenShortcut = (event: KeyboardEvent) => {
    if (shortcuts.blocked(event) || !shortcuts.matches("fullscreen", event)) return;
    if (!workspaceFullscreen.value && !nativeFullscreen.value && !activeTabId.value) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void toggleFullscreen();
  };

  useEventListener(window, "keydown", handleEscape, { capture: true });
  useEventListener(
    window,
    "keyup",
    (event) => {
      if (event.key === "Escape") escapeHold.stop();
    },
    { capture: true }
  );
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
