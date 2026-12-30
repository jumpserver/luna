import type { AssetItem } from "~/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, reactive } from "vue";
import { mapWorkspaceLayout, measureWorkspaceLayout, stackWorkspacePanes } from "~/utils/workspaceLayout";
import {
  getSessionGroupStorageKey,
  normalizeSavedSessionGroups,
  persistSessionGroup,
  sessionGroupSaveError,
  snapshotSessionPane,
  useSavedSessionGroups
} from "./useSavedSessionGroups";
import {
  canReopenClosedTab,
  CLOSED_TAB_LIMIT,
  normalizeWorkspaceRestore,
  recentClosedTabs,
  rememberClosedTab,
  snapshotWorkspace,
  takeClosedTab,
  useWorkspaceRestore
} from "./useWorkspaceRestore";
import { useWorkspaceTabs } from "./useWorkspaceTabs";

const mocks = vi.hoisted(() => ({ user: null as any, detail: vi.fn(), script: vi.fn(), launch: vi.fn() }));
vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: () => mocks.user }));
vi.mock("~/composables/useRecentConnections", () => ({
  useRecentConnections: () => ({ recordRecentConnection: vi.fn() })
}));
vi.mock("~/composables/useAclDialog", () => ({
  closeAclScope: vi.fn(),
  trackAclBatchConnection: vi.fn(() => vi.fn())
}));
vi.mock("~/composables/useSettingManager", () => ({ useSettingManager: () => ({ collapse: { value: false } }) }));
vi.mock("~/composables/useApiRequest", () => ({ getAssetDetailRequest: mocks.detail, apiRequest: mocks.script }));

const workspace = useWorkspaceTabs();
const stored = new Map<string, string>();
const account = { id: "account-root", name: "root", username: "root", alias: "root" };
function open(name: string, protocol = "ssh") {
  workspace.openSession(
    { id: name, name, address: "10.0.0.1", org_id: "org-a", permedAccounts: [account] } as AssetItem,
    { protocol, account: "root", connectMethod: "web_cli_native", newTab: true }
  );
  return workspace.activeTab.value!;
}
function makeGroup() {
  const a = open("a");
  const b = open("b");
  const group = workspace.createTabGroup(a.id, "Production")!;
  workspace.moveTabToGroup(b.id, group.id);
  return { a, b, group };
}

beforeEach(async () => {
  await workspace.closeAllSessions({ force: true });
  stored.clear();
  vi.clearAllMocks();
  sessionGroupSaveError.value = "";
  mocks.user = reactive({ loggedIn: true, currentSite: "https://site-a.example", currentUser: { userId: "user-a" } });
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value)
  });
  vi.stubGlobal("useWorkspaceTabs", () => workspace);
  vi.stubGlobal("useConnectionLauncher", () => ({ launchWithInfo: mocks.launch }));
  vi.stubGlobal("useConnectMethods", () => ({
    getMethodsForProtocol: async () => [{ value: "web_cli_native", type: "web" }]
  }));
  vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
  vi.stubGlobal("useEventListener", vi.fn());
  vi.stubGlobal("isDesktopRuntime", () => false);
  mocks.detail.mockImplementation(async (id: string) => ({
    id,
    name: id,
    org_id: "org-a",
    permed_accounts: [account],
    permed_protocols: [{ name: "ssh" }]
  }));
  mocks.launch.mockImplementation(async (asset, info, options) => {
    options.assertCurrent();
    workspace.openSession(asset, {
      protocol: info.protocol,
      account: info.account,
      paneId: options.paneId,
      payload: { id: "fresh-token" }
    });
    return true;
  });
});

it("keeps the platform icon through setup, connection, and saved group snapshots", () => {
  const asset = {
    id: "icon-server",
    name: "Ubuntu",
    address: "192.0.2.1",
    platform: "Linux",
    type: "linux",
    category: "host",
    zone: "",
    isActive: true,
    icon_url: "/static/img/platforms/ubuntu.123456abcdef.svg"
  };
  const setup = workspace.openSetupSession(asset, { protocol: "ssh", newTab: true });
  expect(setup.assetIconUrl).toBe(asset.icon_url);
  expect(workspace.activeTab.value?.assetIconUrl).toBe(asset.icon_url);
  const connected = workspace.openSession(asset, { protocol: "ssh", account: "root", paneId: setup.id });
  expect(connected.assetIconUrl).toBe(asset.icon_url);
  const snapshot = snapshotSessionPane(connected);
  expect(snapshot).toMatchObject({ kind: "asset", asset: { icon_url: asset.icon_url } });
});
afterEach(async () => {
  await workspace.closeAllSessions({ force: true });
  vi.unstubAllGlobals();
});

