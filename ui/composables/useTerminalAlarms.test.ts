import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attentionCount,
  hasUnreadTerminalNotification,
  markTerminalNotificationRead,
  markTerminalNotified,
  showTerminalAlarmNotification
} from "./useTerminalAlarms";

vi.mock("~/utils/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/runtime")>()),
  isDesktopRuntime: () => false
}));

describe("terminal notification attention", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    attentionCount.value = 0;
  });

  it("marks a pane until it is read", () => {
    markTerminalNotified("pane-a");
    markTerminalNotified("pane-a");
    expect(hasUnreadTerminalNotification("pane-a")).toBe(true);
    expect(hasUnreadTerminalNotification("pane-b")).toBe(false);
    markTerminalNotificationRead("pane-a");
    expect(hasUnreadTerminalNotification("pane-a")).toBe(false);
  });

  it.skipIf(typeof document === "undefined")(
    "counts notifications only while the window is in the background and resets on return",
    () => {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      showTerminalAlarmNotification("session", "seen");
      expect(attentionCount.value).toBe(0);

      focus.mockReturnValue(false);
      showTerminalAlarmNotification("session", "first");
      showTerminalAlarmNotification("session", "second");
      expect(attentionCount.value).toBe(2);

      window.dispatchEvent(new Event("focus"));
      expect(attentionCount.value).toBe(2);
      focus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));
      expect(attentionCount.value).toBe(0);
    }
  );
});
