import type { TerminalAlarmRule } from "./terminalAlarms";
import { describe, expect, it } from "vitest";
import {
  compileTerminalAlarmRules,
  matchTerminalAlarmLine,
  normalizeTerminalAlarmRules,
  recordTerminalAlarm,
  TERMINAL_ALARM_GROUP_MS
} from "./terminalAlarms";

const rule = (patch: Partial<TerminalAlarmRule>): TerminalAlarmRule => ({
  id: patch.pattern || "rule",
  pattern: "",
  caseSensitive: false,
  enabled: true,
  ...patch
});

describe("terminal alarm rules", () => {
  it("drops malformed rules", () => {
    expect(
      normalizeTerminalAlarmRules([
        { id: "a", pattern: "Exception", caseSensitive: true, foreground: "#ef4444" },
        { id: "b", pattern: "FAILED", enabled: false },
        { pattern: "x" },
        null
      ])
    ).toEqual([
      rule({ id: "a", pattern: "Exception", caseSensitive: true }),
      rule({ id: "b", pattern: "FAILED", enabled: false })
    ]);
  });

  it("returns the first enabled rule that matches, repeatedly", () => {
    const rules = compileTerminalAlarmRules([
      rule({ pattern: "error", enabled: false }),
      rule({ pattern: "Exception", caseSensitive: true }),
      rule({ pattern: "exit code" }),
      rule({ pattern: "" })
    ]);
    expect(rules).toHaveLength(2);
    expect(matchTerminalAlarmLine("java.io.IOException: closed", rules)?.pattern).toBe("Exception");
    expect(matchTerminalAlarmLine("java.io.IOException: closed", rules)?.pattern).toBe("Exception");
    expect(matchTerminalAlarmLine("exception", rules)).toBeNull();
    expect(matchTerminalAlarmLine("job failed with EXIT CODE 2", rules)?.pattern).toBe("exit code");
    expect(
      matchTerminalAlarmLine("(a+)+$ is just text", compileTerminalAlarmRules([rule({ pattern: "(a+)+$" })]))
    ).not.toBeNull();
  });

  it("groups matches of one rule in one session and starts a new event after a pause", () => {
    const exception = rule({ pattern: "Exception" });
    const match = { sessionId: "pane-1", sessionName: "web-01", rule: exception, line: "IOException" };
    let state = recordTerminalAlarm([], match, 1000);
    expect(state.created).toBe(true);

    state = recordTerminalAlarm(state.events, { ...match, line: "at Main.run" }, 1000 + TERMINAL_ALARM_GROUP_MS);
    expect(state.created).toBe(false);
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ count: 2, line: "at Main.run", firstAt: 1000, read: false });

    state = recordTerminalAlarm(state.events, { ...match, sessionId: "pane-2" }, 5000);
    expect(state.created).toBe(true);
    state = recordTerminalAlarm(state.events, match, 5000 + TERMINAL_ALARM_GROUP_MS + 1);
    expect(state.created).toBe(true);
    expect(state.events.map((event) => [event.sessionId, event.count])).toEqual([
      ["pane-1", 1],
      ["pane-2", 1],
      ["pane-1", 2]
    ]);
  });
});
