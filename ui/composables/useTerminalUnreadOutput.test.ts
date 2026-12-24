import { beforeEach, describe, expect, it } from "vitest";
import {
  clearTerminalUnreadOutput,
  hasUnreadTerminalOutput,
  markTerminalOutputRead,
  markTerminalOutputUnread
} from "~/composables/useTerminalUnreadOutput";

describe("terminal unread output", () => {
  beforeEach(clearTerminalUnreadOutput);

  it("tracks panes until they are read", () => {
    markTerminalOutputUnread("web-1");
    markTerminalOutputUnread("web-1");
    markTerminalOutputUnread("db-1");
    markTerminalOutputUnread("db-2");
    expect(["web-1", "db-1", "db-2", "app-1"].map(hasUnreadTerminalOutput)).toEqual([true, true, true, false]);

    markTerminalOutputRead(["db-1", "db-2", "app-1"]);
    expect(["web-1", "db-1", "db-2"].map(hasUnreadTerminalOutput)).toEqual([true, false, false]);

    clearTerminalUnreadOutput();
    expect(hasUnreadTerminalOutput("web-1")).toBe(false);
  });
});
