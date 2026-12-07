import Guacamole from "@jumpserver/guacamole";
import { describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";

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

describe.skipIf(typeof document === "undefined")("Lion SFTP directory listing", () => {
  it("distinguishes empty files from missing or invalid sizes", async () => {
    vi.stubGlobal("useToast", () => ({}));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useErrorToast", () => ({}));
    const scope = effectScope();
    try {
      const { useGuacamoleClient } = await import("./useGuacamoleClient");
      const session = scope.run(() => useGuacamoleClient((key: string) => key))!;
      const client = new Guacamole.Client(new Guacamole.Tunnel());
      const fs = new Guacamole.Object(client, 0);
      const stream = new Guacamole.InputStream(client, 1);
      const indexType = Guacamole.Object.STREAM_INDEX_MIMETYPE;
      vi.spyOn(fs, "requestInputStream").mockImplementation((_path, ready) => {
        ready!(stream, indexType);
        stream.onblob!(
          btoa(
            JSON.stringify({
              "/empty": "application/octet-stream; size=0",
              "/data": "application/octet-stream; size=1048576",
              "/legacy": "application/octet-stream",
              "/folder": indexType,
              "/invalid": "application/octet-stream; size=-1"
            })
          )
        );
        stream.onend!();
      });
      const files = await session.RefreshFileSystem(fs, {
        name: "/",
        streamName: "/",
        mimetype: indexType,
        type: "DIRECTORY"
      });
      expect(files).toMatchObject({
        empty: { size: 0 },
        data: { size: 1048576 },
        legacy: { size: undefined },
        invalid: { size: undefined },
        folder: { type: "DIRECTORY" }
      });
    } finally {
      scope.stop();
      vi.unstubAllGlobals();
    }
  });
});
