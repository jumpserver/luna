import { afterEach, expect, it, vi } from "vitest";
import { useWorkspaceConnectors, workspaceKokoTicketProvider } from "./useWorkspaceConnectors";

const mocks = vi.hoisted(() => ({ desktop: false, invoke: vi.fn() }));
vi.mock("~/shared/desktop/bridge", () => ({ desktopInvoke: mocks.invoke }));
vi.mock("~/utils/runtime", () => ({ isDesktopRuntime: () => mocks.desktop, getWebApiMutationHeaders: () => ({}) }));

afterEach(() => {
  mocks.desktop = false;
  vi.clearAllMocks();
  useWorkspaceConnectors().registerKokoTicketProvider(null);
});

it.each([undefined, "asset-org"])(
  "creates a desktop ticket with organization %s without the workspace layout",
  async (orgId) => {
    mocks.desktop = true;
    mocks.invoke.mockResolvedValue({ ticket: "desktop-ticket" });
    const request = { baseUrl: "https://endpoint.example", tokenId: "token", ...(orgId ? { orgId } : {}) };
    await expect(useWorkspaceConnectors().createKokoTicket(request)).resolves.toEqual({ ticket: "desktop-ticket" });
    expect(mocks.invoke).toHaveBeenCalledWith("create_koko_connect_ticket", request);
  }
);

it("retains cookie authentication and explicit providers in the browser", async () => {
  const connectors = useWorkspaceConnectors();
  const request = { baseUrl: "https://endpoint.example", tokenId: "" };
  await expect(connectors.createKokoTicket(request)).resolves.toEqual({});
  connectors.registerKokoTicketProvider(async () => ({ ticket: "custom-ticket" }));
  await expect(connectors.createKokoTicket(request)).resolves.toEqual({ ticket: "custom-ticket" });
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it("mints web workspace tickets from the connector endpoint", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ticket: "web-ticket" })));
  vi.stubGlobal("fetch", fetchMock);
  await expect(workspaceKokoTicketProvider({ baseUrl: "https://endpoint.example", tokenId: "token" })).resolves.toEqual(
    { ticket: "web-ticket" }
  );
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://endpoint.example/koko/api/connect-ticket/");
  expect(init).toMatchObject({ method: "POST", credentials: "include", body: JSON.stringify({ token_id: "token" }) });
  vi.unstubAllGlobals();
});
