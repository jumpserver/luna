import Guacamole from "@jumpserver/guacamole";
import { describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";

describe.skipIf(typeof document === "undefined")("Lion file transfers", () => {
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

describe.skipIf(typeof document === "undefined")("Lion desktop keyboard focus", () => {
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
