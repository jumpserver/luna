import type { LionWorkspaceSessionController } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useWorkspaceFullscreenShortcuts } from "./useWorkspaceFullscreenShortcuts";
import { useWorkspaceTabs } from "./useWorkspaceTabs";
import { registerLionWorkspaceSession } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { desktopWindow } from "~/shared/desktop/bridge";

const full = ref(false);

vi.mock("vue", async (original) => ({ ...(await original<typeof import("vue")>()), onMounted: vi.fn() }));
vi.mock("~/composables/useRecentConnections", () => ({ useRecentConnections: vi.fn() }));
vi.mock("~/composables/useAclDialog", () => ({
  closeAclScope: vi.fn(),
  trackAclBatchConnection: vi.fn(),
  useAclDialog: vi.fn()
}));
vi.mock("~/composables/useSettingManager", () => ({ useSettingManager: () => ({ collapse: ref(true) }) }));
vi.mock("@vueuse/core", async (original) => ({
  ...(await original<typeof import("@vueuse/core")>()),
  useFullscreen: () => ({
    isFullscreen: full,
    enter: async () => {
      full.value = true;
    },
    exit: async () => {
      full.value = false;
    }
  })
}));

const keyboard = { lock: vi.fn().mockResolvedValue(undefined), unlock: vi.fn() };
const blocked = vi.fn(() => false);
let scope: ReturnType<typeof effectScope>;
let tabs: ReturnType<typeof useWorkspaceTabs>;

function escape(type: "keydown" | "keyup", repeat = false) {
  const event = Object.assign(new Event(type, { cancelable: true }), { key: "Escape", repeat });
  window.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  if (typeof window === "undefined") vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { keyboard });
  vi.stubGlobal("useAppShortcuts", () => ({ blocked, matches: () => false }));
  vi.stubGlobal("useWorkspaceTabs", () => tabs);
  scope = effectScope();
  scope.run(() => {
    tabs = useWorkspaceTabs();
    tabs.openLocalShell();
    useWorkspaceFullscreenShortcuts();
  });
});

afterEach(async () => {
  await tabs.exitFocusMode();
  tabs.nativeFullscreen.value = false;
  await tabs.closeAllSessions({ force: true });
  scope.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("passes a tap to the terminal and exits after 800 ms even with repeated keydowns", async () => {
  await tabs.enterFullscreenMode(tabs.activeTabId.value);
  expect(keyboard.lock).toHaveBeenCalledWith(["Escape"]);
  const terminal = vi.fn();
  window.addEventListener("keydown", terminal, { once: true });
  expect(escape("keydown").defaultPrevented).toBe(false);
  expect(terminal).toHaveBeenCalledOnce();
  escape("keyup");
  vi.advanceTimersByTime(1000);
  expect(full.value).toBe(true);

  escape("keydown");
  vi.advanceTimersByTime(799);
  escape("keydown", true);
  expect(full.value).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(full.value).toBe(false);
  expect(keyboard.unlock).toHaveBeenCalledOnce();
});

it("leaves a locked desktop alone when Escape is pressed in another split pane", () => {
  const owner = tabs.activePaneId.value;
  const takeOver = vi.fn();
  const release = registerLionWorkspaceSession(owner, {
    computerUse: { isLocked: () => true, takeOver }
  } as unknown as LionWorkspaceSessionController);
  try {
    tabs.splitWorkspace(tabs.activeTabId.value, "vertical");
    expect(tabs.activePaneId.value).not.toBe(owner);
    expect(escape("keydown").defaultPrevented).toBe(false);
    escape("keyup");
    expect(takeOver).not.toHaveBeenCalled();
    tabs.setActivePane(owner);
    expect(escape("keydown").defaultPrevented).toBe(true);
    escape("keyup");
    expect(takeOver).toHaveBeenCalledOnce();
  } finally {
    release();
  }
});

it.runIf(typeof document !== "undefined")(
  "takes over from the assistant button but ignores search and other panes",
  () => {
    const takeOver = vi.fn();
    const release = registerLionWorkspaceSession(tabs.activePaneId.value, {
      computerUse: { isLocked: () => true, takeOver }
    } as unknown as LionWorkspaceSessionController);
    const button = document.createElement("button");
    document.body.append(button);
    const press = () =>
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    try {
      button.focus();
      button.dataset.paneId = "other";
      expect(press()).toBe(true);
      delete button.dataset.paneId;
      button.dataset.assetSearch = "";
      expect(press()).toBe(true);
      delete button.dataset.assetSearch;
      expect(press()).toBe(false);
      expect(takeOver).toHaveBeenCalledOnce();
    } finally {
      button.remove();
      release();
    }
  }
);

it.each([false, true])("keeps the desktop takeover press local with fullscreen=%s", async (fullscreen) => {
  if (fullscreen) await tabs.enterFullscreenMode(tabs.activeTabId.value);
  let locked = true;
  const takeOver = vi.fn(() => {
    locked = false;
  });
  const release = registerLionWorkspaceSession(tabs.activePaneId.value, {
    computerUse: { isLocked: () => locked, takeOver }
  } as unknown as LionWorkspaceSessionController);
  try {
    blocked.mockReturnValueOnce(true);
    expect(escape("keydown").defaultPrevented).toBe(false);
    escape("keyup");
    expect(takeOver).not.toHaveBeenCalled();

    const remote = vi.fn();
    window.addEventListener("keydown", remote, { once: true });
    expect(escape("keydown").defaultPrevented).toBe(true);
    expect(escape("keydown", true).defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(900);
    expect(escape("keyup").defaultPrevented).toBe(true);
    expect(takeOver).toHaveBeenCalledOnce();
    expect(remote).not.toHaveBeenCalled();
    expect(full.value).toBe(fullscreen);
    escape("keydown");
    escape("keyup");
    expect(remote).toHaveBeenCalledOnce();
  } finally {
    release();
  }
});

it("keeps fullscreen usable when permission is denied and tracks browser exits", async () => {
  keyboard.lock.mockRejectedValueOnce(new Error("denied"));
  expect(await tabs.enterFullscreenMode(tabs.activeTabId.value)).toBe(true);
  full.value = false;
  await nextTick();
  expect(tabs.workspaceFullscreen.value).toBe(false);
  expect(tabs.focusMode.value).toBe(false);
});

it("cancels the hold on blur in focus mode without requesting a keyboard lock", () => {
  tabs.enterFocusMode(tabs.activeTabId.value);
  escape("keydown");
  window.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(800);
  expect(tabs.focusMode.value).toBe(true);
  escape("keydown");
  vi.advanceTimersByTime(800);
  expect(tabs.focusMode.value).toBe(false);
  expect(keyboard.lock).not.toHaveBeenCalled();
});

it("only exits a native desktop fullscreen window on hold", async () => {
  vi.stubGlobal("isDesktopRuntime", () => true);
  const setFullscreen = vi.spyOn(desktopWindow, "setFullscreen").mockResolvedValue(undefined);
  tabs.nativeFullscreen.value = true;
  await nextTick();
  escape("keydown");
  escape("keyup");
  vi.advanceTimersByTime(800);
  expect(setFullscreen).not.toHaveBeenCalled();
  escape("keydown");
  vi.advanceTimersByTime(800);
  expect(setFullscreen).toHaveBeenCalledWith(false);
});