describe("saved session groups", () => {
  it("saves named groups and edits, keeps closed members, and reopens with fresh permissions and tokens", async () => {
    const { a, b, group } = makeGroup();
    const groups = useSavedSessionGroups();
    expect(groups.savedGroups.value[0]?.tabs).toHaveLength(2);
    workspace.renameTabGroup(group.id, "Servers");
    await workspace.closeSession(a.id);
    await workspace.closeSession(b.id);
    expect(groups.savedGroups.value[0]).toMatchObject({ title: "Servers", tabs: [{}, {}] });
    const failures = await groups.openSavedGroup(group.id);
    expect(failures).toEqual([]);
    expect(workspace.tabs.value.map((tab) => tab.assetId)).toEqual(["a", "b"]);
    expect(workspace.tabs.value.every((tab) => tab.group?.id === group.id)).toBe(true);
    expect(mocks.detail).toHaveBeenCalledWith("a", "org-a");
    expect(mocks.launch).toHaveBeenCalledTimes(2);
    expect(workspace.tabs.value[0]?.payload?.id).toBe("fresh-token");
    await groups.openSavedGroup(group.id);
    expect(workspace.tabs.value).toHaveLength(2);
  });

  it("does not persist temporary groups until they are named", () => {
    const a = open("a");
    const b = open("b");
    workspace.groupTabs(a.id, b.id);
    const groups = useSavedSessionGroups();
    expect(groups.savedGroups.value).toEqual([]);
    expect(stored.size).toBe(0);
    workspace.renameTabGroup(a.group!.id, "Daily");
    expect(groups.savedGroups.value[0]?.tabs).toHaveLength(2);
    groups.removeSavedGroup(a.group!.id);
    workspace.renameTabTitle(a.id, "renamed");
    expect(groups.savedGroups.value).toEqual([]);
    expect(workspace.tabs.value).toHaveLength(2);
  });

  it("reopens missing members without replacing sessions that are still open", async () => {
    const { a, b, group } = makeGroup();
    const groups = useSavedSessionGroups();
    await workspace.closeSession(a.id);
    await groups.openSavedGroup(group.id);
    expect(workspace.tabs.value.map((tab) => tab.assetId)).toEqual(["a", "b"]);
    expect(workspace.tabs.value[1]).toBe(b);
    expect(mocks.launch).toHaveBeenCalledTimes(1);
  });

  it("isolates users and sites, including late mutations from the previous account", () => {
    const { a, group } = makeGroup();
    const groups = useSavedSessionGroups();
    const key = getSessionGroupStorageKey();
    mocks.user.currentUser.userId = "user-b";
    expect(groups.savedGroups.value).toEqual([]);
    workspace.renameTabTitle(a.id, "late update");
    expect(stored.has(getSessionGroupStorageKey())).toBe(false);
    mocks.user.currentUser.userId = "user-a";
    mocks.user.currentSite = "https://site-b.example";
    expect(groups.savedGroups.value).toEqual([]);
    persistSessionGroup(group, workspace.tabs.value);
    expect(stored.size).toBe(1);
    expect(stored.has(key)).toBe(true);
    mocks.user.loggedIn = false;
    expect(groups.savedGroups.value).toEqual([]);
  });

  it("strips all secrets and rejects malformed or incomplete saved groups", () => {
    const { a, group } = makeGroup();
    a.panes[0]!.payload = { id: "secret-token", token: { id: "secret-token", value: "secret-value" } };
    a.panes[0]!.setupDraft = { manualPassword: "secret-password", dynamicPassword: "secret-otp" } as any;
    persistSessionGroup(group, workspace.tabs.value);
    expect([...stored.values()].join()).not.toContain("secret-");
    const raw = JSON.parse(stored.get(getSessionGroupStorageKey())!);
    raw[0].tabs[0].panes[0].connection.manualPassword = "injected-secret";
    raw[0].tabs[0].panes[0].asset.savedConnection = { manualPassword: "injected-secret" };
    expect(JSON.stringify(normalizeSavedSessionGroups(raw))).not.toContain("injected-secret");
    raw[0].tabs.push({ panes: [{ kind: "unknown" }] });
    expect(normalizeSavedSessionGroups(raw)).toEqual([]);
    expect(normalizeSavedSessionGroups({})).toEqual([]);
  });

  it("preserves split layouts and leaves unavailable account choices in setup", async () => {
    const a = open("a");
    workspace.splitWorkspace(a.id, "horizontal");
    const group = workspace.createTabGroup(a.id, "Split")!;
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    mocks.detail.mockResolvedValue({ name: "a", permed_accounts: [], permed_protocols: [{ name: "ssh" }] });
    expect(await groups.openSavedGroup(group.id)).toEqual([]);
    expect(workspace.tabs.value[0]).toMatchObject({
      layoutMode: "rows-2",
      panes: [{ mode: "setup" }, { mode: "empty" }]
    });
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(groups.savedGroups.value[0]?.tabs[0]?.panes).toHaveLength(2);
  });

  it.each([false, true])(
    "persists the original groups throughout a temporary broadcast merge (split: %s)",
    async (split) => {
      const { a, b, group } = makeGroup();
      if (split) {
        workspace.splitWorkspace(a.id, "horizontal", a.panes[0]!.id);
        workspace.persistPaneLayout(a.id);
      }
      const c = open("c");
      const other = workspace.createTabGroup(c.id, "Other")!;
      const key = getSessionGroupStorageKey();
      const before = stored.get(key);
      const restore = workspace.beginTemporaryWorkspaceLayout(a.id, [b.id, c.id])!;
      workspace.mergeTabIntoWorkspace(b.id, a.id);
      workspace.mergeTabIntoWorkspace(c.id, a.id);
      persistSessionGroup(group, workspace.tabs.value);
      persistSessionGroup(other, workspace.tabs.value);
      expect(stored.get(key)).toBe(before);
      restore();
      await Promise.resolve();
      expect(workspace.tabs.value.map((tab) => tab.id)).toEqual([a.id, b.id, c.id]);
      expect(a.layoutMode).toBe(split ? "rows-2" : "single");
      expect(stored.get(key)).toBe(before);
    }
  );

  it("preserves saved groups when targets are added and removed during broadcasting", async () => {
    const { a, b, group } = makeGroup();
    const restore = workspace.beginTemporaryWorkspaceLayout(a.id, [b.id])!;
    workspace.mergeTabIntoWorkspace(b.id, a.id);
    const c = open("c");
    const other = workspace.createTabGroup(c.id, "Other")!;
    const key = getSessionGroupStorageKey();
    const before = stored.get(key);
    expect(workspace.extendTemporaryWorkspaceLayout(a.id, [c.id])).toBe(true);
    workspace.mergeTabIntoWorkspace(c.id, a.id);
    persistSessionGroup(group, workspace.tabs.value);
    persistSessionGroup(other, workspace.tabs.value);
    expect(stored.get(key)).toBe(before);
    workspace.releaseTemporaryWorkspaceTabs(a.id, [b.panes[0]!.id]);
    persistSessionGroup(group, workspace.tabs.value);
    expect(stored.get(key)).toBe(before);
    workspace.releaseTemporaryWorkspaceTabs(a.id, [c.panes[0]!.id]);
    await restore();
    expect(workspace.tabs.value.map((tab) => tab.id)).toEqual([a.id, b.id, c.id]);
    expect(stored.get(key)).toBe(before);
  });

  it("restores a ten-pane layout with fresh pane IDs and saved independent ratios", async () => {
    const tab = open("main");
    for (let index = 0; index < 9; index++) workspace.splitWorkspace(tab.id, "horizontal");
    const oldIds = tab.panes.map((pane) => pane.id);
    workspace.setPaneLayout(tab.id, {
      type: "split",
      direction: "vertical",
      ratio: 35,
      first: { type: "pane", paneId: oldIds[0]! },
      second: stackWorkspacePanes(oldIds.slice(1), "horizontal")
    });
    const group = workspace.createTabGroup(tab.id, "Ten panes")!;
    const before = mapWorkspaceLayout(tab.paneLayout!, (id) => oldIds.indexOf(id));
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    expect(await groups.openSavedGroup(group.id)).toEqual([]);
    const restored = workspace.tabs.value[0]!;
    const newIds = restored.panes.map((pane) => pane.id);
    expect(newIds).toHaveLength(10);
    expect(newIds.every((id) => !oldIds.includes(id))).toBe(true);
    expect(mapWorkspaceLayout(restored.paneLayout!, (id) => newIds.indexOf(id))).toEqual(before);
    expect(measureWorkspaceLayout(restored.paneLayout!).panes.size).toBe(10);
  });

  it("continues opening other members when one request fails and does not overwrite the saved group", async () => {
    const { group } = makeGroup();
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    mocks.detail.mockRejectedValueOnce(new Error("permission denied"));
    const failures = await groups.openSavedGroup(group.id);
    expect(failures).toEqual(["a: permission denied"]);
    expect(mocks.launch).toHaveBeenCalledTimes(1);
    expect(workspace.tabs.value[0]?.status).toBe("failed");
    expect(groups.savedGroups.value[0]?.tabs).toHaveLength(2);
  });

  it("asks for setup when a saved connection method is unavailable instead of silently launching an external app", async () => {
    const { group } = makeGroup();
    vi.stubGlobal("useConnectMethods", () => ({
      getMethodsForProtocol: async () => [{ value: "ssh_client", type: "client" }]
    }));
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    await groups.openSavedGroup(group.id);
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(workspace.tabs.value.every((tab) => tab.panes[0]?.mode === "setup")).toBe(true);
  });

  it("does not launch late results after switching accounts or closing the restored group", async () => {
    const { group } = makeGroup();
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    let resolve!: (value: unknown) => void;
    mocks.detail.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const opening = groups.openSavedGroup(group.id);
    await groups.openSavedGroup(group.id);
    expect(workspace.tabs.value).toHaveLength(2);
    mocks.user.currentUser.userId = "user-b";
    await workspace.closeAllSessions({ force: true });
    resolve({ name: "a", permed_accounts: [account], permed_protocols: [{ name: "ssh" }] });
    await opening;
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(workspace.tabs.value).toEqual([]);
    expect(groups.openingIds.value).toEqual([]);
  });

  it("updates saved connection choices without persisting status changes", async () => {
    const { a } = makeGroup();
    a.panes[0]!.account = "@INPUT";
    a.panes[0]!.setupDraft = {
      manualUsername: "alice",
      manualPassword: "private",
      personalCredentialId: "credential-ref"
    } as any;
    await nextTick();
    const groups = useSavedSessionGroups();
    expect(groups.savedGroups.value[0]?.tabs[0]?.panes[0]).toMatchObject({
      connection: { accountMode: "manual", manualUsername: "alice", personalCredentialId: "credential-ref" }
    });
    expect([...stored.values()].join()).not.toContain("private");
  });

  it("saves only matching credential references from remembered connections", () => {
    const tab = open("manual");
    tab.panes[0]!.account = "@INPUT";
    const remembered = {
      protocol: "ssh",
      username: "@INPUT",
      accountMode: "manual" as const,
      manualUsername: "alice",
      personalCredentialId: "credential-alice",
      manualPassword: "secret-password",
      dynamicPassword: "secret-otp"
    };
    const snapshot = snapshotSessionPane(tab.panes[0]!, remembered);
    expect(snapshot).toMatchObject({
      connection: { accountMode: "manual", personalCredentialId: "credential-alice", manualUsername: "alice" }
    });
    expect(JSON.stringify(snapshot)).not.toContain("secret-");
    tab.panes[0]!.setupDraft = { manualUsername: "bob", personalCredentialId: "" } as any;
    expect(snapshotSessionPane(tab.panes[0]!, remembered)).toMatchObject({
      connection: { personalCredentialId: undefined, manualUsername: "bob" }
    });
  });

  it("keeps explicit edits made while a group is reopening", async () => {
    const { group } = makeGroup();
    const groups = useSavedSessionGroups();
    await workspace.closeAllSessions({ force: true });
    let resolve!: (value: unknown) => void;
    mocks.detail.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const opening = groups.openSavedGroup(group.id);
    workspace.renameTabGroup(group.id, "Renamed while opening");
    resolve({ permed_accounts: [account], permed_protocols: [{ name: "ssh" }] });
    await opening;
    expect(groups.savedGroups.value[0]).toMatchObject({ title: "Renamed while opening", tabs: [{}, {}] });
  });

  it("reports storage failures and unsaved scripts without throwing away live sessions", () => {
    const script = workspace.openScriptEditor({ name: "Draft", module: "shell", args: "secret script body" })!;
    workspace.createTabGroup(script.id, "Scripts");
    expect(sessionGroupSaveError.value).toBe("SavedGroups.UnsavedScript");
    expect(stored.size).toBe(0);
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      }
    });
    makeGroup();
    expect(sessionGroupSaveError.value).toBe("SavedGroups.SaveFailed");
    expect(workspace.tabs.value).toHaveLength(3);
  });
});

