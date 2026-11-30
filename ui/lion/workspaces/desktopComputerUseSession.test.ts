import Guacamole from "@jumpserver/guacamole";
import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick } from "vue";

afterEach(() => vi.unstubAllGlobals());

it.runIf(typeof window !== "undefined")(
  "binds computer use to the connected owner and revokes it on session events or manual input",
  async () => {
    const { useGuacamoleClient } = await import("../hooks/useGuacamoleClient");
    const translate = (key: string) => key;
    vi.stubGlobal("useToast", () => ({ add: vi.fn(), remove: vi.fn() }));
    vi.stubGlobal("useI18n", () => ({ t: translate }));
    vi.stubGlobal("useErrorToast", () => ({ addErrorToast: vi.fn() }));
    const scope = effectScope();
    const hook = scope.run(() => useGuacamoleClient(translate))!;
    const tunnel = new Guacamole.Tunnel();
    const client = new Guacamole.Client(tunnel);
    const controller = hook.computerUse;
    const signal = new AbortController().signal;
    const click = { kind: "click", x: 0, y: 0 } as const;
    try {
      client.connect();
      hook.guaClient.value = client;
      hook.guaDisplay.value = client.getDisplay();
      hook.onJmsEvent("session", { id: "session", action_permission: { enable_paste: false } });
      hook.connectStatus.value = 3;
      hook.onJmsEvent("current_user", { primary: false, writable: true });
      await expect(controller.capture(signal)).rejects.toThrow("unavailable");
      hook.onJmsEvent("current_user", { primary: true, writable: false });
      tunnel.oninstruction?.("size", ["0", "32", "32"]);
      const readonlyFrame = await controller.capture(signal);
      await expect(controller.act(readonlyFrame.frameId, click, signal)).rejects.toThrow("read-only");
      hook.onJmsEvent("current_user", { primary: true, writable: true });
      const frame = await controller.capture(signal);
      await expect(controller.act(frame.frameId, { kind: "type_text", text: "文" }, signal)).rejects.toThrow(
        "paste policy"
      );

      hook.registerMouseAndKeyboardHandler();
      await nextTick();
      const initial = await controller.capture(signal);
      const display = client.getDisplay().getElement();
      display.dispatchEvent(new PointerEvent("pointerdown", { buttons: 1 }));
      await expect(controller.act(initial.frameId, click, signal)).rejects.toThrow("read-only");
      display.dispatchEvent(new PointerEvent("pointerup", { buttons: 0 }));
      await expect(controller.act(initial.frameId, click, signal)).rejects.toThrow("Stale desktop frame");

      hook.onJmsEvent("session_pause", {});
      expect(controller.getSessionId()).toBeNull();
      hook.onJmsEvent("session_resume", {});
      expect(controller.getSessionId()).toBe("session");
      hook.onJmsEvent("perm_expired", {});
      await expect(controller.capture(signal)).rejects.toThrow("unavailable");
      hook.onJmsEvent("perm_valid", {});
      expect(controller.getConnectionIdentity()).not.toBeNull();
      hook.connectStatus.value = 5;
      expect(controller.getConnectionIdentity()).toBeNull();
    } finally {
      hook.disconnectGuaclient();
      scope.stop();
    }
  }
);
