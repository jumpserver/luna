import { afterEach, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { getAuthorizationExpiry } from "~/composables/useApiRequest";
import { useAuthorizationExpiry } from "./useAuthorizationExpiry";

vi.mock("~/composables/useApiRequest", () => ({ getAuthorizationExpiry: vi.fn() }));
vi.mock("~/store/modules/userInfo", () => ({
  useUserInfoStore: () => ({ currentSite: "site-1", currentAccountId: "account-1" })
}));

const mockedGetAuthorizationExpiry = vi.mocked(getAuthorizationExpiry);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function setupComposable() {
  vi.stubGlobal("storeToRefs", () => ({ loggedIn: ref(true) }));
  vi.stubGlobal("useAuthSession", () => ({ authReady: ref(true) }));
  const scope = effectScope();
  return { scope, state: scope.run(useAuthorizationExpiry)! };
}

it("shows the remaining seconds only inside the configured warning window", async () => {
  const now = Date.now();
  mockedGetAuthorizationExpiry.mockResolvedValue({
    expires_at: new Date(now + 10 * 60_000).toISOString(),
    warning_minutes: 30,
    server_time: new Date(now).toISOString()
  });
  const { scope, state } = setupComposable();
  try {
    await vi.waitFor(() => expect(state.remainingSeconds.value).toBeGreaterThan(590));
    expect(state.remainingSeconds.value).toBeLessThanOrEqual(600);
  } finally {
    scope.stop();
  }

  mockedGetAuthorizationExpiry.mockResolvedValue({
    expires_at: new Date(now + 31 * 60_000).toISOString(),
    warning_minutes: 30,
    server_time: new Date(now).toISOString()
  });
  const second = setupComposable();
  try {
    await vi.waitFor(() => expect(mockedGetAuthorizationExpiry).toHaveBeenCalledTimes(2));
    expect(second.state.remainingSeconds.value).toBeNull();
  } finally {
    second.scope.stop();
  }
});

it("calibrates the countdown with the server clock", async () => {
  const now = Date.now();
  mockedGetAuthorizationExpiry.mockResolvedValue({
    expires_at: new Date(now + 35 * 60_000).toISOString(),
    warning_minutes: 30,
    server_time: new Date(now + 5 * 60_000).toISOString()
  });
  const { scope, state } = setupComposable();
  try {
    await vi.waitFor(() => expect(state.remainingSeconds.value).not.toBeNull());
    expect(state.remainingSeconds.value).toBeGreaterThan(1790);
  } finally {
    scope.stop();
  }
});

it("shows zero once the authorization has expired", async () => {
  const now = Date.now();
  mockedGetAuthorizationExpiry.mockResolvedValue({
    expires_at: new Date(now - 1_000).toISOString(),
    warning_minutes: 30,
    server_time: new Date(now).toISOString()
  });
  const { scope, state } = setupComposable();
  try {
    await vi.waitFor(() => expect(state.remainingSeconds.value).toBe(0));
  } finally {
    scope.stop();
  }
});
