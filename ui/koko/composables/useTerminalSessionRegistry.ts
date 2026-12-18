import type { Terminal } from "@xterm/xterm";
import { FORMATTER_MESSAGE_TYPE } from "@jumpserver/connectors-core";
import { isKokoTerminalAiInputLocked } from "#koko/composables/terminal/useTerminalAiSessions";
import { dispatchKokoBroadcastInput } from "#koko/composables/terminal/useTerminalBroadcast";
import { formatMessage } from "#koko/utils/terminalUtils";

interface TerminalSession {
  socket: WebSocket;
  terminalId: string;
  pasteCommand?: (text: string) => boolean;
  terminal?: Terminal;
}

export interface TerminalCursorAnchor {
  left: number;
  top: number;
  width: number;
  height: number;
  bufferType?: "normal" | "alternate";
}

interface LocalShellSession {
  send: (data: string) => void;
  terminal?: Terminal;
}

export interface LocalShellTerminalSnapshot {
  text: string;
  lines: number;
  truncated: boolean;
  bufferType: string;
  cursor: { column: number; row: number };
}

type TerminalCursorAnchorListener = (anchor: TerminalCursorAnchor | null) => void;

const sessions = new Map<string, TerminalSession>();
const localShellSessions = new Map<string, LocalShellSession>();
const cursorAnchorListeners = new Map<string, Set<TerminalCursorAnchorListener>>();
const stopCursorAnchorBindings = new Map<string, () => void>();
const pendingCursorAnchorFrames = new Map<string, number>();
const lastCursorAnchors = new Map<string, TerminalCursorAnchor | null>();
const userInputListeners = new Map<string, Set<() => void>>();
const stopUserInputBindings = new Map<string, () => void>();

function getRegisteredTerminal(tabId: string) {
  return sessions.get(tabId)?.terminal || localShellSessions.get(tabId)?.terminal;
}

function sameCursorAnchor(left: TerminalCursorAnchor | null | undefined, right: TerminalCursorAnchor | null) {
  if (!left || !right) return left === right;
  return (
    left.left === right.left &&
    left.top === right.top &&
    left.width === right.width &&
    left.height === right.height &&
    left.bufferType === right.bufferType
  );
}

function emitTerminalCursorAnchor(tabId: string) {
  const anchor = getKokoTerminalCursorAnchor(tabId);
  if (sameCursorAnchor(lastCursorAnchors.get(tabId), anchor)) return;
  lastCursorAnchors.set(tabId, anchor);
  cursorAnchorListeners.get(tabId)?.forEach((listener) => listener(anchor));
}

function cancelScheduledTerminalCursorAnchor(tabId: string) {
  const frame = pendingCursorAnchorFrames.get(tabId);
  if (frame != null) cancelAnimationFrame(frame);
  pendingCursorAnchorFrames.delete(tabId);
}

function scheduleTerminalCursorAnchor(tabId: string) {
  if (pendingCursorAnchorFrames.has(tabId)) return;
  pendingCursorAnchorFrames.set(
    tabId,
    requestAnimationFrame(() => {
      pendingCursorAnchorFrames.delete(tabId);
      emitTerminalCursorAnchor(tabId);
    })
  );
}

function rebindTerminalCursorAnchor(tabId: string) {
  stopCursorAnchorBindings.get(tabId)?.();
  stopCursorAnchorBindings.delete(tabId);
  cancelScheduledTerminalCursorAnchor(tabId);
  lastCursorAnchors.delete(tabId);

  const terminal = getRegisteredTerminal(tabId);
  if (!terminal || !cursorAnchorListeners.get(tabId)?.size) return;

  const schedule = () => scheduleTerminalCursorAnchor(tabId);
  const cursorDisposable = terminal.onCursorMove(schedule);
  const resizeDisposable = terminal.onResize(schedule);
  const scrollDisposable = terminal.onScroll(schedule);
  const bufferDisposable = terminal.buffer.onBufferChange(schedule);
  const writeDisposable = terminal.onWriteParsed(schedule);
  stopCursorAnchorBindings.set(tabId, () => {
    cursorDisposable.dispose();
    resizeDisposable.dispose();
    scrollDisposable.dispose();
    bufferDisposable.dispose();
    writeDisposable.dispose();
  });
  emitTerminalCursorAnchor(tabId);
}

