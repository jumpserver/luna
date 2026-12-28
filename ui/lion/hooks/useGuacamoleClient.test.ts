import Guacamole from "@jumpserver/guacamole";
import { describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { readClipboardText, writeClipboardText } from "@/lion/utils/clipboard";

vi.mock("@/lion/utils/clipboard", () => ({
  readClipboardText: vi.fn(),
  writeClipboardText: vi.fn(),
  writeClipboardBlob: vi.fn()
}));

describe.skipIf(typeof document === "undefined")("lion desktop scaling", () => {
  it("keeps the selected zoom across viewport and remote resizes until auto-fit is restored", async () => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    try {
      session.connectToGuacamole("ws://localhost/", {}, 1200, 800);
      session.guaTunnel.value!.connect = vi.fn();
      const display = session.guaDisplay.value!;
      const resizeRemote = (width: number, height: number) => {
        display.resize(display.getDefaultLayer(), width, height);
        display.flush(() => {});
      };
      resizeRemote(1600, 900);
      const revision = session.computerUse.getInputRevision();
      resizeRemote(1600, 900);
      expect(session.computerUse.getInputRevision()).toBe(revision);
      expect(display.getScale()).toBe(0.75);
      session.autoFit.value = false;
      session.fitToViewport(800, 800);
      expect(display.getScale()).toBe(0.75);

      session.autoFit.value = true;
      session.fitToViewport(800, 800);
      expect(display.getScale()).toBe(0.5);
      session.setScalePercentage(85);
      expect(session.autoFit.value).toBe(false);
      resizeRemote(1920, 1080);
      session.fitToViewport(960, 270);
      expect(display.getScale()).toBe(0.85);

      session.autoFit.value = true;
      session.fitToViewport(960, 270);
      expect(display.getScale()).toBe(0.25);
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      vi.unstubAllGlobals();
    }
  });
});

