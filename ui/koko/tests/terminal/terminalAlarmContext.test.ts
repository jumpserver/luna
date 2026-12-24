import type { Terminal } from "@xterm/xterm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  canExplainKokoTerminalAlarm,
  readKokoTerminalAlarmContext,
  registerKokoTerminalAlarmContext
} from "#koko/composables/terminal/terminalAlarmContext";
import { isKokoTerminalAiAvailable } from "#koko/composables/terminal/useTerminalAiSessions";

vi.mock("#koko/composables/terminal/useTerminalAiSessions", () => ({ isKokoTerminalAiAvailable: vi.fn() }));
vi.mock("#koko/utils/terminalAlarms", () => ({
  readTerminalAlarmContext: (_terminal: Terminal, line: string) => `before\n${line}`
}));

const terminal = {} as Terminal;

beforeEach(() => {
  vi.mocked(isKokoTerminalAiAvailable).mockReturnValue(true);
});

it("explains only alarms from the current connection of a pane with Terminal AI that allows copying", () => {
  let copyAllowed = true;
  const stop = registerKokoTerminalAlarmContext("pane-1", {
    terminal,
    connectedAt: 1000,
    canCopy: () => copyAllowed,
    validateCopy: () => true
  });
  try {
    expect(canExplainKokoTerminalAlarm("pane-1", 1500)).toBe(true);
    expect(canExplainKokoTerminalAlarm("pane-1", 900)).toBe(false);
    expect(canExplainKokoTerminalAlarm("pane-2", 1500)).toBe(false);

    copyAllowed = false;
    expect(canExplainKokoTerminalAlarm("pane-1", 1500)).toBe(false);

    copyAllowed = true;
    vi.mocked(isKokoTerminalAiAvailable).mockReturnValue(false);
    expect(canExplainKokoTerminalAlarm("pane-1", 1500)).toBe(false);
  } finally {
    stop();
  }
  vi.mocked(isKokoTerminalAiAvailable).mockReturnValue(true);
  expect(canExplainKokoTerminalAlarm("pane-1", 1500)).toBe(false);
});

it("reads context through the pane's clipboard policy and keeps the newer source on reconnect", () => {
  const validateCopy = vi.fn(() => false);
  const stopOld = registerKokoTerminalAlarmContext("pane-1", {
    terminal,
    connectedAt: 1000,
    canCopy: () => true,
    validateCopy
  });
  const stopNew = registerKokoTerminalAlarmContext("pane-1", {
    terminal,
    connectedAt: 2000,
    canCopy: () => true,
    validateCopy: () => true
  });
  try {
    stopOld();
    expect(canExplainKokoTerminalAlarm("pane-1", 2500)).toBe(true);
    expect(readKokoTerminalAlarmContext("pane-1", "Exception")).toBe("before\nException");
    expect(validateCopy).not.toHaveBeenCalled();
  } finally {
    stopNew();
  }

  const stop = registerKokoTerminalAlarmContext("pane-1", {
    terminal,
    connectedAt: 1000,
    canCopy: () => true,
    validateCopy
  });
  try {
    expect(readKokoTerminalAlarmContext("pane-1", "Exception")).toBeNull();
    expect(validateCopy).toHaveBeenCalledWith("before\nException");
  } finally {
    stop();
  }
  expect(readKokoTerminalAlarmContext("pane-1", "Exception")).toBeNull();
});