function rebindTerminalUserInput(tabId: string) {
  stopUserInputBindings.get(tabId)?.();
  stopUserInputBindings.delete(tabId);
  const terminal = getRegisteredTerminal(tabId);
  if (!terminal || !userInputListeners.get(tabId)?.size) return;
  const disposable = terminal.onData(() => {
    userInputListeners.get(tabId)?.forEach((listener) => listener());
  });
  stopUserInputBindings.set(tabId, () => disposable.dispose());
}

function rebindTerminalListeners(tabId: string) {
  rebindTerminalCursorAnchor(tabId);
  rebindTerminalUserInput(tabId);
}

interface TerminalDataSender {
  send: (data: string) => boolean;
}

const terminalDataSenders = new Map<string, TerminalDataSender>();

export function registerKokoTerminalSession(tabId: string, session: TerminalSession) {
  if (!tabId) return;
  sessions.set(tabId, session);
  rebindTerminalListeners(tabId);
}

export function unregisterKokoTerminalSession(tabId: string) {
  if (!tabId) return;
  sessions.delete(tabId);
  rebindTerminalListeners(tabId);
}

export function registerLocalShellTerminalSession(tabId: string, send: (data: string) => void, terminal?: Terminal) {
  if (!tabId) return;
  localShellSessions.set(tabId, { send, terminal });
  rebindTerminalListeners(tabId);
}

export function unregisterLocalShellTerminalSession(tabId: string) {
  if (!tabId) return;
  localShellSessions.delete(tabId);
  rebindTerminalListeners(tabId);
}

export function getLocalShellTerminalSnapshot(tabId: string, requestedLines = 80): LocalShellTerminalSnapshot | null {
  const terminal = localShellSessions.get(tabId)?.terminal;
  if (!terminal) return null;

  const buffer = terminal.buffer.active;
  const lineLimit = Math.max(1, Math.min(200, Math.floor(requestedLines) || 80));
  const start = Math.max(0, buffer.length - lineLimit);
  const lines: string[] = [];
  for (let index = start; index < buffer.length; index += 1) {
    lines.push(buffer.getLine(index)?.translateToString(true) || "");
  }
  const fullText = lines.join("\n");
  const text = fullText.slice(-65536);

  return {
    text,
    lines: lines.length,
    truncated: start > 0 || text.length < fullText.length,
    bufferType: buffer.type,
    cursor: { column: buffer.cursorX, row: buffer.baseY + buffer.cursorY }
  };
}

export function sendLocalShellTerminalData(tabId: string, data: string) {
  const session = localShellSessions.get(tabId);
  if (!session) return false;
  session.send(data);
  return true;
}

export function registerKokoTerminalDataSender(tabId: string, send: (data: string) => boolean) {
  if (!tabId) return;
  terminalDataSenders.set(tabId, { send });
}

export function unregisterKokoTerminalDataSender(tabId: string) {
  if (!tabId) return;
  terminalDataSenders.delete(tabId);
}

export function hasKokoTerminalDataSender(tabId: string) {
  return terminalDataSenders.has(tabId);
}

export function sendKokoTerminalData(tabId: string, data: string) {
  if (isKokoTerminalAiInputLocked(tabId)) return false;

  const customSender = terminalDataSenders.get(tabId);
  if (customSender) return customSender.send(data);

  const session = sessions.get(tabId);
  if (session?.socket.readyState === WebSocket.OPEN) {
    session.socket.send(formatMessage(session.terminalId, FORMATTER_MESSAGE_TYPE.TERMINAL_DATA, data));
    return true;
  }

  const localShellSession = localShellSessions.get(tabId);
  if (!localShellSession) return false;

  localShellSession.send(data);
  return true;
}