describe.skipIf(typeof document === "undefined")("lion file transfers", () => {
  it.each([true, false])("reserves completion for HTTP success (guacd progress: %s)", async (supported) => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
    try {
      session.connectToGuacamole("ws://localhost/", {}, 640, 480, true);
      const tunnel = session.guaTunnel.value!;
      tunnel.connect = vi.fn();
      tunnel.uuid = "test";
      const event = (name: string, data: object) => tunnel.oninstruction!("jms_event", [name, JSON.stringify(data)]);
      event("session", supported ? { upload_progress: true } : {});
      session.onFileSystem(new Guacamole.Object(session.guaClient.value!, 0), "drive");
      const file = { id: "1", name: "test.txt", file: new File(["test"], "test.txt"), percentage: 0 };
      const pending = session.uploadFile({ file }, session.currentFolder.value!);
      tunnel.oninstruction!("ack", ["0", "File opened", "0"]);
      const xhr = send.mock.contexts[0] as XMLHttpRequest;
      const sent = () =>
        xhr.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 8, total: 8 }));
      sent();
      expect(file.percentage).toBe(supported ? 50 : 99);
      if (supported) {
        const progress = (index: string, bytes: number) =>
          event("upload_progress", { stream_index: index, confirmed_bytes: bytes, total_bytes: 4 });
        progress("1", 4);
        expect(file.percentage).toBe(50);
        progress("0", 2);
        sent();
        progress("0", 1);
        expect(file.percentage).toBe(75);
        progress("0", 4);
        expect(file.percentage).toBe(99);
      }
      Object.defineProperties(xhr, { readyState: { value: 4 }, status: { value: 200 } });
      xhr.dispatchEvent(new Event("readystatechange"));
      await pending;
      expect(file.percentage).toBe(100);
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it.each([false, true])("cancels uploads on session loss (open acknowledged: %s)", async (opened) => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
    const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
    try {
      const tunnel = new Guacamole.WebSocketTunnel("ws://localhost/");
      tunnel.uuid = "test";
      session.guaTunnel.value = tunnel;
      session.guaClient.value = new Guacamole.Client(tunnel);
      session.connectStatus.value = 3;
      const fs = new Guacamole.Object(session.guaClient.value!, 0);
      session.onFileSystem(fs, "drive");
      const pending = session.uploadGuacamoleFile(new File(["test"], "test.txt"), fs, "/test.txt", vi.fn());
      const ack = () => tunnel.oninstruction!("ack", ["0", "File opened", "0"]);
      if (opened) ack();
      session.connectStatus.value = opened ? 4 : 5;
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(abort).toHaveBeenCalledOnce();
      if (!opened) ack();
      expect(send).toHaveBeenCalledTimes(opened ? 1 : 0);
      session.onFileSystem(fs, "stale");
      expect(session.driverName.value).toBe("drive");
      expect(session.currentGuacFsObject.value).toBeNull();
      expect(session.currentFolder.value).toBeNull();
      expect(session.currentFolderFiles.value).toEqual([]);
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("ends a silent directory request, accepts a retry and keeps file downloads working", async () => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    const client = new Guacamole.Client(new Guacamole.Tunnel());
    const fs = new Guacamole.Object(client, 0);
    const list = (path: string, files: Record<string, string>) => {
      const stream = new Guacamole.InputStream(client, 1);
      fs.onbody!(stream, Guacamole.Object.STREAM_INDEX_MIMETYPE, path);
      stream.onblob?.(btoa(JSON.stringify(files)));
      stream.onend?.();
    };
    vi.useFakeTimers();
    try {
      session.onFileSystem(fs, "/");
      await vi.advanceTimersByTimeAsync(5000);
      expect(session.directoryState.value).toBe("unavailable");
      expect(session.currentFolder.value?.streamName).toBe("/");
      expect(session.currentGuacFsObject.value).toBe(fs);

      session.handleFolderOpen(session.currentFolder.value);
      list("/", { "/docs": Guacamole.Object.STREAM_INDEX_MIMETYPE, "/readme": "text/plain" });
      expect(session.directoryState.value).toBe("ready");
      expect(session.currentFolderFiles.value.map((file) => file.name)).toEqual(["docs", "readme"]);
      const download = vi.fn();
      fs.requestInputStream("/readme", download);
      fs.onbody!(new Guacamole.InputStream(client, 2), "text/plain", "/readme");
      expect(download).toHaveBeenCalledOnce();

      session.handleFolderOpen(session.currentFolderFiles.value[0]!);
      list("/", { "/stale": "text/plain" });
      expect(session.currentFolderFiles.value).toEqual([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(session.directoryState.value).toBe("unavailable");
      list("/docs", {});
      expect(session.directoryState.value).toBe("ready");
      expect(session.currentFolderFiles.value).toEqual([]);
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("uses the new file's open ACK when guacd closes a previously rejected stream on reuse", async () => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    try {
      session.connectToGuacamole("ws://localhost/", {}, 640, 480, true);
      const tunnel = session.guaTunnel.value!;
      tunnel.connect = vi.fn();
      tunnel.uuid = "test";
      const fs = new Guacamole.Object(session.guaClient.value!, 0);
      const upload = (name: string) => session.uploadGuacamoleFile(new File(["test"], name), fs, name, vi.fn());
      const ack = (reason: string, code: number) => tunnel.oninstruction!("ack", ["0", reason, String(code)]);

      const first = upload("first.txt");
      ack("SFTP: Open failed", 771);
      await expect(first).rejects.toMatchObject({ status: { code: 771 } });

      const second = upload("second.txt");
      ack("SFTP: Close failed", 512);
      ack("SFTP: Open failed", 516);
      await expect(second).rejects.toMatchObject({ status: { code: 516 } });

      const third = upload("third.txt");
      ack("SFTP: Open failed", 512);
      await expect(third).rejects.toMatchObject({ status: { code: 512 } });
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      vi.unstubAllGlobals();
    }
  });
});

describe.skipIf(typeof document === "undefined")("lion desktop input", () => {
  async function desktop() {
    const add = vi.fn();
    vi.stubGlobal("useToast", () => ({ add, remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    const client = new Guacamole.Client(new Guacamole.Tunnel());
    const display = client.getDisplay().getElement();
    const active = ref(true);
    document.body.append(display);
    session.guaClient.value = client;
    session.connectStatus.value = 3;
    scope.run(() => session.registerMouseAndKeyboardHandler(() => active.value));
    await nextTick();
    const sink = display.querySelector("textarea")!;
    sink.focus();
    return {
      client,
      sink,
      active,
      session,
      add,
      close() {
        session.disconnectGuaclient();
        scope.stop();
        display.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    };
  }

  it("uses the remote cursor and unscaled hotspot locally without a second pointer", async () => {
    const { client, close } = await desktop();
    const display = client.getDisplay();
    const element = display.getElement();
    try {
      display.scale(0.5);
      display.resize(display.getDefaultLayer(), 32, 32);
      display.setCursor(3, 5, display.getDefaultLayer(), 0, 0, 16, 16);
      display.flush(() => {});
      expect(element.style.cursor).toMatch(/^url\(.*data:image\/png.*\) 3 5, auto$/);

      display.showCursor(true);
      element.dispatchEvent(new MouseEvent("mousemove", { clientX: 10, clientY: 10 }));
      expect(display.getCursorLayer().getElement().isConnected).toBe(false);
    } finally {
      close();
    }
    expect(display.oncursor).toBeNull();
  });

  it("keeps SVNC input blocked while waiting and after a view-only owner refresh", async () => {
    const { client, session, sink, close } = await desktop();
    const key = vi.spyOn(client, "sendKeyEvent");
    const owner = { primary: true, user_id: "owner", writable: true };
    try {
      session.onJmsEvent("session", { id: "desktop", protocol: "svnc" });
      session.onJmsEvent("current_user", { ...owner });
      session.computerUse.lockInput(vi.fn());
      session.onJmsEvent("svnc_confirmation", { Seconds: 30 });
      expect(session.computerUse.isLocked()).toBe(false);
      expect(sink.disabled).toBe(true);
      expect(session.computerUse.getSessionId()).toBeNull();
      session.sendKeyEvent(1, 97);

      session.onJmsEvent("svnc_confirmation", { Seconds: 0, ViewOnly: true });
      session.onJmsEvent("current_user", { ...owner });
      expect(session.currentUser.value.writable).toBe(false);
      expect(sink.disabled).toBe(true);
      session.sendKeyEvent(1, 98);
      expect(key).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it("keeps accidental input local while the assistant owns the desktop", async () => {
    const { client, session, sink, close } = await desktop();
    const control = session.computerUse;
    const display = client.getDisplay().getElement();
    const mouse = vi.spyOn(client, "sendMouseState");
    const key = vi.spyOn(client, "sendKeyEvent");
    const stream = vi.spyOn(client, "createClipboardStream");
    try {
      session.action_permission.value = { enable_paste: true };
      session.sendKeyEvent(1, 0xffe1);
      const revision = control.getInputRevision();
      const unlock = control.lockInput(vi.fn())!;
      expect(sink.disabled).toBe(true);
      display.dispatchEvent(new PointerEvent("pointerdown", { buttons: 1 }));
      display.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
      display.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
      display.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      sink.dispatchEvent(new CompositionEvent("compositionend", { data: "中", bubbles: true }));
      session.sendKeyEvent(1, 97);
      session.sendKeyEvent(0, 97);
      session.sendTextToRemote("blocked");
      expect(mouse).not.toHaveBeenCalled();
      expect(key.mock.calls).toEqual([
        [1, 0xffe1],
        [0, 0xffe1]
      ]);
      expect(stream).not.toHaveBeenCalled();
      expect(control.getInputRevision()).toBe(revision);
      unlock();
      expect(sink.disabled).toBe(false);
      session.sendKeyEvent(1, 97);
      expect(key).toHaveBeenLastCalledWith(1, 97);
    } finally {
      close();
    }
  });

  it("releases physical and virtual modifiers and the mouse once the paused desktop resumes", async () => {
    const { client, session, sink, active, close } = await desktop();
    const display = client.getDisplay().getElement();
    const mouse = vi.spyOn(client, "sendMouseState");
    const key = vi.spyOn(client, "sendKeyEvent");
    try {
      display.dispatchEvent(new MouseEvent("mousemove", { clientX: 24, clientY: 32 }));
      display.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
      const position = mouse.mock.lastCall![0];
      expect(position.left).toBe(true);
      sink.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", keyCode: 17, ctrlKey: true, bubbles: true }));
      session.sendKeyEvent(1, 0xffe1);
      expect(key.mock.calls).toEqual([
        [1, 0xffe3],
        [1, 0xffe1]
      ]);

      key.mockClear();
      mouse.mockClear();
      session.onJmsEvent("session_pause", {});
      expect(session.sessionPaused.value).toBe(true);
      session.onJmsEvent("session_pause", {});
      session.sendKeyEvent(1, 97);
      session.sendKeyEvent(0, 97);
      expect(key).not.toHaveBeenCalled();
      expect(mouse).not.toHaveBeenCalled();
      active.value = false;
      session.onJmsEvent("session_resume", {});
      session.onJmsEvent("session_resume", {});
      expect(session.sessionPaused.value).toBe(false);
      expect(key.mock.calls).toEqual([
        [0, 0xffe3],
        [0, 0xffe1]
      ]);
      expect(mouse).toHaveBeenCalledOnce();
      expect(mouse.mock.lastCall![0]).toMatchObject({ x: position.x, y: position.y, left: false });
    } finally {
      close();
    }
  });

  it("releases an interrupted assistant drag at its last native position after resume", async () => {
    const { client, session, close } = await desktop();
    const control = session.computerUse;
    const mouse = vi.spyOn(client, "sendMouseState");
    try {
      session.onJmsEvent("session", { id: "desktop" });
      session.onJmsEvent("current_user", { primary: true, user_id: "owner", writable: true });
      const display = client.getDisplay();
      display.resize(display.getDefaultLayer(), 101, 81);
      control.lockInput(vi.fn());
      const signal = new AbortController().signal;
      const frame = await control.capture(signal);
      const drag = control.act(frame.frameId, { kind: "drag", x: 500, y: 250, to_x: 900, to_y: 750 }, signal);
      await Promise.resolve();
      expect(mouse.mock.lastCall![0]).toMatchObject({ x: 50, y: 20, left: true });
      session.onJmsEvent("session_pause", {});
      await expect(drag).rejects.toThrow("action_outcome_unknown");
      mouse.mockClear();
      session.onJmsEvent("session_resume", {});
      expect(mouse).toHaveBeenCalledOnce();
      expect(mouse.mock.lastCall![0]).toMatchObject({ x: 50, y: 20, left: false });
    } finally {
      close();
    }
  });

  it.each(["owner", "session", "connection"])("discards paused releases after a change of %s", async (change) => {
    const { client, session, close } = await desktop();
    try {
      session.onJmsEvent("session", { id: "desktop" });
      session.onJmsEvent("current_user", { primary: true, user_id: "owner", writable: true });
      const key = vi.spyOn(client, "sendKeyEvent");
      session.sendKeyEvent(1, 0xffe1);
      session.onJmsEvent("session_pause", {});
      key.mockClear();
      if (change === "owner") session.onJmsEvent("current_user", { primary: true, user_id: "other", writable: true });
      else if (change === "session") session.onJmsEvent("session", { id: "other" });
      else session.guaClient.value = new Guacamole.Client(new Guacamole.Tunnel());
      const current = vi.spyOn(session.guaClient.value!, "sendKeyEvent");
      session.onJmsEvent("session_resume", {});
      expect(key).not.toHaveBeenCalled();
      expect(current).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it("allows another desktop to receive the first key while the original pane is locked", async () => {
    const first = await desktop();
    const second = await desktop();
    try {
      const firstKey = vi.spyOn(first.client, "sendKeyEvent");
      const secondKey = vi.spyOn(second.client, "sendKeyEvent");
      first.session.computerUse.lockInput(vi.fn());
      first.active.value = false;
      const display = second.client.getDisplay().getElement();
      display.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      display.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
      expect(document.activeElement).toBe(second.sink);
      second.sink.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true }));
      expect(secondKey).toHaveBeenCalledWith(1, 0xff0d);
      expect(firstKey).not.toHaveBeenCalled();
      expect(first.session.computerUse.isLocked()).toBe(true);
    } finally {
      second.close();
      first.close();
    }
  });

  it("checks native paste before Guacamole can type it as keystrokes without blocking IME input", async () => {
    const { client, session, sink, add, close } = await desktop();
    const key = vi.spyOn(client, "sendKeyEvent");
    const paste = (text: string) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      return sink.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }));
    };
    const input = (data: string, inputType = "insertFromPaste") =>
      sink.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true }));
    try {
      session.action_permission.value = {
        enable_copy: true,
        enable_paste: false,
        clipboard_policy: { paste: { enabled: false, perm_allowed: false } }
      };
      expect(paste("blocked")).toBe(false);
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: "koko.terminal.clipboardPasteDenied" }));
      input("blocked");
      session.action_permission.value = { enable_paste: true, clipboard_policy: { paste: { enabled: false } } };
      expect(paste("blocked")).toBe(false);
      expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ title: "ClipboardPasteDeniedByPolicy" }));
      input("blocked");
      input("blocked", "insertFromDrop");
      expect(key).not.toHaveBeenCalled();
      const revision = session.computerUse.getInputRevision();
      sink.dispatchEvent(new CompositionEvent("compositionend", { data: "中", bubbles: true }));
      expect(key).toHaveBeenCalled();
      expect(session.computerUse.getInputRevision()).toBeGreaterThan(revision);
    } finally {
      close();
    }
  });

  it("applies the paste length limit to native input before typing it", async () => {
    const { client, session, sink, close } = await desktop();
    const key = vi.spyOn(client, "sendKeyEvent");
    const input = (data: string) =>
      sink.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", data, bubbles: true }));
    try {
      session.action_permission.value = { enable_paste: true, clipboard_policy: { paste: { text_limit: 2 } } };
      input("超出限制");
      expect(key).not.toHaveBeenCalled();
      input("中文");
      expect(key).toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it("keeps background or copy-restricted sessions from replacing the local clipboard", async () => {
    const { client, session, active, close } = await desktop();
    const copy = () => {
      const stream = new Guacamole.InputStream(client, 0);
      session.onclipboard(stream, "text/plain");
      stream.onblob?.(btoa("remote"));
      stream.onend?.();
    };
    try {
      session.action_permission.value = { enable_copy: false, enable_paste: true };
      copy();
      active.value = false;
      session.action_permission.value = { enable_copy: true, enable_paste: false };
      copy();
      expect(writeClipboardText).not.toHaveBeenCalled();
      active.value = true;
      copy();
      expect(writeClipboardText).toHaveBeenCalledWith("remote");
    } finally {
      close();
    }
  });

  it("only syncs the focused writable desktop and discards late clipboard reads after a pane switch", async () => {
    const { client, session, active, close } = await desktop();
    const stream = vi.spyOn(client, "createClipboardStream");
    const read = vi.mocked(readClipboardText).mockResolvedValue("allowed");
    vi.useFakeTimers();
    const focus = async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(350);
    };
    try {
      session.action_permission.value = { enable_paste: false };
      await focus();
      session.action_permission.value = { enable_paste: true };
      session.currentUser.value.writable = false;
      await focus();
      session.currentUser.value.writable = true;
      active.value = false;
      await focus();
      expect(read).not.toHaveBeenCalled();
      active.value = true;
      const pending = Promise.withResolvers<string>();
      read.mockReturnValueOnce(pending.promise);
      await focus();
      expect(read).toHaveBeenCalledOnce();
      active.value = false;
      active.value = true;
      pending.resolve("stale");
      await nextTick();
      expect(stream).not.toHaveBeenCalled();
      const revision = session.computerUse.getInputRevision();
      await focus();
      expect(stream).toHaveBeenCalledOnce();
      expect(session.computerUse.getInputRevision()).toBe(revision);
      session.sendTextToRemote("manual");
      expect(session.computerUse.getInputRevision()).toBeGreaterThan(revision);
    } finally {
      vi.useRealTimers();
      read.mockReset();
      close();
    }
  });
});

