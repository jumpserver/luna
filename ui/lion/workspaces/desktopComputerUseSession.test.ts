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
      const beforeDrag = await controller.capture(signal);
      const display = client.getDisplay().getElement();
      const revision = controller.getInputRevision();
      const sessionRevision = controller.getSessionRevision();
      const mouse = vi.spyOn(client, "sendMouseState");
      const drag = controller.act(beforeDrag.frameId, { kind: "drag", x: 0, y: 0, to_x: 500, to_y: 500 }, signal);
      await Promise.resolve();
      expect(mouse).toHaveBeenCalledOnce();
      display.dispatchEvent(new PointerEvent("pointermove", { buttons: 0 }));
      display.dispatchEvent(new MouseEvent("mousemove", { clientX: 10, clientY: 10 }));
      display.dispatchEvent(new PointerEvent("pointerup", { buttons: 0 }));
      expect(mouse).toHaveBeenCalledOnce();
      const initial = await drag;
      expect(controller.getInputRevision()).toBe(revision);
      display.dispatchEvent(new PointerEvent("pointerdown", { buttons: 1 }));
      expect(controller.getInputRevision()).toBeGreaterThan(revision);
      expect(controller.getSessionRevision()).toBe(sessionRevision);
      expect(controller.getLastInterruption()).toBe("pointer");
      await expect(controller.act(initial.frameId, click, signal)).rejects.toThrow("read-only");
      display.dispatchEvent(new PointerEvent("pointerup", { buttons: 0 }));
      await expect(controller.act(initial.frameId, click, signal)).rejects.toThrow("Stale desktop frame");

      const cancel = vi.fn();
      const unlock = controller.lockInput(cancel)!;
      expect(controller.lockInput(vi.fn())).toBeNull();
      const lockedFrame = await controller.capture(signal);
      const pending = controller.act(lockedFrame.frameId, { kind: "drag", x: 0, y: 0, to_x: 200, to_y: 200 }, signal);
      await Promise.resolve();
      expect(mouse.mock.lastCall?.[0].left).toBe(true);
      controller.takeOver();
      expect(mouse.mock.lastCall?.[0].left).toBe(false);
      await expect(pending).rejects.toThrow("action_outcome_unknown");
      expect(controller.isLocked()).toBe(false);
      expect(cancel).toHaveBeenCalledOnce();
      expect(controller.getLastInterruption()).toBe("manual");
      expect(controller.getSessionRevision()).toBeGreaterThan(sessionRevision);
      controller.lockInput(vi.fn());
      unlock();
      expect(controller.isLocked()).toBe(true);
      const identity = controller.getConnectionIdentity();
      for (const [pause, resume] of [
        ["session_pause", "session_resume"],
        ["perm_expired", "perm_valid"]
      ] as const) {
        const old = await controller.capture(signal);
        const revision = controller.getInputRevision();
        const beforePause = controller.getSessionRevision();
        hook.onJmsEvent(pause, {});
        expect(controller.isLocked()).toBe(false);
        expect(controller.getInputRevision()).toBeGreaterThan(revision);
        expect(controller.getConnectionIdentity()).toBe(identity);
        expect(controller.getSessionId()).toBeNull();
        await expect(controller.capture(signal)).rejects.toThrow("unavailable");
        await expect(controller.act(old.frameId, click, signal)).rejects.toThrow("unavailable");
        hook.onJmsEvent(resume, {});
        expect(controller.getSessionRevision()).toBeGreaterThan(beforePause);
        expect(controller.getSessionId()).toBe("session");
        expect(controller.getConnectionIdentity()).toBe(identity);
        await expect(controller.act(old.frameId, click, signal)).rejects.toThrow("Stale desktop frame");
      }
      const owned = await controller.capture(signal);
      hook.onJmsEvent("current_user", { primary: true, writable: true, user_id: "another" });
      expect(controller.getConnectionIdentity()).not.toBe(identity);
      await expect(controller.act(owned.frameId, click, signal)).rejects.toThrow("Stale desktop frame");
      hook.connectStatus.value = 5;
      expect(controller.getConnectionIdentity()).toBeNull();
    } finally {
      hook.disconnectGuaclient();
      scope.stop();
    }
  }
);