/**
 * Writes a command to a terminal pane as a paste, then presses Enter when `run` is set. Input broadcast from the
 * pane reaches every pane of the group.
 */
export function writeKokoTerminalCommand(tabId: string, text: string, run = false) {
  const command = text.replace(/\r?\n$/, "");
  if (!command.trim() || isKokoTerminalAiInputLocked(tabId)) return false;
  const pasted = dispatchKokoBroadcastInput(tabId, command, true);
  if (pasted === "blocked" || (pasted === "inactive" && !sessions.get(tabId)?.pasteCommand?.(command))) return false;
  if (run) {
    const entered = dispatchKokoBroadcastInput(tabId, "\r");
    if (entered === "blocked" || (entered === "inactive" && !sendKokoTerminalData(tabId, "\r"))) return false;
  }
  focusKokoTerminal(tabId);
  return true;
}

export function getKokoTerminalElement(tabId: string) {
  return getRegisteredTerminal(tabId)?.element ?? null;
}

export function focusKokoTerminal(tabId: string) {
  getRegisteredTerminal(tabId)?.focus();
}

export function getKokoTerminalCursorAnchor(tabId: string): TerminalCursorAnchor | null {
  const terminal = getRegisteredTerminal(tabId);
  const screen = terminal?.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!terminal || !screen || terminal.cols <= 0 || terminal.rows <= 0) return null;

  // ponytail: xterm 6 has no public cursor-visibility getter; replace this with it when one is available.
  const cursorState = (terminal as Terminal & { _core?: { coreService?: { isCursorHidden?: boolean } } })._core
    ?.coreService;
  if (cursorState?.isCursorHidden) return null;

  const bounds = screen.getBoundingClientRect();
  const cellWidth = bounds.width / terminal.cols;
  const cellHeight = bounds.height / terminal.rows;
  const buffer = terminal.buffer.active;
  const cursorRow = buffer.baseY + buffer.cursorY - buffer.viewportY;
  if (cursorRow < 0 || cursorRow >= terminal.rows) return null;

  return {
    left: bounds.left + buffer.cursorX * cellWidth,
    top: bounds.top + cursorRow * cellHeight,
    width: cellWidth,
    height: cellHeight,
    bufferType: buffer.type
  };
}

export function subscribeKokoTerminalUserInput(tabId: string, listener: () => void) {
  if (!tabId) return () => {};
  const listeners = userInputListeners.get(tabId) || new Set<() => void>();
  listeners.add(listener);
  userInputListeners.set(tabId, listeners);
  rebindTerminalUserInput(tabId);

  return () => {
    const activeListeners = userInputListeners.get(tabId);
    activeListeners?.delete(listener);
    if (!activeListeners?.size) {
      userInputListeners.delete(tabId);
      rebindTerminalUserInput(tabId);
    }
  };
}

export function subscribeKokoTerminalCursorAnchor(tabId: string, listener: TerminalCursorAnchorListener) {
  if (!tabId) return () => {};
  const listeners = cursorAnchorListeners.get(tabId) || new Set<TerminalCursorAnchorListener>();
  listeners.add(listener);
  cursorAnchorListeners.set(tabId, listeners);
  rebindTerminalCursorAnchor(tabId);

  return () => {
    const activeListeners = cursorAnchorListeners.get(tabId);
    activeListeners?.delete(listener);
    if (!activeListeners?.size) {
      cursorAnchorListeners.delete(tabId);
      rebindTerminalCursorAnchor(tabId);
    }
  };
}

export function sendKokoTerminalDataToMany(tabIds: string[], data: string) {
  let sent = 0;
  for (const tabId of tabIds) {
    if (sendKokoTerminalData(tabId, data)) sent += 1;
  }
  return sent;
}