describe.skipIf(typeof document === "undefined")("lion desktop keyboard focus", () => {
  it("delivers the first key after a click only to the active, writable desktop", async () => {
    vi.stubGlobal("useToast", () => ({ remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const { useGuacamoleClient } = await import("./useGuacamoleClient");
    const scope = effectScope();
    const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
    const client = new Guacamole.Client(new Guacamole.Tunnel());
    const sendKey = vi.spyOn(client, "sendKeyEvent");
    const display = client.getDisplay().getElement();
    const outside = document.createElement("input");
    document.body.append(outside, display);
    const active = ref(false);

    try {
      session.guaClient.value = client;
      session.connectStatus.value = 3;
      scope.run(() => session.registerMouseAndKeyboardHandler(() => active.value));
      await nextTick();
      outside.focus();
      const click = () => {
        display.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
        display.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
      };

      click();
      expect(document.activeElement).toBe(outside);
      session.currentUser.value.writable = false;
      active.value = true;
      click();
      expect(document.activeElement).toBe(outside);

      session.currentUser.value.writable = true;
      click();
      expect(document.activeElement).toBe(display.querySelector("textarea"));
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
      expect(sendKey).toHaveBeenCalledWith(1, 0xff0d);
    } finally {
      session.disconnectGuaclient();
      scope.stop();
      outside.remove();
      display.remove();
      vi.unstubAllGlobals();
    }
  });
});
