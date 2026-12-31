import type RFB from "@novnc/novnc";
import type { X11ClipboardAccess } from "./x11Clipboard";

import { buildTerminalInput, ENVELOPE_TERMINAL_X11 } from "./envelope";
import { bindX11Clipboard } from "./x11Clipboard";

export interface X11Display {
  readonly viewOnly?: boolean;
  receive: (data: Uint8Array<ArrayBuffer>) => void;
  attach: (target: HTMLElement, terminal?: HTMLElement, clipboard?: X11ClipboardAccess) => void | Promise<void>;
  close: () => void;
  focus?: () => void;
  setPaused?: (value: boolean) => void;
}

// Observers receive independent JPEG frames and have no input channel.
export function createX11Watch(): X11Display {
  const canvas = document.createElement("canvas");
  canvas.className = "h-full w-full object-contain";
  const context = canvas.getContext("2d", { alpha: false });
  let pending: Uint8Array<ArrayBuffer> | undefined;
  let decoding = false;
  let closed = false;

  async function draw() {
    if (decoding || !context) return;
    decoding = true;
    // Keep only the newest frame while the previous one decodes.
    while (pending) {
      const frame = pending;
      pending = undefined;
      let bitmap: ImageBitmap | undefined;
      try {
        bitmap = await createImageBitmap(new Blob([frame], { type: "image/jpeg" }));
        if (closed) return;
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
      } catch {
        // A damaged frame can be skipped without interrupting SSH.
      } finally {
        bitmap?.close();
      }
    }
    decoding = false;
  }

  return {
    viewOnly: true,
    receive(data) {
      if (closed) return;
      pending = data;
      void draw();
    },
    attach(target) {
      if (!closed) target.append(canvas);
    },
    close() {
      closed = true;
      pending = undefined;
      canvas.remove();
      canvas.width = 0;
    }
  };
}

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
