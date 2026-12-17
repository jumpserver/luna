import { afterEach, expect, it, vi } from "vitest";
import { createWebSessionLock } from "~/utils/webSessionLock";
import { isWebSessionTokenEntry } from "./useWebSessionLock";

afterEach(() => vi.unstubAllGlobals());

it("allows only face and connector entry routes with their own tokens", () => {
  const token = "example-face-token";
  for (const path of ["/facelive/capture", "/facelive/monitor/", "/koko/connect", "/lion/connect/"]) {
    expect(isWebSessionTokenEntry(path, token)).toBe(true);
    expect(isWebSessionTokenEntry(path, undefined)).toBe(false);
    expect(isWebSessionTokenEntry(path, [token])).toBe(false);
  }
  expect(isWebSessionTokenEntry("/facelive/capture", "short")).toBe(false);
  expect(isWebSessionTokenEntry("/koko/connect", "  ")).toBe(false);
  for (const path of ["/", "/setting/user", "/koko/connect/extra", "/session/asset"]) {
    expect(isWebSessionTokenEntry(path, token)).toBe(false);
  }
});

it.each([
  { status: 401, data: { code: "authentication_required", login_url: "/core/auth/login/" } },
  { status: 401, data: { code: "not_authenticated" } },
  { status: 403, data: { code: "not_authenticated" } }
])("distinguishes an absent session from an expired one for $status/$data.code", async (failure) => {
  const request = vi.fn().mockRejectedValue(failure);
  const onUnauthenticated = vi.fn();
  vi.stubGlobal("window", { crypto: globalThis.crypto, clearTimeout });
  const controller = createWebSessionLock({
    request,
    onUnauthenticated,
    onChange: vi.fn(),
    onSessionChanged: vi.fn(),
    notifyClose: vi.fn()
  });

  await controller.sync();
  expect(onUnauthenticated).toHaveBeenLastCalledWith(failure.data.login_url, true);
  expect(controller.state).toMatchObject({ locked: true, ready: false, session: null });

  const lockedSession = {
    scope: "a".repeat(40),
    state_version: 1,
    locked: true,
    has_password: true,
    idle_lock_time: 0,
    user: { id: "user" }
  };
  request.mockResolvedValueOnce(lockedSession);
  await controller.sync();
  expect(controller.state).toMatchObject({ locked: true, ready: true, session: lockedSession });
  await controller.sync();
  expect(onUnauthenticated).toHaveBeenLastCalledWith(failure.data.login_url, false);
  expect(controller.state.locked).toBe(true);
});
