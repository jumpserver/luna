import { resolveWsUrl } from "@jumpserver/connectors-core";
import type { KokoWorkspaceTab } from "#koko/host";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";

const host = {
  createTicket: vi.fn(),
  getSmartEndpoint: vi.fn(),
  getWindowOrigin: vi.fn(() => "http://127.0.0.1:3300"),
  isDesktopRuntime: vi.fn(() => false),
  markSessionConnected: vi.fn(),
  markSessionDisconnected: vi.fn(),
  markSessionFailed: vi.fn()
};

vi.mock("#koko/host", () => ({
  useKokoHostAdapter: () => host
}));

vi.mock("vue", async () => {
  const actual = await vi.importActual<typeof import("vue")>("vue");
  return {
    ...actual,
    provide: vi.fn()
  };
});

vi.stubGlobal("useColorMode", () => ({ value: "light" }));
vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));

const { useBaseWorkspaceSession } = await import("#koko/workspaces/useBaseWorkspaceSession");

function createTab() {
  return ref<KokoWorkspaceTab>({
    id: "tab-1",
    assetId: "asset-1",
    protocol: "ssh",
    account: "root",
    payload: { id: "token-1", actions: ["copy"] }
  });
}

describe("useBaseWorkspaceSession", () => {
  beforeEach(() => {
    host.createTicket.mockReset();
    host.getSmartEndpoint.mockReset();
    host.getWindowOrigin.mockReset();
    host.getWindowOrigin.mockReturnValue("http://127.0.0.1:3300");
    host.isDesktopRuntime.mockReset();
    host.isDesktopRuntime.mockReturnValue(false);
    host.markSessionConnected.mockReset();
    host.markSessionDisconnected.mockReset();
    host.markSessionFailed.mockReset();
    host.createTicket.mockResolvedValue({ ticket: "ticket-1" });
    host.getSmartEndpoint.mockResolvedValue({
      host: "koko.example.test",
      http_port: "5050"
    });
  });

  it("reports a missing connection token without contacting the host", async () => {
    const session = useBaseWorkspaceSession(
      ref({
        id: "tab-1",
        assetId: "asset-1",
        payload: {}
      })
    );

    await session.prepareSession();

    expect(session.error.value).toBe("koko.fileManagement.missingConnectionToken");
    expect(session.loading.value).toBe(false);
    expect(host.createTicket).not.toHaveBeenCalled();
    expect(host.markSessionConnected).not.toHaveBeenCalled();
    expect(host.markSessionFailed).toHaveBeenCalledWith(
      { id: "tab-1", assetId: "asset-1", protocol: undefined, account: undefined },
      "koko.fileManagement.missingConnectionToken"
    );
  });

  it("reuses a live connector context instead of consuming the token again", async () => {
    const session = useBaseWorkspaceSession(createTab());
    const first = await session.prepareSession();

    const second = await session.prepareSession();

    expect(second).toBe(first);
    expect(host.createTicket).toHaveBeenCalledTimes(1);
  });

  it("prepares connector context without marking the tab connected", async () => {
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context).toMatchObject({
      component: "koko",
      tokenId: "token-1",
      ticket: "ticket-1",
      endpointUrl: "http://koko.example.test:5050",
      tabId: "tab-1",
      disableAutoHash: undefined,
      actions: ["copy"]
    });
    expect(host.getSmartEndpoint).toHaveBeenCalledWith({
      protocol: "ssh",
      assetId: "asset-1",
      token: "token-1"
    });
    expect(host.createTicket).toHaveBeenCalledWith({ baseUrl: expect.any(String), tokenId: "token-1" });
    expect(host.markSessionConnected).not.toHaveBeenCalled();
    expect(session.loading.value).toBe(false);
    expect(session.error.value).toBe("");
  });

  it("uses an endpoint already resolved for the session", async () => {
    const tab = createTab();
    tab.value.payload = { ...tab.value.payload, endpointUrl: "https://koko.jumpserver-test.example.com" };
    const session = useBaseWorkspaceSession(tab);

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("https://koko.jumpserver-test.example.com");
    expect(host.getSmartEndpoint).not.toHaveBeenCalled();
  });

  it("opens the attached file socket on its terminal endpoint with a separate file token", async () => {
    const tab = createTab();
    tab.value.payload = { id: "file-token", endpointUrl: "https://terminal.test", sftpParent: "parent-1" };
    const session = useBaseWorkspaceSession(tab, { protocol: "sftp" });
    const context = await session.prepareSession();
    expect(resolveWsUrl("koko", "sftp", context!)).toBe(
      "wss://terminal.test/koko/ws/sftp/?token=file-token&ticket=ticket-1&sftp_parent=parent-1"
    );
    expect(host.getSmartEndpoint).not.toHaveBeenCalled();
  });

  it("preserves explicitly selected loopback endpoints on web", async () => {
    host.getSmartEndpoint.mockResolvedValue({ value: "http://127.0.0.1:5050" });
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("http://127.0.0.1:5050");
  });

  it("uses the HTTPS endpoint port selected by the host", async () => {
    host.getWindowOrigin.mockReturnValue("https://47.242.2.24");
    host.getSmartEndpoint.mockResolvedValue({ host: "47.242.2.24", https_port: 443 });
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("https://47.242.2.24");
    expect(host.createTicket).toHaveBeenCalledWith({ baseUrl: "https://47.242.2.24", tokenId: "token-1" });
  });

  it("inherits the site port for a default endpoint", async () => {
    host.getWindowOrigin.mockReturnValue("https://host:8443");
    host.getSmartEndpoint.mockResolvedValue({ host: "host", https_port: 0 });
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("https://host:8443");
  });

  it("keeps the resolved endpoint in the desktop runtime", async () => {
    host.isDesktopRuntime.mockReturnValue(true);
    host.getSmartEndpoint.mockResolvedValue({ value: "https://koko.internal:443" });
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("https://koko.internal");
  });

  it("keeps http endpoints in the desktop runtime", async () => {
    host.isDesktopRuntime.mockReturnValue(true);
    host.getSmartEndpoint.mockResolvedValue({ value: "http://koko.internal" });
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.endpointUrl).toBe("http://koko.internal");
  });

  it("falls back to cookie auth when ticket creation fails on web", async () => {
    host.createTicket.mockRejectedValue(new Error("ticket down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context?.ticket).toBe("");
    expect(host.markSessionConnected).not.toHaveBeenCalled();
    expect(host.markSessionFailed).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not mark the session failed after an overlapping prepare is disposed", async () => {
    let rejectEndpoint: (cause: unknown) => void = () => undefined;
    host.getSmartEndpoint.mockReturnValue(
      new Promise((_, reject) => {
        rejectEndpoint = reject;
      })
    );
    const scope = effectScope();
    const session = scope.run(() => useBaseWorkspaceSession(createTab()))!;
    const pending = session.prepareSession();

    scope.stop();
    rejectEndpoint(new Error("endpoint down"));
    await pending;

    expect(host.markSessionFailed).not.toHaveBeenCalled();
    expect(session.context.value).toBeNull();
  });

  it("marks the session failed when ticket creation fails in the desktop runtime", async () => {
    host.isDesktopRuntime.mockReturnValue(true);
    host.createTicket.mockRejectedValue(new Error("ticket down"));
    const session = useBaseWorkspaceSession(createTab());

    const context = await session.prepareSession();

    expect(context).toBeNull();
    expect(session.error.value).toContain("ticket down");
    expect(host.markSessionFailed).toHaveBeenCalledWith(
      {
        id: "tab-1",
        assetId: "asset-1",
        protocol: "ssh",
        account: "root"
      },
      "Error: ticket down"
    );
  });
});
