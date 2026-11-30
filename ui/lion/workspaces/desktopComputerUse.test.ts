import Guacamole from "@jumpserver/guacamole";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDesktopComputerUse } from "./desktopComputerUse";

beforeEach(() => {
  // Node runs the same controller tests with just the canvas encoding boundary stubbed.
  if (typeof document === "undefined") {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }),
        toBlob: (done: (image: Blob) => void) => done(new Blob(["frame"], { type: "image/jpeg" }))
      })
    });
  }
});
afterEach(() => vi.unstubAllGlobals());

function desktop(textInput: "clipboard" | "keys" = "clipboard") {
  const size = { width: 3840, height: 2160 };
  const display = {
    flush: (ready: () => void) => ready(),
    getDefaultLayer: () => ({ children: {}, getCanvas: () => document.createElement("canvas") }),
    getWidth: () => size.width,
    getHeight: () => size.height,
    flatten: () => {
      const source = document.createElement("canvas");
      source.width = size.width;
      source.height = size.height;
      return source;
    }
  };
  const sendKeyEvent = vi.fn();
  const sendMouse = vi.fn<(state: Guacamole.Mouse.State) => void>();
  const stream = {
    onack: null as Guacamole.OutputStream["onack"],
    sendBlob: vi.fn<(blob: string) => void>(),
    sendEnd: vi.fn()
  };
  const createClipboardStream = vi.fn(() => stream);
  const client = {
    getDisplay: () => display,
    sendKeyEvent,
    sendMouseState: sendMouse,
    createClipboardStream
  } as unknown as Guacamole.Client;
  const session = { id: "owner-session", client, writable: true, textInput };
  const allowText = vi.fn(() => true);
  const allowKey = vi.fn(() => true);
  const controller = createDesktopComputerUse({ getSession: () => session, allowText, allowKey });
  return {
    controller,
    session,
    size,
    sendMouse,
    sendKeyEvent,
    stream,
    createClipboardStream,
    allowText,
    allowKey,
    signal: new AbortController().signal
  };
}

