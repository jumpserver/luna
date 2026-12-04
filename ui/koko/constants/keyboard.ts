export enum KeyboardKey {
  A = "a",
  ArrowDown = "ArrowDown",
  ArrowLeft = "ArrowLeft",
  ArrowRight = "ArrowRight",
  ArrowUp = "ArrowUp",
  Backslash = "\\",
  Backspace = "Backspace",
  C = "c",
  Delete = "Delete",
  Digit1 = "1",
  Digit2 = "2",
  End = "End",
  Enter = "Enter",
  Escape = "Escape",
  F = "f",
  F2 = "F2",
  F5 = "F5",
  Home = "Home",
  L = "l",
  P = "p",
  R = "r",
  S = "s",
  T = "t",
  Tab = "Tab",
  V = "v",
  W = "w"
}

type TerminalChordEvent = Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

/** Copy chords that must not be sent to the remote terminal. */
export function isTerminalCopyChord(event: TerminalChordEvent) {
  if (event.altKey || event.key?.toLowerCase() !== KeyboardKey.C) return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && event.shiftKey);
}

/** Plain Ctrl+C. Callers handle copy or interrupt explicitly so xterm does not override selection rules. */
export function isTerminalInterruptChord(event: TerminalChordEvent) {
  return (
    event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key?.toLowerCase() === KeyboardKey.C
  );
}

export function isMacTerminalPlatform(
  platform = typeof navigator !== "undefined" ? navigator.platform || navigator.userAgent : ""
) {
  return /mac/i.test(platform);
}

export type TerminalCtrlCAction = "copy" | "interrupt";

/**
 * Resolve plain Ctrl+C behavior.
 * Matches Windows Terminal on non-macOS platforms: copy and clear selection when text is selected,
 * otherwise send interrupt. On macOS, Cmd+C handles copy so Ctrl+C always sends interrupt.
 */
export function resolveTerminalCtrlCAction(hasSelection: boolean, isMacOS: boolean): TerminalCtrlCAction {
  return !isMacOS && hasSelection ? "copy" : "interrupt";
}

export function createTerminalCopyInterruptHandler(options: {
  hasSelection: () => boolean;
  clearSelection: () => void;
  copySelection: () => void;
  sendInterrupt: () => void;
  isMacOS?: () => boolean;
}) {
  const isMacOS = options.isMacOS ?? (() => isMacTerminalPlatform());
  let suppressCtrlCRepeat = false;

  return (event: KeyboardEvent): boolean | undefined => {
    if (event.type === "keyup") {
      suppressCtrlCRepeat = false;
    }
    if (isTerminalCopyChord(event)) {
      if (event.type === "keydown" && options.hasSelection()) {
        event.preventDefault();
        options.copySelection();
      }
      return false;
    }
    if (isTerminalInterruptChord(event)) {
      if (event.type === "keydown") {
        event.preventDefault();
        if (event.repeat && suppressCtrlCRepeat) return false;
        if (!event.repeat && resolveTerminalCtrlCAction(options.hasSelection(), isMacOS()) === "copy") {
          suppressCtrlCRepeat = true;
          options.copySelection();
          options.clearSelection();
          return false;
        }
        suppressCtrlCRepeat = false;
        options.sendInterrupt();
      }
      return false;
    }
    return undefined;
  };
}
