import type { Terminal } from "@xterm/xterm";
import type { Ref } from "vue";
import type { ClipboardDirection } from "#koko/types/clipboard";
import type { ITerminalSettings } from "#koko/types/settings";

import { FORMATTER_MESSAGE_TYPE, HOST_MESSAGE_TYPE } from "@jumpserver/connectors-core";

import { readText, writeText } from "clipboard-polyfill";
import { createTerminalCopyInterruptHandler, KeyboardKey } from "#koko/constants/keyboard";
import {
  formatMessage,
  getXTerminalLineContent,
  preprocessInput,
  splitCompatibleInput
} from "#koko/utils/terminalUtils";
import { registerWorkspaceClipboardSurface } from "~/composables/useWorkspaceClipboardPaste";
import { TerminalMittEvent } from "./protocol";

export function useKokoTerminalInput(options: {
  container: Ref<HTMLElement | undefined>;
  terminal: Ref<Terminal | null>;
  socket: Ref<WebSocket | null>;
  terminalId: Ref<string>;
  sessionId: Ref<string>;
  selectionText: Ref<string>;
  lastSendTime: Ref<Date>;
  fit: () => void;
  isSocketOpen: (socket: WebSocket) => boolean;
  isZmodemActive: () => boolean;
  abortZmodem: () => void;
  onContextMenu: (event: MouseEvent) => void;
  getTerminalConfig: () => Partial<ITerminalSettings>;
  onResize: (size: { cols: number; rows: number }) => void;
  inputLocked: (data?: string) => boolean;
  sendHostEvent: (event: string, data: unknown) => void;
  sendToHost: (event: HOST_MESSAGE_TYPE, data: unknown) => void;
  sendMittEvent: (event: TerminalMittEvent) => void;
  validateClipboardText: (direction: ClipboardDirection, text: string) => boolean;
  matchesSearchShortcut?: (event: KeyboardEvent) => boolean;
  onData?: (data: string) => void;
  onExternalData?: () => void;
  onKeyEvent?: (event: KeyboardEvent) => boolean | undefined;
  routeUserInput?: (data: string, paste: boolean) => boolean;
  isMacOS?: () => boolean;
}) {
  const cleanup: Array<() => void> = [];

  const copySelection = async () => {
    const terminal = options.terminal.value;
    const text = terminal?.getSelection() || "";
    if (!text || !options.validateClipboardText("copy", text)) return false;
    try {
      await writeText(text);
      return true;
    } catch (error) {
      console.error("Failed to write terminal selection to clipboard:", error);
      return false;
    }
  };

  const pasteClipboard = async () => {
    const terminal = options.terminal.value;
    const socket = options.socket.value;
    if (!terminal || !socket || options.inputLocked() || !options.isSocketOpen(socket)) return false;
    if (!options.validateClipboardText("paste", "")) return false;

    let text = "";
    try {
      text = await readText();
    } catch {
      text = options.selectionText.value;
    }
    // Clipboard access is asynchronous; the original session must still accept input.
    if (
      !text ||
      options.terminal.value !== terminal ||
      options.socket.value !== socket ||
      options.inputLocked() ||
      !options.isSocketOpen(socket)
    ) {
      return false;
    }
    if (!options.validateClipboardText("paste", text)) return false;
    if (options.routeUserInput?.(text, true)) return true;
    options.onExternalData?.();
    terminal.paste(text);
    return true;
  };

  function start() {
    const terminal = options.terminal.value;
    const container = options.container.value;
    if (!terminal || !container) return;

    const onClick = () => options.sendHostEvent(HOST_MESSAGE_TYPE.CLICK, "");
    const onMouseEnter = () => {
      options.fit();
      terminal.focus();
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      if (options.getTerminalConfig().quickPaste === "1" && !event.ctrlKey) {
        void pasteClipboard();
        return;
      }
      options.onContextMenu(event);
    };
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (options.validateClipboardText("paste", text) && !options.routeUserInput?.(text, true)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onCopy = (event: ClipboardEvent) => {
      const text = terminal.getSelection();
      if (!text || options.validateClipboardText("copy", text)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onMouseLeave = () => {
      options.sendHostEvent(HOST_MESSAGE_TYPE.TERMINAL_CONTENT_RESPONSE, {
        content: getXTerminalLineContent(10, terminal),
        sessionId: options.sessionId.value,
        terminalId: options.terminalId.value
      });
    };
    container.addEventListener("click", onClick);
    container.addEventListener("mouseenter", onMouseEnter);
    container.addEventListener("contextmenu", onContextMenu);
    container.addEventListener("paste", onPaste, true);
    container.addEventListener("copy", onCopy, true);
    container.addEventListener("mouseleave", onMouseLeave);
    cleanup.push(
      () => container.removeEventListener("click", onClick),
      () => container.removeEventListener("mouseenter", onMouseEnter),
      () => container.removeEventListener("contextmenu", onContextMenu),
      () => container.removeEventListener("paste", onPaste, true),
      () => container.removeEventListener("copy", onCopy, true),
      () => container.removeEventListener("mouseleave", onMouseLeave)
    );

    let keyboardData: string | undefined;
    let textInputPending = false;
    // xterm emits an IME commit after compositionend, so the next data is the committed text.
    let compositionCommitted = false;
    const markComposition = () => (compositionCommitted = true);
    container.addEventListener("compositionend", markComposition, true);
    cleanup.push(() => container.removeEventListener("compositionend", markComposition, true));
    if (options.routeUserInput) {
      // onData also carries device replies and mouse/focus reports. Only keyboard
      // data and committed text may be broadcast; clipboard input is routed above.
      const keySubscription = terminal.onKey(({ key }) => {
        keyboardData = key;
      });
      const markTextInput = () => {
        textInputPending = true;
      };
      container.addEventListener("input", markTextInput, true);
      container.addEventListener("compositionend", markTextInput, true);
      cleanup.push(() => {
        keySubscription.dispose();
        container.removeEventListener("input", markTextInput, true);
        container.removeEventListener("compositionend", markTextInput, true);
      });
    }
    const sendInput = (data: string, explicitUserInput = false) => {
      const composed = compositionCommitted;
      // Terminal replies can arrive between compositionend and the commit.
      if (!data.includes("\x1B")) compositionCommitted = false;
      const userInput =
        explicitUserInput ||
        keyboardData === data ||
        (textInputPending &&
          data.length > 0 &&
          (data === "\x7F" ||
            data === "\x08" ||
            Array.from(data).every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)));
      keyboardData = undefined;
      if (userInput) {
        textInputPending = false;
        if (options.routeUserInput?.(data, false)) return;
      }
      const socket = options.socket.value;
      if (!socket || options.inputLocked(data) || !options.isSocketOpen(socket)) return;
      options.lastSendTime.value = new Date();
      options.onData?.(data);
      const isZmodemInterrupt = options.isZmodemActive() && data.length === 1 && data.charCodeAt(0) === 3;
      const config = options.getTerminalConfig();
      const payload = isZmodemInterrupt || options.inputLocked() ? data : preprocessInput(data, config);
      for (const part of config.inputCompatibility === "1" ? splitCompatibleInput(payload, composed) : [payload]) {
        socket.send(formatMessage(options.terminalId.value, FORMATTER_MESSAGE_TYPE.TERMINAL_DATA, part));
      }
      if (isZmodemInterrupt) options.abortZmodem();
      options.sendToHost(HOST_MESSAGE_TYPE.INPUT_ACTIVE, "");
    };
    terminal.onData((data) => sendInput(data));
    terminal.onResize(options.onResize);
    cleanup.push(
      registerWorkspaceClipboardSurface(container, () => {
        const socket = options.socket.value;
        const terminalId = options.terminalId.value;
        const available = () =>
          Boolean(socket) &&
          options.socket.value === socket &&
          options.terminal.value === terminal &&
          options.terminalId.value === terminalId &&
          options.isSocketOpen(socket!) &&
          !options.inputLocked() &&
          !options.isZmodemActive();
        return {
          terminal: true,
          mode: "paste",
          paste(text) {
            if (!available() || !text) return "unavailable";
            if (!options.validateClipboardText("paste", text)) return "denied";
            if (options.routeUserInput?.(text, true)) return "pasted";
            options.onExternalData?.();
            // xterm preserves bracketed-paste mode; onData sends only this pane's socket.
            terminal.paste(text);
            return "pasted";
          },
          focus: () => {
            if (available()) terminal.focus();
          }
        };
      })
    );
    let dragging = false;
    let lastCopied = "";
    const copySettledSelection = () => {
      const text = terminal.getSelection() || "";
      options.selectionText.value = text;
      if (!text) {
        lastCopied = "";
        return;
      }
      if (text === lastCopied) return;
      lastCopied = text;
      void copySelection();
    };
    function finishDrag() {
      if (!dragging) return;
      dragging = false;
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", finishDrag);
      copySettledSelection();
    }
    function onPointerUp(event: PointerEvent) {
      if (event.button !== 0) return;
      finishDrag();
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || dragging) return;
      dragging = true;
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", finishDrag);
    };
    container.addEventListener("pointerdown", onPointerDown, true);
    cleanup.push(() => {
      container.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", finishDrag);
    });
    terminal.onSelectionChange(() => {
      options.selectionText.value = terminal.getSelection() || "";
      if (!dragging) copySettledSelection();
    });
    const handleCopyInterrupt = createTerminalCopyInterruptHandler({
      hasSelection: () => terminal.hasSelection(),
      clearSelection: () => terminal.clearSelection(),
      copySelection: () => {
        void copySelection();
      },
      sendInterrupt: () => sendInput("\x03", true),
      isMacOS: options.isMacOS
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (options.matchesSearchShortcut?.(event)) {
        if (event.type === "keydown") {
          event.preventDefault();
          if (!event.repeat) options.sendMittEvent(TerminalMittEvent.OpenSearch);
        }
        return false;
      }
      const customResult = options.onKeyEvent?.(event);
      if (customResult !== undefined) return customResult;
      if (event.key === KeyboardKey.Enter && event.isComposing) return false;
      const handledCopyInterrupt = handleCopyInterrupt(event);
      if (handledCopyInterrupt !== undefined) return handledCopyInterrupt;
      return !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === KeyboardKey.V);
    });
  }

  function stop() {
    for (const dispose of cleanup.splice(0)) dispose();
  }

  return {
    copySelection,
    pasteClipboard,
    start,
    stop
  };
}
