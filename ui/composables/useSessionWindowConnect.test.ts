import type { PermOrgItem } from "~/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { useUserInfoStore } from "~/store/modules/userInfo";
import {
  ApiRequestError,
  getAccountDetail,
  getAssetDetailRequest,
  getConsoleAssetDetail,
  getPersonalAssetCredential,
  getPublicSettings
} from "./useApiRequest";
import {
  buildAdminConnectSessionPath,
  buildSessionPath,
  shouldShowSessionTabStrip,
  syncSessionWindowOrganization,
  toAdminAssetItem,
  useSessionWindowConnect
} from "./useSessionWindowConnect";

vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: vi.fn() }));
vi.mock("~/shared/desktop/bridge", () => ({ desktopInvoke: vi.fn(), desktopOs: {} }));
vi.mock("~/composables/useApiRequest", async (original) => ({
  ...(await original<typeof import("~/composables/useApiRequest")>()),
  getAccountDetail: vi.fn(),
  getPersonalAssetCredential: vi.fn(),
  getPublicSettings: vi.fn(),
  getAssetDetailRequest: vi.fn(),
  getConsoleAssetDetail: vi.fn()
}));

const organization = (id: string): PermOrgItem => ({
  id,
  name: id,
  is_root: false,
  is_default: false,
  is_system: false
});

