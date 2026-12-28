import { resolveWsUrl } from "@jumpserver/connectors-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { monitorEndpointUrl, useSessionMonitor } from "./useSessionMonitor";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  endpoint: vi.fn(),
  permissions: vi.fn(),
  fetch: vi.fn(),
  ticket: vi.fn(),
  toast: vi.fn(),
  mounted: vi.fn(),
  invoke: vi.fn(async (_command, args) => args.endpointUrl),
  desktop: false
}));
vi.mock("~/composables/useApiRequest", () => ({
  apiRequest: mocks.request,
  getSmartEndpoint: mocks.endpoint,
  getUserPermissions: mocks.permissions
}));
vi.mock("~/shared/desktop/bridge", () => ({ desktopInvoke: mocks.invoke }));
vi.mock("~/lion/hooks/useLionConnectTicket", () => ({ createLionConnectTicket: mocks.ticket }));
vi.mock("~/store/modules/userInfo", () => ({
  useUserInfoStore: () => ({ currentSite: "https://desktop.example:8443" })
}));
vi.mock("~/utils/runtime", () => ({
  isDesktopRuntime: () => mocks.desktop,
  pageLocation: () => ({ origin: "https://web.example" })
}));
vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: mocks.mounted,
  onBeforeUnmount: vi.fn()
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.desktop = false;
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
  vi.stubGlobal("useToast", () => ({ add: mocks.toast }));
  vi.stubGlobal("useColorMode", () => ({ value: "dark" }));
  vi.stubGlobal("useWorkspaceTabs", () => ({ activePaneId: ref("") }));
  vi.stubGlobal("useAuthSession", () => ({ bootstrapPersistedSession: async () => {} }));
  mocks.request.mockResolvedValue({
    id: "session",
    user: "user",
    asset: "asset",
    account: "account",
    protocol: "http",
    terminal: { type: "koko" },
    type: { value: "normal" },
    can_join: true,
    is_locked: false,
    org_id: "org"
  });
  mocks.endpoint.mockResolvedValue({ host: "endpoint.example", https_port: 9443 });
  mocks.permissions.mockResolvedValue({ perms: ["terminal.terminate_session"] });
  mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ component: "lion" }) });
  mocks.ticket.mockResolvedValue("ticket");
});
afterEach(() => vi.unstubAllGlobals());

it.each(["koko", "lion"])("enters the %s monitor selected by the running session", async (component) => {
  mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ component }) });
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(mocks.endpoint).toHaveBeenCalledWith({ protocol: "https", sessionId: "session" }, "org");
  expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
    "https://endpoint.example:9443/koko/api/monitor/session/?ticket=ticket"
  );
  expect(state.component.value).toBe(component);
  expect(resolveWsUrl(component as "koko" | "lion", "terminal", state.sessionContext.value!)).toBe(
    "wss://endpoint.example:9443/koko/ws/monitor/?ticket=ticket&type=monitor&target_id=session"
  );
});

it.each(["nec", "razor"])("opens the %s monitor on the selected endpoint without a Koko ticket", async (type) => {
  mocks.desktop = true;
  mocks.request.mockResolvedValue({ can_join: true, terminal: { type }, type: { value: "normal" } });
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.frameUrl.value).toBe(`https://endpoint.example:9443/${type}/monitor/session/`);
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(mocks.ticket).not.toHaveBeenCalled();
});

it("keeps the web deployment prefix for a same-site NEC monitor", async () => {
  vi.stubGlobal("window", { location: { origin: "https://web.example", pathname: "/tenant/luna/monitor/session" } });
  mocks.request.mockResolvedValue({ can_join: true, terminal: { type: "nec" }, type: { value: "normal" } });
  mocks.endpoint.mockResolvedValue({ https_port: 0 });
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.frameUrl.value).toBe("https://web.example/tenant/nec/monitor/session/");
});

it("uses the desktop site protocol and preserves its port for a default endpoint", async () => {
  mocks.desktop = true;
  mocks.endpoint.mockResolvedValue({ https_port: 0 });
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.endpointUrl.value).toBe("https://desktop.example:8443");
  expect(mocks.invoke).toHaveBeenCalledWith("resolve_koko_endpoint", { endpointUrl: "https://desktop.example:8443" });
});

