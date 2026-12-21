import { compileTerminalHighlightPattern, createTerminalRuleId } from "~/shared/terminalHighlights";

export interface TerminalAlarmRule {
  id: string;
  /** Plain text, matched literally like highlight rules. */
  pattern: string;
  caseSensitive: boolean;
  enabled: boolean;
}

export interface CompiledTerminalAlarmRule {
  rule: TerminalAlarmRule;
  pattern: RegExp;
}

export interface TerminalAlarmEvent {
  id: string;
  sessionId: string;
  sessionName: string;
  ruleId: string;
  pattern: string;
  /** Last matching line; it stays inside Luna and is never sent to system notifications. */
  line: string;
  count: number;
  firstAt: number;
  lastAt: number;
  read: boolean;
}

export interface TerminalAlarmMatch {
  sessionId: string;
  sessionName: string;
  rule: TerminalAlarmRule;
  line: string;
}

/** Matches of the same rule in the same session closer than this are one event, e.g. the lines of a stack trace. */
export const TERMINAL_ALARM_GROUP_MS = 3000;
const MAX_EVENTS = 200;

export const createTerminalAlarmRule = (): TerminalAlarmRule => ({
  id: createTerminalRuleId(),
  pattern: "",
  caseSensitive: false,
  enabled: true
});

export function normalizeTerminalAlarmRules(value: unknown): TerminalAlarmRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rule = item as Record<string, unknown>;
    if (typeof rule.id !== "string" || typeof rule.pattern !== "string") return [];
    return [
      {
        id: rule.id,
        pattern: rule.pattern,
        caseSensitive: rule.caseSensitive === true,
        enabled: rule.enabled !== false
      }
    ];
  });
}

/** Enabled rules with a pattern; matching is the same literal matching as highlight rules. */
export function compileTerminalAlarmRules(rules: readonly TerminalAlarmRule[]): CompiledTerminalAlarmRule[] {
  return rules.flatMap((rule) => {
    if (!rule.enabled) return [];
    const pattern = compileTerminalHighlightPattern(rule);
    return pattern ? [{ rule, pattern }] : [];
  });
}

/** The first rule that matches the line. */
export function matchTerminalAlarmLine(line: string, rules: readonly CompiledTerminalAlarmRule[]) {
  for (const { rule, pattern } of rules) {
    pattern.lastIndex = 0;
    if (pattern.test(line)) return rule;
  }
  return null;
}

/**
 * Adds a match to the events, newest first. A match within TERMINAL_ALARM_GROUP_MS of the latest event for the same
 * session and rule is counted on that event instead of creating a new one; `created` tells whether to notify.
 */
export function recordTerminalAlarm(
  events: readonly TerminalAlarmEvent[],
  match: TerminalAlarmMatch,
  now: number
): { events: TerminalAlarmEvent[]; created: boolean } {
  const index = events.findIndex((event) => event.sessionId === match.sessionId && event.ruleId === match.rule.id);
  const latest = events[index];
  if (latest && now - latest.lastAt <= TERMINAL_ALARM_GROUP_MS) {
    const grouped = { ...latest, line: match.line, count: latest.count + 1, lastAt: now, read: false };
    return { events: [grouped, ...events.filter((event) => event !== latest)], created: false };
  }
  const event: TerminalAlarmEvent = {
    id: createTerminalRuleId(),
    sessionId: match.sessionId,
    sessionName: match.sessionName,
    ruleId: match.rule.id,
    pattern: match.rule.pattern,
    line: match.line,
    count: 1,
    firstAt: now,
    lastAt: now,
    read: false
  };
  return { events: [event, ...events].slice(0, MAX_EVENTS), created: true };
}