describe("workspace restore", () => {
  beforeEach(() => {
    while (takeClosedTab());
  });

  it("switches pinned pages without creating closable tabs or disturbing sessions", async () => {
    const session = open("terminal");
    const original = snapshotWorkspace(workspace.tabs.value, session.id);
    for (const page of ["files", "home", "files", "home"] as const) {
      workspace.openPage(page, page);
      expect(workspace.pinnedPage.value).toBe(page);
      expect(workspace.activeTab.value).toBeNull();
      expect(workspace.activePaneId.value).toBe("");
      expect(workspace.tabs.value).toEqual([session]);
      expect(snapshotWorkspace(workspace.tabs.value, workspace.activeTabId.value)).toEqual(original);
    }
    workspace.setActiveSession(session.id);
    expect(workspace.pinnedPage.value).toBeNull();
    await workspace.closeSession(session.id);
    expect(workspace.pinnedPage.value).toBe("home");
    expect(workspace.tabs.value).toHaveLength(0);
  });

  it("opens the asset list inside Home without adding or replacing session tabs", () => {
    const session = open("terminal");
    workspace.openPage("assetList", "Assets");
    expect(workspace.pinnedPage.value).toBe("home");
    expect(workspace.activeTab.value).toBeNull();
    expect(workspace.homeTab.value).toBe("assetList");
    workspace.setActiveSession(session.id);
    workspace.openPage("home", "Home");
    expect(workspace.homeTab.value).toBe("assetList");
    workspace.homeTab.value = "overview";
    expect(workspace.pinnedPage.value).toBe("home");
    expect(workspace.tabs.value).toEqual([session]);
  });

  it("keeps the overview outside the session list and resumes the same session by keyboard", async () => {
    const session = open("terminal");
    const pane = session.panes[0]!;
    const original = snapshotWorkspace(workspace.tabs.value, session.id);
    workspace.openPage("home", "Home");
    expect(workspace.activeTab.value).toBeNull();
    expect(workspace.activePaneId.value).toBe("");
    expect(workspace.tabs.value).toHaveLength(1);
    expect(snapshotWorkspace(workspace.tabs.value, workspace.activeTabId.value)).toEqual(original);
    workspace.activateAdjacentSession("next");
    expect(workspace.activeTab.value).toBe(session);
    expect(workspace.activePaneId.value).toBe(pane.id);
    const second = open("other");
    workspace.openPage("home", "Home");
    workspace.activateAdjacentSession("previous");
    expect(workspace.activeTab.value).toBe(second);
    workspace.openPage("home", "Home");
    workspace.activateAdjacentSession("next");
    expect(workspace.activeTab.value).toBe(session);
    expect(session.panes[0]).toBe(pane);
    await workspace.closeAllSessions({ force: true });
    expect(workspace.activeTab.value).toBeNull();
  });

  it("switches singleton workbench pages without splitting, saving, or closing the session", async () => {
    const session = open("terminal");
    const original = snapshotWorkspace(workspace.tabs.value, session.id);
    workspace.openPage("security", "Security");
    const security = workspace.activeTab.value!;
    workspace.openPage("credentials", "Personal credentials");
    workspace.openPage("security", "Security");
    expect(workspace.tabs.value).toHaveLength(3);
    expect(workspace.activeTab.value).toBe(security);
    expect(workspace.activePaneId.value).toBe("");
    expect(workspace.canSplitWorkspace(security.id, "horizontal")).toBe(false);
    expect(workspace.canMergeTabs(session.id, security.id)).toBe(false);
    expect(workspace.groupTabs(security.id, session.id)).toBe(false);
    expect(workspace.groupTabs(session.id, security.id)).toBe(false);
    expect(workspace.createTabGroup(security.id, "Pages")).toBeNull();
    expect(snapshotWorkspace(workspace.tabs.value, security.id)).toEqual(original);
    await workspace.closeSession(security.id);
    expect(workspace.activeTab.value).toBe(session);
    expect(workspace.activePaneId.value).toBe(session.panes[0]!.id);
    expect(canReopenClosedTab.value).toBe(false);
  });

  it("reopens the last closed tab in place through the normal connection path", async () => {
    const a = open("a");
    const b = open("b");
    workspace.splitWorkspace(b.id, "vertical");
    const c = open("c");
    await workspace.closeSession(b.id);
    expect(canReopenClosedTab.value).toBe(true);
    expect(await useWorkspaceRestore().reopenClosedTab()).toBe(true);
    const reopened = workspace.tabs.value[1]!;
    expect(workspace.tabs.value.map((tab) => tab.id)).toEqual([a.id, reopened.id, c.id]);
    expect(workspace.activeTabId.value).toBe(reopened.id);
    expect(reopened).toMatchObject({ assetId: "b", layoutMode: "columns-2", group: undefined });
    expect(reopened.panes.map((pane) => pane.mode)).toEqual(["session", "empty"]);
    expect(mocks.detail).toHaveBeenCalledWith("b", "org-a");
    expect(mocks.launch).toHaveBeenCalledTimes(1);
    expect(reopened.payload?.id).toBe("fresh-token");
    expect(canReopenClosedTab.value).toBe(false);
    expect(await useWorkspaceRestore().reopenClosedTab()).toBe(false);
  });

  it("reopens a chosen entry from the recently closed list", async () => {
    await workspace.closeSession(open("first").id);
    await workspace.closeSession(open("second").id);
    const [latest, older] = recentClosedTabs.value;
    expect([latest, older].map((entry) => (entry!.tab.panes[0] as any).asset.id)).toEqual(["second", "first"]);
    expect(await useWorkspaceRestore().reopenClosedTab(older)).toBe(true);
    expect(workspace.tabs.value.at(-1)).toMatchObject({ assetId: "first" });
    expect(recentClosedTabs.value).toEqual([latest]);
  });

  it("keeps no secrets, caps the stack, scopes it per site and user, and skips forced teardown", async () => {
    const tab = open("secret");
    tab.panes[0]!.payload = { id: "secret-token", token: { id: "secret-token", value: "secret-value" } };
    tab.panes[0]!.setupDraft = { manualPassword: "secret-password", dynamicPassword: "secret-otp" } as any;
    rememberClosedTab(tab, 0);
    expect(JSON.stringify(takeClosedTab())).not.toContain("secret-");

    for (let index = 0; index < CLOSED_TAB_LIMIT + 5; index++) await workspace.closeSession(open(`s${index}`).id);
    mocks.user.currentUser.userId = "user-b";
    expect(canReopenClosedTab.value).toBe(false);
    expect(takeClosedTab()).toBeUndefined();
    mocks.user.currentUser.userId = "user-a";
    const reopened: string[] = [];
    for (let entry = takeClosedTab(); entry; entry = takeClosedTab()) reopened.push(entry.tab.panes[0]!.kind);
    expect(reopened).toHaveLength(CLOSED_TAB_LIMIT);

    open("forced");
    await workspace.closeAllSessions({ force: true });
    expect(takeClosedTab()).toBeUndefined();
  });

  it("snapshots the workspace shape and rejects malformed restore payloads", () => {
    const a = open("a");
    workspace.splitWorkspace(a.id, "horizontal");
    a.panes[0]!.payload = { id: "secret-token" };
    const b = open("b");
    workspace.openLocalShell();
    workspace.setActiveSession(b.id);
    const snapshot = snapshotWorkspace(workspace.tabs.value, workspace.activeTabId.value);
    expect(JSON.stringify(snapshot)).not.toContain("secret-");
    expect(snapshot.active).toBe(1);
    expect(snapshot.tabs.map((tab) => tab.panes.map((pane) => pane.kind))).toEqual([
      ["asset", "empty"],
      ["asset"],
      ["local-shell"]
    ]);
    expect(snapshot.tabs[0]).toMatchObject({ layoutMode: "rows-2", paneLayout: { type: "split" } });
    expect(normalizeWorkspaceRestore(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(
      normalizeWorkspaceRestore({
        tabs: [{ panes: [{ kind: "unknown" }] }, { panes: [{ kind: "empty" }] }, snapshot.tabs[1]],
        active: 7
      })
    ).toEqual({ tabs: [snapshot.tabs[1]], active: 0 });
    expect(normalizeWorkspaceRestore("broken")).toEqual({ tabs: [], active: 0 });
  });
});
