import type { Terminal } from "@xterm/xterm";
import { shallowReactive } from "vue";
import { isKokoTerminalAiAvailable } from "#koko/composables/terminal/useTerminalAiSessions";
import { readTerminalAlarmContext } from "#koko/utils/terminalAlarms";

/** A connected koko terminal pane, as the alarms panel may read it to draft an AI prompt about an alarm. */
export interface KokoTerminalAlarmContextSource {
  terminal: Terminal;
  /** When this connection started; alarms raised before it belong to an earlier connection. */
  connectedAt: number;
  canCopy: () => boolean;
  /** Applies the pane's clipboard policy to text leaving the terminal and reports a refusal to the user. */
  validateCopy: (text: string) => boolean;
}

const sources = shallowReactive(new Map<string, KokoTerminalAlarmContextSource>());

export function registerKokoTerminalAlarmContext(paneId: string, source: KokoTerminalAlarmContextSource) {
  sources.set(paneId, source);
  return () => {
    if (sources.get(paneId) === source) sources.delete(paneId);
  };
}

/** Whether an alarm raised at `raisedAt` is from the pane's current connection, which has Terminal AI and allows copying. */
export function canExplainKokoTerminalAlarm(paneId: string, raisedAt: number) {
  const source = sources.get(paneId);
  return Boolean(source && raisedAt >= source.connectedAt && source.canCopy() && isKokoTerminalAiAvailable(paneId));
}

/** The alarm line with the lines before it, or null when the pane is gone or its clipboard policy refuses the text. */
export function readKokoTerminalAlarmContext(paneId: string, line: string) {
  const source = sources.get(paneId);
  if (!source) return null;
  const text = readTerminalAlarmContext(source.terminal, line);
  return source.validateCopy(text) ? text : null;
}