describe("connected desktop computer use", () => {
  it("captures a bounded full display and clicks in native coordinates even when the image is scaled", async () => {
    const d = desktop();
    const first = await d.controller.capture(d.signal);
    expect(first.width).toBe(1920);
    expect(first.height).toBe(1080);
    expect(first.image.size).toBeLessThanOrEqual(1024 * 1024);
    const next = await d.controller.act(first.frameId, { kind: "click", x: 500, y: 1000 }, d.signal);
    expect(next.frameId).not.toBe(first.frameId);
    expect(d.sendMouse.mock.calls.map(([state]) => [state.x, state.y, state.left])).toEqual([
      [1920, 2159, true],
      [1920, 2159, false]
    ]);
    await expect(d.controller.act(first.frameId, { kind: "click", x: 0, y: 0 }, d.signal)).rejects.toThrow(
      "Stale desktop frame"
    );
  });

  it("sends two clicks, one pulse per scroll step, and releases a drag at its destination", async () => {
    const d = desktop();
    d.size.width = 101;
    d.size.height = 81;
    const buttons = ["left", "middle", "right", "up", "down"] as const;
    const events = () =>
      d.sendMouse.mock.calls.map(([state]) => [state.x, state.y, ...buttons.filter((button) => state[button])]);
    let frame = await d.controller.capture(d.signal);
    frame = await d.controller.act(frame.frameId, { kind: "double_click", x: 250, y: 750, button: "right" }, d.signal);
    expect(events()).toEqual([
      [25, 60, "right"],
      [25, 60],
      [25, 60, "right"],
      [25, 60]
    ]);

    for (const direction of ["up", "down"] as const) {
      d.sendMouse.mockClear();
      frame = await d.controller.act(frame.frameId, { kind: "scroll", x: 600, y: 250, direction, steps: 3 }, d.signal);
      expect(events()).toEqual(
        Array.from({ length: 3 }, () => [
          [60, 20, direction],
          [60, 20]
        ]).flat()
      );
    }

    d.sendMouse.mockClear();
    await d.controller.act(frame.frameId, { kind: "drag", x: 100, y: 0, to_x: 900, to_y: 1000 }, d.signal);
    const path = events();
    expect(path[0]).toEqual([10, 0, "left"]);
    expect(path.length).toBeGreaterThan(3);
    expect(path.slice(0, -1).every((event) => event.length === 3 && event[2] === "left")).toBe(true);
    expect(path.slice(-2)).toEqual([
      [90, 80, "left"],
      [90, 80]
    ]);
  });

  it("rejects frames after reconnect or resize and respects paste, key and writable restrictions", async () => {
    const d = desktop();
    let frame = await d.controller.capture(d.signal);
    const identity = d.controller.getConnectionIdentity();
    expect(d.controller.getConnectionIdentity()).toBe(identity);
    d.session.client = Object.create(d.session.client);
    expect(d.controller.getConnectionIdentity()).not.toBe(identity);
    const click = { kind: "click", x: 500, y: 500 } as const;
    await expect(d.controller.act(frame.frameId, click, d.signal)).rejects.toThrow("Stale desktop frame");
    frame = await d.controller.capture(d.signal);
    d.size.width -= 1;
    await expect(d.controller.act(frame.frameId, click, d.signal)).rejects.toThrow("Stale desktop frame");
    frame = await d.controller.capture(d.signal);
    d.session.writable = false;
    await expect(d.controller.act(frame.frameId, click, d.signal)).rejects.toThrow("read-only");
    d.session.writable = true;
    d.allowText.mockReturnValue(false);
    await expect(d.controller.act(frame.frameId, { kind: "type_text", text: "测试" }, d.signal)).rejects.toThrow(
      "paste policy"
    );
    frame = await d.controller.capture(d.signal);
    d.allowKey.mockReturnValue(false);
    await expect(d.controller.act(frame.frameId, { kind: "key", keys: ["Ctrl", "w"] }, d.signal)).rejects.toThrow(
      "blocked"
    );
    expect(d.sendMouse).not.toHaveBeenCalled();
    expect(d.sendKeyEvent).not.toHaveBeenCalled();
  });

  it("checks the entire chord before sending keys and applies the Meta policy to Win", async () => {
    const d = desktop();
    d.size.width = d.size.height = 64;
    const press = async (keys: string[]) => {
      const frame = await d.controller.capture(d.signal);
      return d.controller.act(frame.frameId, { kind: "key", keys }, d.signal);
    };
    await expect(press(["a", "b"])).rejects.toThrow("Invalid desktop key chord");
    await expect(press(["a", "Ctrl"])).rejects.toThrow("Invalid desktop key chord");
    await expect(press(["Win", "Meta"])).rejects.toThrow("Duplicate desktop key");
    d.allowKey.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(press(["Win", "p"])).rejects.toThrow("blocked");
    expect(d.allowKey).toHaveBeenLastCalledWith(0x70, new Set([0xffe7, 0x70]));
    expect(d.sendKeyEvent).not.toHaveBeenCalled();

    await press(["Win", "Left"]);
    await press(["Return"]);
    expect(d.sendKeyEvent.mock.calls).toEqual([
      [1, 0xffe7],
      [1, 0xff51],
      [0, 0xff51],
      [0, 0xffe7],
      [1, 0xff0d],
      [0, 0xff0d]
    ]);
  });

  it("releases the mouse immediately on human takeover and invalidates the interrupted frame", async () => {
    const d = desktop();
    const frame = await d.controller.capture(d.signal);
    const action = d.controller.act(frame.frameId, { kind: "drag", x: 20, y: 20, to_x: 800, to_y: 800 }, d.signal);
    await Promise.resolve();
    expect(d.sendMouse).toHaveBeenCalledTimes(1);
    const revision = d.controller.getInputRevision();
    d.controller.interrupt();
    expect(d.controller.getInputRevision()).toBeGreaterThan(revision);
    expect(d.sendMouse).toHaveBeenCalledTimes(2);
    expect(d.sendMouse.mock.lastCall?.[0].left).toBe(false);
    await expect(action).rejects.toThrow("action_outcome_unknown");
    await expect(d.controller.act(frame.frameId, { kind: "click", x: 0, y: 0 }, d.signal)).rejects.toThrow(
      "Stale desktop frame"
    );
  });

  it("uses negotiated key input for Unicode and reports an unknown outcome if confirmation fails", async () => {
    const d = desktop("keys");
    const frame = await d.controller.capture(d.signal);
    const after = d.controller.act(frame.frameId, { kind: "type_text", text: "文" }, d.signal);
    await Promise.resolve();
    const key = 0x01000000 + "文".charCodeAt(0);
    expect(d.sendKeyEvent.mock.calls).toEqual([
      [1, key],
      [0, key]
    ]);
    d.size.width = 0;
    await expect(after).rejects.toThrow("action_outcome_unknown");
  });

  it("types ordinary single-line RDP text without touching the clipboard", async () => {
    const d = desktop("clipboard");
    const frame = await d.controller.capture(d.signal);
    await d.controller.act(frame.frameId, { kind: "type_text", text: "A文" }, d.signal);
    const unicode = 0x01000000 + "文".charCodeAt(0);
    expect(d.allowText).toHaveBeenCalledWith("A文");
    expect(d.createClipboardStream).not.toHaveBeenCalled();
    expect(d.sendKeyEvent.mock.calls).toEqual([
      [1, 65],
      [0, 65],
      [1, unicode],
      [0, unicode]
    ]);
  });

  it("publishes UTF-8 text and ends the clipboard stream before pressing the paste shortcut", async () => {
    const d = desktop("clipboard");
    const text = "中文\n🍎";
    const frame = await d.controller.capture(d.signal);
    const after = d.controller.act(frame.frameId, { kind: "type_text", text }, d.signal);
    await Promise.resolve();
    expect(d.createClipboardStream).toHaveBeenCalledWith("text/plain");
    expect(d.stream.sendBlob).toHaveBeenCalledWith(btoa(String.fromCharCode(...new TextEncoder().encode(text))));
    d.stream.onack?.(new Guacamole.Status(Guacamole.Status.Code.SUCCESS));
    expect(d.sendKeyEvent).not.toHaveBeenCalled();
    await after;
    expect(d.stream.sendEnd).toHaveBeenCalledTimes(1);
    expect(d.stream.sendEnd.mock.invocationCallOrder[0]).toBeLessThan(d.sendKeyEvent.mock.invocationCallOrder[0]!);
    expect(d.sendKeyEvent.mock.calls).toEqual([
      [1, 0xffe3],
      [1, 0x76],
      [0, 0x76],
      [0, 0xffe3]
    ]);
  });

  it("does not paste when the remote rejects the stream after 300 ms", async () => {
    const d = desktop();
    const frame = await d.controller.capture(d.signal);
    const after = d.controller.act(frame.frameId, { kind: "type_text", text: "new\ttext" }, d.signal);
    await new Promise((resolve) => setTimeout(resolve, 300));
    d.stream.onack?.(new Guacamole.Status(Guacamole.Status.Code.UNSUPPORTED));
    await expect(after).rejects.toThrow("clipboard_rejected");
    expect(d.sendKeyEvent).not.toHaveBeenCalled();
  });

  it.each([0, 1])("does not paste after only %i of two clipboard blobs are confirmed", async (acks) => {
    const d = desktop();
    const frame = await d.controller.capture(d.signal);
    vi.useFakeTimers();
    try {
      const after = d.controller.act(frame.frameId, { kind: "type_text", text: "文\t".repeat(900) }, d.signal);
      const outcome = after.catch((cause) => cause);
      await vi.advanceTimersByTimeAsync(0);
      expect(d.stream.sendBlob).toHaveBeenCalledTimes(2);
      for (let i = 0; i < acks; i++) d.stream.onack?.(new Guacamole.Status(Guacamole.Status.Code.SUCCESS));
      await vi.advanceTimersByTimeAsync(3000);
      expect(await outcome).toMatchObject({ message: expect.stringContaining("clipboard_unconfirmed") });
      expect(d.stream.sendEnd).toHaveBeenCalledOnce();
      expect(d.sendKeyEvent).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never pastes after a clipboard rejection or a cancellation during transfer", async () => {
    const d = desktop();
    let frame = await d.controller.capture(d.signal);
    const rejected = d.controller.act(frame.frameId, { kind: "type_text", text: "test\n" }, d.signal);
    await Promise.resolve();
    d.stream.onack?.(new Guacamole.Status(Guacamole.Status.Code.UNSUPPORTED));
    await expect(rejected).rejects.toThrow("clipboard_rejected");
    expect(d.stream.sendEnd).not.toHaveBeenCalled();
    frame = await d.controller.capture(d.signal);
    const cancel = new AbortController();
    const cancelled = d.controller.act(frame.frameId, { kind: "type_text", text: "test\n" }, cancel.signal);
    await Promise.resolve();
    cancel.abort();
    await expect(cancelled).rejects.toThrow("no paste shortcut was sent");
    expect(d.stream.sendEnd).toHaveBeenCalledTimes(1);
    expect(d.sendKeyEvent).not.toHaveBeenCalled();
  });

  it.runIf(typeof window !== "undefined")(
    "rejects an obscured target and captures a delayed desktop update",
    async () => {
      const tunnel = new Guacamole.Tunnel();
      const client = new Guacamole.Client(tunnel);
      const paint = (rgb: string[]) => {
        tunnel.oninstruction?.("rect", ["0", "0", "0", "64", "64"]);
        tunnel.oninstruction?.("cfill", ["12", "0", ...rgb, "255"]);
        tunnel.oninstruction?.("sync", [String(performance.now())]);
      };
      const messages = vi.spyOn(tunnel, "sendMessage").mockImplementation((op, _x, _y, buttons) => {
        if (op === "mouse" && buttons === 0) setTimeout(paint, 400, ["0", "255", "0"]);
      });
      async function color(image: Blob) {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d")!;
        const bitmap = await createImageBitmap(image);
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return ctx.getImageData(10, 10, 1, 1).data;
      }
      const controller = createDesktopComputerUse({
        getSession: () => ({ client, id: "existing", writable: true }),
        allowKey: () => true,
        allowText: () => true
      });
      const signal = new AbortController().signal;
      try {
        client.connect();
        tunnel.oninstruction?.("size", ["0", "64", "64"]);
        paint(["255", "0", "0"]);
        client.getDisplay().scale(0.5);
        const initial = await controller.capture(signal);
        expect((await color(initial.image))[0]).toBeGreaterThan(240);
        tunnel.oninstruction?.("rect", ["0", "27", "59", "10", "5"]);
        tunnel.oninstruction?.("cfill", ["12", "0", "0", "0", "255", "255"]);
        const click = { kind: "click", x: 500, y: 1000 } as const;
        await expect(controller.act(initial.frameId, click, signal)).rejects.toThrow("Stale desktop frame");
        expect(messages.mock.calls.some(([op]) => op === "mouse")).toBe(false);
        const fresh = await controller.capture(signal);
        const updated = await controller.act(fresh.frameId, click, signal);
        expect(messages).toHaveBeenCalledWith("mouse", 32, 63, 1);
        expect(messages).toHaveBeenCalledWith("mouse", 32, 63, 0);
        expect((await color(updated.image))[1]).toBeGreaterThan(240);
      } finally {
        client.disconnect();
      }
    }
  );
});