it("does not connect finished sessions", async () => {
  mocks.request.mockResolvedValue({ is_finished: true, can_join: true, terminal: { type: "koko" } });
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.error.value).toBe("Monitor.Unavailable");
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it.each([
  ["vnc", "razor", false],
  ["svnc", "nec", true]
] as const)("keeps %s watch-only without session control permission", async (protocol, type, locked) => {
  mocks.permissions.mockResolvedValue({ perms: ["terminal.monitor_session"] });
  mocks.request.mockResolvedValue({
    protocol,
    terminal: { type },
    type: { value: "normal" },
    org_id: "session-org",
    can_join: true,
    is_locked: locked
  });
  const state = useSessionMonitor("session", "", "route-org");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.component.value).toBe(type);
  expect(state.supportedLock.value).toBe(true);
  await state.togglePause();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.permissions).toHaveBeenCalledWith("session-org");
  expect(state.canToggleLock.value).toBe(false);
  expect(state.session.value?.is_locked).toBe(locked);
});

it("keeps monitoring while permission lookup is pending or fails", async () => {
  const permissions = Promise.withResolvers<never>();
  mocks.permissions.mockReturnValue(permissions.promise);
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  expect(state.component.value).toBe("lion");
  expect(state.canToggleLock.value).toBe(false);
  permissions.reject(new Error("Forbidden"));
  await permissions.promise.catch(() => {});
  await state.togglePause();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(state.error.value).toBe("");
});

it.each([
  ["koko", ""],
  ["koko", "ticket-id"],
  ["nec", ""],
  ["nec", "ticket-id"],
  ["razor", ""],
  ["razor", "ticket-id"]
])("uses the matching lock API for %s and ticket %s and only updates accepted tasks", async (component, ticketId) => {
  const state = useSessionMonitor("session", ticketId);
  await mocks.mounted.mock.calls[0]![0]();
  state.session.value = { ...state.session.value!, terminal: { type: component } };
  expect(state.supportedLock.value).toBe(true);
  expect(state.canToggleLock.value).toBe(true);
  if (ticketId) expect(mocks.permissions).not.toHaveBeenCalled();
  mocks.request.mockResolvedValue({ ok: ["session"] });
  await state.togglePause();
  expect(mocks.request).toHaveBeenLastCalledWith({
    method: "POST",
    path: `/api/v1/terminal/tasks/toggle-lock-session${ticketId ? "-for-ticket" : ""}/`,
    orgId: "org",
    body: { session_id: "session", task_name: "lock_session" }
  });
  mocks.request.mockResolvedValue({ ok: ["session"] });
  await state.togglePause();
  expect(mocks.request).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: { session_id: "session", task_name: "unlock_session" } })
  );
  expect(state.session.value?.is_locked).toBe(false);
  await state.togglePause();
  if (!ticketId) {
    mocks.request.mockResolvedValue({ ok: [] });
    await state.togglePause();
    expect(mocks.toast).toHaveBeenLastCalledWith({ title: "Monitor.Unavailable", color: "error" });
  }
  expect(state.session.value?.is_locked).toBe(true);
});

it("ignores pending and subsequent lock actions after the monitor disconnects", async () => {
  const state = useSessionMonitor("session");
  await mocks.mounted.mock.calls[0]![0]();
  const task = Promise.withResolvers<{ ok: string[] }>();
  mocks.request.mockReturnValueOnce(task.promise);
  const pending = state.togglePause();
  state.error.value = "Monitor.Unavailable";
  task.resolve({ ok: ["session"] });
  await pending;
  expect(state.session.value?.is_locked).toBe(false);
  expect(mocks.toast).not.toHaveBeenCalled();

  mocks.request.mockClear();
  await state.togglePause();
  expect(mocks.request).not.toHaveBeenCalled();
});

it("resolves HTTP ports and unbracketed IPv6 hosts", () => {
  expect(monitorEndpointUrl({ host: "remote.example", http_port: 8080 }, "http://web.example:3000")).toBe(
    "http://remote.example:8080"
  );
  expect(monitorEndpointUrl({ host: "::1", https_port: 9443 }, "https://web.example")).toBe("https://[::1]:9443");
});
