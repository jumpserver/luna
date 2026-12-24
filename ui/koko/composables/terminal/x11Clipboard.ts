import type RFB from "@novnc/novnc";
import type { ClipboardDirection } from "#koko/types/clipboard";
import { isMacTerminalPlatform } from "#koko/constants/keyboard";
import { readClipboardText, writeClipboardText } from "~/utils/clipboard";

const MAX_CUT_TEXT = 256 * 1024;

export interface X11ClipboardAccess {
  canUseClipboard: (direction: ClipboardDirection) => boolean;
  validateClipboardText: (direction: ClipboardDirection, text: string) => boolean;
}

export function bindX11Clipboard(target: HTMLElement, viewer: RFB, access: X11ClipboardAccess) {
  const controller = new AbortController();
  const { signal } = controller;
  const focused = () => !signal.aborted && document.hasFocus() && target.contains(document.activeElement);
  let paused = false;
  let revision = 0;
  let modifiersHeld = false;
  let pendingText = "";
  let middle: { down: MouseEvent; text: Promise<string>; revision: number } | undefined;
  const invalidate = () => {
    revision++;
    pendingText = "";
    middle = undefined;
  };
  const reset = () => {
    modifiersHeld = false;
    invalidate();
  };
  target.addEventListener("focusout", reset, { signal });
  window.addEventListener("blur", reset, { signal });
  const copy = ({ detail }: CustomEvent<{ text: string }>) => {
    if (!focused() || !detail.text || !access.validateClipboardText("copy", detail.text)) return;
    invalidate();
    void writeClipboardText(detail.text).catch(() => console.debug("Unable to write the X11 clipboard"));
  };
  viewer.addEventListener("clipboard", copy);

  const paste = (text: string) => {
    if (paused || !focused() || !text || !access.validateClipboardText("paste", text)) return false;
    // Xvnc defaults to 256 KiB, including noVNC's CRLFs and trailing NUL.
    if (
      text.length >= MAX_CUT_TEXT ||
      new TextEncoder().encode(text.replace(/\r\n|\r|\n/g, "\r\n")).length >= MAX_CUT_TEXT
    )
      return false;
    viewer.clipboardPasteFrom(text);
    return true;
  };

  // Let the browser deliver plain text in a paste event before noVNC
  // consumes the shortcut. Never read the local clipboard on focus.
  const capture = { capture: true, signal };
  const isMac = isMacTerminalPlatform();
  const hasModifier = (event: KeyboardEvent) => event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
  const flushPaste = () => {
    if (modifiersHeld || !pendingText) return;
    const text = pendingText;
    pendingText = "";
    if (!paste(text)) return;
    // Shift+Insert pastes the X selection even in xterm, where Ctrl+V quotes the next character.
    viewer.sendKey(0xffe1, "ShiftLeft", true);
    viewer.sendKey(0xff63, "Insert");
    viewer.sendKey(0xffe1, "ShiftLeft", false);
  };
  target.addEventListener(
    "keydown",
    (event) => {
      modifiersHeld = hasModifier(event);
      if (event.altKey) return;
      // On macOS Ctrl+V and Ctrl+Shift+V belong to the remote application.
      const pasteModifier = isMac
        ? event.metaKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && !event.metaKey;
      if (
        (pasteModifier && event.key.toLowerCase() === "v") ||
        (event.shiftKey && !event.ctrlKey && !event.metaKey && event.key === "Insert")
      ) {
        event.stopPropagation();
      }
    },
    capture
  );
  target.addEventListener(
    "keyup",
    (event) => {
      modifiersHeld = hasModifier(event);
      // noVNC still needs to send the modifier release on the canvas.
      if (!modifiersHeld && pendingText) setTimeout(flushPaste, 0);
    },
    capture
  );
  target.addEventListener(
    "paste",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      invalidate();
      if (paused || !focused()) return;
      pendingText = event.clipboardData?.getData("text/plain") ?? "";
      flushPaste();
    },
    capture
  );

  // Wait for both the clipboard and a complete click before noVNC grabs
  // the pointer. A drag ending outside the canvas cancels the paste.
  const onMiddleDown = (event: MouseEvent) => {
    if (event.button !== 1 || !event.isTrusted || !access.canUseClipboard("paste")) return;
    event.preventDefault();
    event.stopPropagation();
    if (paused || !(event.target instanceof HTMLCanvasElement)) return;
    viewer.focus();
    invalidate();
    middle = { down: event, text: readClipboardText().catch(() => ""), revision };
  };
  const onMiddleUp = async (event: MouseEvent) => {
    if (!middle || event.button !== 1 || !event.isTrusted) return;
    const click = middle;
    middle = undefined;
    const canvas = click.down.target;
    if (!(canvas instanceof HTMLCanvasElement) || event.target !== canvas) return;
    event.preventDefault();
    event.stopPropagation();
    const text = await click.text;
    if (revision !== click.revision || !paste(text)) return;
    canvas.dispatchEvent(new MouseEvent("mousedown", click.down));
    // noVNC's capture proxy releases its overlay on window mouseup.
    const release = "setCapture" in canvas ? canvas : window;
    release.dispatchEvent(new MouseEvent("mouseup", event));
  };
  target.addEventListener("mousedown", onMiddleDown, capture);
  window.addEventListener("mouseup", onMiddleUp, capture);
  return {
    setPaused(value: boolean) {
      if (value === paused) return;
      paused = value;
      invalidate();
    },
    close() {
      reset();
      controller.abort();
      viewer.removeEventListener("clipboard", copy);
    }
  };
}