describe("asset links", () => {
  const openConnectionRequest = vi.fn();
  const openSetupSession = vi.fn();
  const openSession = vi.fn();
  const detail = vi.mocked(getAssetDetailRequest);
  const account = {
    id: "ops-id",
    alias: "ops",
    username: "ops",
    name: "ops",
    actions: [{ value: "connect", label: "Connect" }],
    date_expired: "",
    has_secret: true,
    has_username: true,
    secret_type: "password"
  };
  const authorized = { permed_accounts: [account], permed_protocols: [{ name: "ssh", port: 22, public: true }] };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("isDesktopRuntime", () => false);
    vi.stubGlobal("useRoute", () => ({ params: { assetId: "asset" }, query: { org: "org-a" } }));
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("useState", () => ref(""));
    vi.stubGlobal("useAssetConnection", () => ({ confirmConnection: vi.fn() }));
    vi.stubGlobal("useConnectionRequest", () => ({ openConnectionRequest }));
    openSession.mockReturnValue({ id: "pane" });
    vi.stubGlobal("useWorkspaceTabs", () => ({ activeTab: ref(null), openSetupSession, openSession }));
    vi.mocked(useUserInfoStore).mockReturnValue({
      canRequestConnection: true,
      currentOrganizations: [organization("org-a")],
      currentAccountId: "user-1",
      setCurrentOrg: vi.fn(),
      getConnectionInfoForAsset: vi.fn(),
      getConnectionPreferenceForAsset: vi.fn(() => ({ protocol: "ssh" }))
    } as unknown as ReturnType<typeof useUserInfoStore>);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the usual setup for recipients who can already connect", async () => {
    useUserInfoStore().canRequestConnection = false;
    detail.mockResolvedValue(authorized);
    await useSessionWindowConnect().ensureConnected();
    expect(openSetupSession).toHaveBeenCalledOnce();
    expect(openConnectionRequest).not.toHaveBeenCalled();
    expect(getPublicSettings).not.toHaveBeenCalled();
  });

  it("checks a remembered protocol before auto-connecting an asset link", async () => {
    const store = useUserInfoStore();
    vi.mocked(store.getConnectionInfoForAsset).mockReturnValue({
      protocol: "ssh",
      username: "ops",
      accountId: account.id
    });
    const protocols = [...authorized.permed_protocols, { name: "sftp", port: 22, public: true }];
    detail
      .mockResolvedValueOnce({ ...authorized, permed_protocols: protocols })
      .mockResolvedValueOnce({ permed_accounts: [], permed_protocols: protocols });
    await useSessionWindowConnect().ensureConnected();
    expect(detail).toHaveBeenLastCalledWith("asset", "org-a", "ssh");
    expect(openSession).not.toHaveBeenCalled();
    expect(openSetupSession).toHaveBeenCalledWith(expect.objectContaining({ permedAccounts: [] }), { protocol: "ssh" });
    expect(openConnectionRequest).not.toHaveBeenCalled();
  });

  it("does not auto-connect a window with an account only available on another protocol", async () => {
    vi.stubGlobal("useRoute", () => ({
      params: { assetId: "asset" },
      query: { org: "org-a", protocol: "ssh", account: "ops", accountId: account.id }
    }));
    detail.mockResolvedValueOnce({
      ...authorized,
      permed_accounts: [{ ...account, id: "other", name: "other", username: "other", alias: "other" }]
    });
    await useSessionWindowConnect().ensureConnected();
    expect(detail).toHaveBeenCalledExactlyOnceWith("asset", "org-a", "ssh");
    expect(openSession).not.toHaveBeenCalled();
    expect(openSetupSession).toHaveBeenCalledWith(expect.objectContaining({ id: "asset" }), { protocol: "ssh" });
    expect(openConnectionRequest).not.toHaveBeenCalled();
  });

  it("checks the credential's own protocol when a link only specifies a personal credential", async () => {
    vi.stubGlobal("useRoute", () => ({
      params: { assetId: "asset" },
      query: { org: "org-a", personalCredentialId: "credential" }
    }));
    vi.mocked(getPersonalAssetCredential).mockResolvedValueOnce({
      ...account,
      id: "credential",
      asset: { id: "asset", name: "host", address: "host" },
      protocol: "sftp",
      is_active: true,
      version: 1,
      comment: ""
    });
    detail.mockResolvedValueOnce({ permed_accounts: [], permed_protocols: [{ name: "sftp", port: 22, public: true }] });
    const session = useSessionWindowConnect();
    await session.ensureConnected();
    expect(detail).toHaveBeenCalledExactlyOnceWith("asset", "org-a", "sftp");
    expect(session.error.value).toBe("ConnectError.AccountUnavailable");
    expect(openSession).not.toHaveBeenCalled();
  });

  it("keeps admin windows independent of user permissions", async () => {
    vi.stubGlobal("useRoute", () => ({
      params: { assetId: "asset" },
      query: { org: "org-a", protocol: "ssh", account: account.id, accountId: account.id, admin: "1" }
    }));
    vi.mocked(getConsoleAssetDetail).mockResolvedValueOnce({ protocols: authorized.permed_protocols });
    vi.mocked(getAccountDetail).mockResolvedValueOnce(account);
    await useSessionWindowConnect().ensureConnected();
    expect(openSession).toHaveBeenCalledOnce();
    expect(detail).not.toHaveBeenCalled();
  });

  it("offers a request to a view-only recipient without starting a session", async () => {
    detail.mockResolvedValueOnce({ ...authorized, permed_accounts: [] });
    openConnectionRequest.mockResolvedValueOnce(false);
    await useSessionWindowConnect().ensureConnected();
    expect(openConnectionRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ assetId: "asset", orgId: "org-a" })
    );
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it.each([403, 404])("does not offer requests on inaccessible community links (HTTP %s)", async (status) => {
    useUserInfoStore().canRequestConnection = false;
    const denied = new ApiRequestError(status, {});
    detail.mockRejectedValueOnce(denied);
    const session = useSessionWindowConnect();
    await session.ensureConnected();
    expect(session.error.value).toBe(denied.message);
    expect(openConnectionRequest).not.toHaveBeenCalled();
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks site settings on a cold asset link (enterprise=%s)", async (licensed) => {
    useUserInfoStore().canRequestConnection = undefined;
    vi.mocked(getPublicSettings).mockResolvedValueOnce({ XPACK_LICENSE_IS_VALID: licensed, TICKETS_ENABLED: true });
    detail.mockRejectedValueOnce(new ApiRequestError(404, {}));
    await useSessionWindowConnect().ensureConnected();
    expect(openConnectionRequest).toHaveBeenCalledTimes(licensed ? 1 : 0);
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it.each([403, 404])("checks eligibility after HTTP %s and reloads permissions after approval", async (status) => {
    detail.mockRejectedValueOnce(new ApiRequestError(status, {})).mockResolvedValueOnce({
      ...authorized,
      permed_protocols: [...authorized.permed_protocols, { name: "rdp", port: 3389, public: true }]
    });
    openConnectionRequest.mockResolvedValueOnce("rdp");
    await useSessionWindowConnect().ensureConnected();
    expect(openConnectionRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ assetId: "asset", orgId: "org-a" })
    );
    expect(detail).toHaveBeenCalledTimes(2);
    expect(detail).toHaveBeenLastCalledWith("asset", "org-a", "rdp");
    expect(openSetupSession).toHaveBeenCalledWith(expect.objectContaining({ permedAccounts: [account] }), {
      protocol: "rdp"
    });
  });

  it("does not use another available protocol when the granted one has disappeared", async () => {
    detail.mockRejectedValueOnce(new ApiRequestError(404, {})).mockResolvedValueOnce(authorized);
    openConnectionRequest.mockResolvedValueOnce("rdp");
    const session = useSessionWindowConnect();
    await session.ensureConnected();
    expect(session.error.value).toBe("ConnectError.ProtocolUnavailable");
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it("does not resume after the recipient switches accounts", async () => {
    detail.mockRejectedValueOnce(new ApiRequestError(404, {}));
    openConnectionRequest.mockImplementationOnce(() => {
      useUserInfoStore().currentAccountId = "user-2";
      return "ssh";
    });
    await useSessionWindowConnect().ensureConnected();
    expect(detail).toHaveBeenCalledOnce();
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it("keeps the recipient's organization when the request dialog closes without a grant", async () => {
    detail.mockRejectedValueOnce(new ApiRequestError(404, {}));
    openConnectionRequest.mockResolvedValueOnce(false);
    const session = useSessionWindowConnect();
    await session.ensureConnected();
    expect(session.error.value).toBe("ConnectionRequest.Unavailable");
    expect(useUserInfoStore().setCurrentOrg).not.toHaveBeenCalled();
    expect(openSetupSession).not.toHaveBeenCalled();
  });

  it("does not offer an access request for a network failure", async () => {
    detail.mockRejectedValueOnce(new ApiRequestError(502, "Network unavailable"));
    const session = useSessionWindowConnect();
    await session.ensureConnected();
    expect(session.error.value).toBe("Network unavailable");
    expect(openConnectionRequest).not.toHaveBeenCalled();
    expect(openSetupSession).not.toHaveBeenCalled();
  });
});

describe("syncSessionWindowOrganization", () => {
  it("writes the query org back before connecting", async () => {
    const setCurrentOrg = vi.fn();
    const syncDesktopOrg = vi.fn().mockResolvedValue(undefined);
    const target = organization("org-a");

    await syncSessionWindowOrganization("org-a", {
      organizations: [target, organization("org-b")],
      currentOrgId: "org-b",
      setCurrentOrg,
      syncDesktopOrg
    });

    expect(setCurrentOrg).toHaveBeenCalledWith(target);
    expect(syncDesktopOrg).toHaveBeenCalledWith("org-a");
  });

  it("still syncs the desktop session when the org is already selected", async () => {
    const setCurrentOrg = vi.fn();
    const syncDesktopOrg = vi.fn().mockResolvedValue(undefined);

    await syncSessionWindowOrganization("org-a", {
      organizations: [organization("org-a")],
      currentOrgId: "org-a",
      setCurrentOrg,
      syncDesktopOrg
    });

    expect(setCurrentOrg).not.toHaveBeenCalled();
    expect(syncDesktopOrg).toHaveBeenCalledWith("org-a");
  });

  it("syncs an unmatched query org to the desktop session only", async () => {
    const setCurrentOrg = vi.fn();
    const syncDesktopOrg = vi.fn().mockResolvedValue(undefined);

    await syncSessionWindowOrganization("org-a", {
      organizations: [organization("org-b")],
      currentOrgId: "org-b",
      setCurrentOrg,
      syncDesktopOrg
    });

    expect(setCurrentOrg).not.toHaveBeenCalled();
    expect(syncDesktopOrg).toHaveBeenCalledWith("org-a");
  });
});

describe("admin connect from Lina", () => {
  it("carries the hosted account and personal credential into a new window", () => {
    const path = buildSessionPath({ id: "asset-1" } as Parameters<typeof buildSessionPath>[0], {
      protocol: "sftp",
      account: "root",
      accountId: "account-1",
      accountMode: "hosted",
      personalCredentialId: "credential",
      manualUsername: "",
      manualPassword: "",
      dynamicPassword: "",
      rememberSecret: false,
      connectMethod: "sftp_file_manager"
    });
    const query = new URL(path, "https://example.com").searchParams;
    expect(Object.fromEntries(query)).toMatchObject({
      accountId: "account-1",
      accountMode: "hosted",
      personalCredentialId: "credential"
    });
  });
  it("maps console query params onto the session window path", () => {
    expect(
      buildAdminConnectSessionPath({
        asset: "asset-1",
        account: "account-1",
        protocol: "ssh",
        org_id: "org-1"
      })
    ).toBe("/session/asset-1?protocol=ssh&account=account-1&accountId=account-1&accountMode=hosted&admin=1&org=org-1");
  });

  it("returns empty when Lina query is incomplete", () => {
    expect(buildAdminConnectSessionPath({ asset: "asset-1", protocol: "ssh" })).toBe("");
  });

  it("hides the workspace tab strip on Lina admin sessions", () => {
    expect(shouldShowSessionTabStrip("/session/asset-1", { admin: "1" })).toBe(false);
    expect(shouldShowSessionTabStrip("/session/asset-1", {})).toBe(true);
    expect(shouldShowSessionTabStrip("/admin-connect", { admin: "1" })).toBe(false);
  });

  it("injects the console account so auto-connect can resolve it", () => {
    const asset = toAdminAssetItem(
      "asset-1",
      {
        name: "web-1",
        address: "10.0.0.1",
        protocols: [{ name: "ssh", port: 22, public: true }]
      },
      { id: "account-1", name: "root", username: "root", secret_type: { value: "password" } },
      "org-1"
    );

    expect(asset).toMatchObject({
      id: "asset-1",
      name: "web-1",
      org_id: "org-1",
      permedProtocols: [{ name: "ssh", port: 22, public: true }],
      permedAccounts: [{ id: "account-1", name: "root", username: "root", secret_type: "password" }]
    });
  });
});
