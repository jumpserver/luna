import type RFB from "@novnc/novnc";
import type { X11ClipboardAccess } from "./x11Clipboard";

import { buildTerminalInput, ENVELOPE_TERMINAL_X11 } from "./envelope";
import { bindX11Clipboard } from "./x11Clipboard";

// noVNC accepts a raw binary channel. Closing a display must never close
// the authenticated terminal socket that also carries the shell.
export function createX11Channel(socket: WebSocket, terminalId: number, onFailure?: () => void) {
  const pending: Uint8Array[] = [];
  let viewer: RFB | undefined;
  let clipboardBinding: ReturnType<typeof bindX11Clipboard> | undefined;
  let paused = false;
  const channel = {
    protocol: "",
    binaryType: "arraybuffer",
    readyState: WebSocket.OPEN as number,
    onopen: null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null,
    onclose: null as ((event: CloseEvent) => void) | null,
    send(data: Uint8Array) {
      if (socket.readyState === WebSocket.OPEN && channel.readyState === WebSocket.OPEN) {
        socket.send(buildTerminalInput(terminalId, data, ENVELOPE_TERMINAL_X11));
      }
    },
    close() {
      if (channel.readyState === WebSocket.CLOSED) return;
      // Only local failures need a close frame. Never echo a server close.
      if (onFailure) channel.send(new Uint8Array());
      channel.readyState = WebSocket.CLOSED;
      clipboardBinding?.close();
      pending.length = 0;
      onFailure?.();
      queueMicrotask(() => channel.onclose?.(new CloseEvent("close", { wasClean: true })));
    }
  };

  function receive(data: Uint8Array) {
    if (channel.readyState !== WebSocket.OPEN) return;
    // Xvnc sends its 12-byte greeting before the lazy viewer has mounted.
    if (channel.onmessage) channel.onmessage(new MessageEvent("message", { data }));
    else if (pending.length < 12) pending.push(data);
  }

  return {
    receive,
    setPaused(value: boolean) {
      paused = value;
      clipboardBinding?.setPaused(value);
    },
    async attach(target: HTMLElement, terminal?: HTMLElement, clipboard?: X11ClipboardAccess) {
      try {
        const { default: RFB } = await import("@novnc/novnc");
        if (channel.readyState !== WebSocket.OPEN) return;
        viewer = new RFB(target, channel as WebSocket);
        viewer.scaleViewport = true;
        viewer.background = "var(--terminal-background)";
        if (clipboard) {
          clipboardBinding = bindX11Clipboard(target, viewer, clipboard);
          clipboardBinding.setPaused(paused);
        }
        for (const part of pending.splice(0)) receive(part);
        if (terminal?.contains(document.activeElement)) viewer.focus();
      } catch (error) {
        console.warn("[koko] X11 display failed", error);
        channel.close();
      }
    },
    focus: () => viewer?.focus(),
    close() {
      if (channel.readyState === WebSocket.CLOSED) return;
      onFailure = undefined;
      viewer?.disconnect();
      channel.close();
    }
  };
}
