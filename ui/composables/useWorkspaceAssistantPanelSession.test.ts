import type { LionWorkspaceSessionController } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { registerLionWorkspaceSession } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { effectScope, nextTick, reactive, shallowReactive, shallowRef } from "vue";
import { compileTemplate } from "vue/compiler-sfc";
import defaultLayout from "../layouts/default.vue?raw";
import sessionPage from "../pages/session/[assetId].vue?raw";
import { hasActiveAiTask, useWorkspaceAssistantPanelSession } from "./useWorkspaceAssistantPanelSession";
import { setWorkspaceAiEnabled } from "~/shared/aiAvailability";

const mocks = vi.hoisted(() => ({
  nextId: 0,
  sessions: new Map<string, any>(),
  activeTargets: new Map<string, string>(),
  terminalSessions: new Map<string, { paneId: string; ownerId: string }>(),
  busyScopes: new Set<string>(),
  dispose: vi.fn(),
  interrupt: vi.fn()
}));
vi.mock("#koko/composables/terminal/useTerminalAiSessions", () => ({
  getActiveKokoTerminalAiTargetId: (ownerId: string) => mocks.activeTargets.get(ownerId) || null,
  getKokoTerminalAiSessions: (ownerId: string) =>
    [...mocks.terminalSessions.values()].filter((session) => session.ownerId === ownerId)
}));
vi.mock("./useWorkspaceAssistantSession", () => ({
  workspaceAssistantScopeId: () => `scope-${mocks.nextId++}`,
  ensureWorkspaceAssistantSession: (scopeId: string, _runtime: unknown, tabId: string) => {
    if (!mocks.sessions.has(scopeId)) {
      const messages = shallowRef<unknown[]>([]);
      mocks.sessions.set(scopeId, { scopeId, tabId, draft: "", messages: messages.value, chat: { messages } });
    }
    return mocks.sessions.get(scopeId);
  },
  disposeWorkspaceAssistantSession: mocks.dispose,
  interruptWorkspaceAssistant: mocks.interrupt,
  isWorkspaceAssistantBusy: (scopeId: string) => mocks.busyScopes.has(scopeId)
}));

function createRuntime() {
  return {
    tabs: {
      tabs: shallowRef([
        { id: "a", panes: [{ id: "pane-a" }, { id: "pane-a-2" }] },
        { id: "b", panes: [{ id: "pane-b" }] }
      ]),
      activeTab: shallowRef({ id: "a" }),
      activeTabId: shallowRef("a"),
      activePaneId: shallowRef("pane-a")
    },
    userInfoStore: reactive({ loggedIn: true, currentSite: "site", currentAccountId: "user", orgId: "org" }),
    automation: { clearAssetSelectionRequest: vi.fn() }
  };
}

function setup() {
  const scope = effectScope();
  const runtime = createRuntime();
  const panel = scope.run(() =>
    useWorkspaceAssistantPanelSession(runtime as unknown as Parameters<typeof useWorkspaceAssistantPanelSession>[0])
  )!;
  return { scope, runtime, panel };
}

beforeEach(() => {
  setWorkspaceAiEnabled(true);
  mocks.sessions.clear();
  mocks.activeTargets = shallowReactive(new Map());
  mocks.terminalSessions = shallowReactive(new Map());
  mocks.busyScopes.clear();
  mocks.nextId = 0;
  vi.clearAllMocks();
  mocks.dispose.mockImplementation((scopeId: string) => mocks.sessions.delete(scopeId));
});

describe("tab-scoped workspace assistant conversations", () => {
  it.each([
    ["default layout", defaultLayout],
    ["session page", sessionPage]
  ])("preserves conversations across panel toggles in the %s and still cleans up on exit", async (_name, source) => {
    // Compile the actual overlay boundary so removing its cache exercises the regression.
    const template = source.match(/(?:<KeepAlive>\s*)?<AiOverlayPanel\b[^>]*\/>(?:\s*<\/KeepAlive>)?/)![0];
    const { code } = compileTemplate({
      source: template,
      filename: _name,
      id: "assistant-panel-lifecycle",
      compilerOptions: { mode: "function" }
    });
    const runtime = createRuntime();
    const open = shallowRef(true);
    const isUtilityRoute = shallowRef(false);
    let panel!: ReturnType<typeof useWorkspaceAssistantPanelSession>;
    const renderer = Vue.createRenderer({
      insert() {},
      remove() {},
      patchProp() {},
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText() {},
      setElementText() {},
      parentNode: () => null,
      nextSibling: () => null
    });
    const app = renderer.createApp({
      components: {
        AiOverlayPanel: {
          setup() {
            panel = useWorkspaceAssistantPanelSession(
              runtime as unknown as Parameters<typeof useWorkspaceAssistantPanelSession>[0]
            );
            return () => null;
          }
        }
      },
      setup: () => ({
        aiPanelOpen: open,
        isUtilityRoute,
        activeTab: true,
        setAiPanelOpen: (value: boolean) => (open.value = value)
      }),
      render: new Function("Vue", code)(Vue)
    });
    app.mount({});
    let replacementScope = "";
    try {
      const first = panel.session.value!;

      open.value = false;
      await nextTick();
      expect(mocks.dispose).not.toHaveBeenCalled();

      open.value = true;
      await nextTick();
      expect(panel.session.value).toBe(first);

      if (_name === "default layout") {
        isUtilityRoute.value = true;
        await nextTick();
        expect(open.value).toBe(true);
        expect(mocks.dispose).not.toHaveBeenCalled();
        isUtilityRoute.value = false;
        await nextTick();
        expect(panel.session.value).toBe(first);
      }

      open.value = false;
      await nextTick();
      runtime.userInfoStore.orgId = "another-org";
      await nextTick();
      expect(mocks.dispose).toHaveBeenCalledWith(first.scopeId);
      replacementScope = panel.scopeId.value;
      expect(replacementScope).not.toBe(first.scopeId);
    } finally {
      app.unmount();
    }
    expect(mocks.dispose).toHaveBeenCalledWith(replacementScope);
    expect(mocks.sessions.size).toBe(0);
  });

  it("reports an active AI task for a tab", () => {
    const { scope, panel } = setup();
    const current = panel.session.value!;
    expect(hasActiveAiTask("a")).toBe(false);
    mocks.busyScopes.add(current.scopeId);
    expect(hasActiveAiTask("a")).toBe(true);
    expect(hasActiveAiTask("b")).toBe(false);
    expect(hasActiveAiTask()).toBe(true);
    scope.stop();
  });

  it("creates a conversation per tab and restores it when switching back", async () => {
    const { scope, runtime, panel } = setup();
    const first = panel.session.value!;
    expect(first.tabId).toBe("a");
    first.draft = "continue checking this terminal";
    (first as any).messages.push("connect and inspect");
    runtime.tabs.activeTabId.value = "b";
    runtime.tabs.activeTab.value = { id: "b" };
    runtime.tabs.activePaneId.value = "pane-b";
    await nextTick();
    const second = panel.session.value!;
    expect(second.tabId).toBe("b");
    expect(second).not.toBe(first);
    expect(second.draft).toBe("");
    expect(mocks.interrupt).not.toHaveBeenCalled();

    second.draft = "check another host";
    runtime.tabs.activeTabId.value = "a";
    runtime.tabs.activeTab.value = { id: "a" };
    runtime.tabs.activePaneId.value = "pane-a";
    await nextTick();
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(panel.session.value).toBe(first);
    expect(panel.session.value?.draft).toBe("continue checking this terminal");
    expect((panel.session.value as any).messages).toEqual(["connect and inspect"]);

    runtime.tabs.activeTabId.value = "b";
    await nextTick();
    expect(panel.session.value).toBe(second);
    expect(panel.session.value?.draft).toBe("check another host");
    scope.stop();
    expect(mocks.dispose).toHaveBeenCalledWith(first.scopeId);
    expect(mocks.dispose).toHaveBeenCalledWith(second.scopeId);
  });

  it("keeps the conversation when a second subscriber mounts", async () => {
    const first = setup();
    const session = first.panel.session.value!;
    session.draft = "inspect disk";
    mocks.dispose.mockClear();
    const second = setup();
    expect(second.panel.session.value).toBe(session);
    expect(session.draft).toBe("inspect disk");
    expect(mocks.dispose).not.toHaveBeenCalled();
    first.scope.stop();
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(second.panel.session.value).toBe(session);
    second.scope.stop();
    expect(mocks.dispose).toHaveBeenCalledWith(session.scopeId);
  });

  it("keeps the same conversation when switching panes inside a tab", async () => {
    const { scope, runtime, panel } = setup();
    const first = panel.session.value;
    runtime.tabs.activePaneId.value = "pane-a-2";
    await nextTick();
    expect(panel.session.value).toBe(first);
    expect(mocks.dispose).not.toHaveBeenCalled();
    scope.stop();
  });

  it("isolates approval choices across two desktops in one tab and resets a new conversation", async () => {
    const { scope, runtime, panel } = setup();
    const { tabs, activePaneId } = runtime.tabs;
    const releases = tabs.value[0]!.panes.map((pane) => {
      const connection = {};
      Object.assign(pane, { orgId: "org", status: "connected" });
      return registerLionWorkspaceSession(pane.id, {
        computerUse: { getSessionId: () => pane.id, getConnectionIdentity: () => connection }
      } as unknown as LionWorkspaceSessionController);
    });
    try {
      tabs.value = [...tabs.value];
      await nextTick();
      panel.session.value!.desktopApproval = { key: "first", mode: "never" };
      activePaneId.value = "pane-a-2";
      await nextTick();
      expect(panel.session.value!.desktopApproval).toBeUndefined();
      panel.session.value!.desktopApproval = { key: "second", mode: "always" };
      activePaneId.value = "pane-a";
      await nextTick();
      expect(panel.session.value!.desktopApproval?.mode).toBe("never");
      panel.newSession();
      await nextTick();
      expect(panel.session.value!.desktopApproval).toBeUndefined();
      activePaneId.value = "pane-a-2";
      await nextTick();
      expect(panel.session.value!.desktopApproval?.mode).toBe("always");
    } finally {
      releases.forEach((release) => release());
      scope.stop();
    }
  });

  it("keeps a suspended desktop conversation and its draft until the connection changes", async () => {
    const { scope, runtime, panel } = setup();
    const identity = shallowRef({});
    const available = shallowRef(false);
    const previous = panel.session.value!;
    previous.draft = "workspace draft";
    const release = registerLionWorkspaceSession("pane-a", {
      computerUse: {
        getSessionId: () => (available.value ? "same-lion-session" : null),
        getConnectionIdentity: () => identity.value
      }
    } as unknown as LionWorkspaceSessionController);
    try {
      const tab = runtime.tabs.tabs.value[0]!;
      Object.assign(tab.panes[0]!, { orgId: "org", status: "connected", assetName: "Desktop" });
      runtime.tabs.tabs.value = [...runtime.tabs.tabs.value];
      await nextTick();
      expect(panel.session.value).toBe(previous);
      expect(panel.desktopSuspended.value).toBe(false);
      available.value = true;
      await nextTick();
      const connected = panel.session.value!;
      expect(connected).not.toBe(previous);
      connected.draft = "continue on this desktop";
      available.value = false;
      await nextTick();
      expect(panel.desktopSuspended.value).toBe(true);
      panel.newSession();
      await nextTick();
      expect(panel.session.value).toBe(connected);
      expect(mocks.interrupt).not.toHaveBeenCalled();
      runtime.tabs.activePaneId.value = "pane-a-2";
      await nextTick();
      expect(panel.desktopSuspended.value).toBe(false);
      expect(panel.session.value).toBe(previous);
      expect(previous.draft).toBe("workspace draft");
      runtime.tabs.activePaneId.value = "pane-a";
      await nextTick();
      available.value = true;
      await nextTick();
      expect(panel.session.value).toBe(connected);
      expect(connected.draft).toBe("continue on this desktop");
      expect(mocks.dispose).not.toHaveBeenCalledWith(connected.scopeId);
      identity.value = {};
      await nextTick();
      expect(panel.session.value).not.toBe(connected);
      expect(mocks.dispose).toHaveBeenCalledWith(connected.scopeId);
      const replacement = panel.session.value!;
      expect(panel.desktopSuspended.value).toBe(false);
      panel.newSession();
      await nextTick();
      expect(mocks.interrupt).toHaveBeenCalledWith(replacement.scopeId);
      const reconnected = panel.session.value!;
      expect(reconnected).not.toBe(replacement);
      expect(reconnected).not.toBe(previous);
      release();
      await nextTick();
      expect(mocks.dispose).toHaveBeenCalledWith(reconnected.scopeId);
    } finally {
      release();
      scope.stop();
    }
  });

  it("restores each nested target conversation and reports background tasks for its tab", async () => {
    mocks.terminalSessions.set("child-a", { paneId: "child-a", ownerId: "pane-a" });
    mocks.terminalSessions.set("child-b", { paneId: "child-b", ownerId: "pane-a" });
    mocks.activeTargets.set("pane-a", "child-a");
    const { scope, panel } = setup();
    const first = panel.session.value!;
    first.draft = "inspect the first target";
    (first as any).messages.push("first target history");
    mocks.busyScopes.add(first.scopeId);

    mocks.activeTargets.set("pane-a", "child-b");
    await nextTick();
    const second = panel.session.value!;
    expect(second).not.toBe(first);
    expect(second.draft).toBe("");
    expect(hasActiveAiTask("a")).toBe(true);
    expect(hasActiveAiTask("b")).toBe(false);

    panel.newSession();
    expect(mocks.interrupt).toHaveBeenCalledWith(second.scopeId);
    expect(mocks.interrupt).not.toHaveBeenCalledWith(first.scopeId);
    mocks.activeTargets.set("pane-a", "child-a");
    await nextTick();
    expect(panel.session.value).toBe(first);
    expect(first.draft).toBe("inspect the first target");
    expect((first as any).messages).toEqual(["first target history"]);
    expect(mocks.dispose).not.toHaveBeenCalledWith(first.scopeId);
    scope.stop();
  });

  it("keeps a pending nested target until registration and disposes only a closed target", async () => {
    mocks.activeTargets.set("pane-a", "child-a");
    const { scope, runtime, panel } = setup();
    const first = panel.session.value!;

    runtime.tabs.tabs.value = [...runtime.tabs.tabs.value];
    await nextTick();
    expect(panel.session.value).toBe(first);
    expect(mocks.dispose).not.toHaveBeenCalled();

    mocks.terminalSessions.set("child-a", { paneId: "child-a", ownerId: "pane-a" });
    mocks.terminalSessions.set("child-b", { paneId: "child-b", ownerId: "pane-a" });
    mocks.activeTargets.set("pane-a", "child-b");
    await nextTick();
    const second = panel.session.value!;
    mocks.busyScopes.add(first.scopeId);
    mocks.terminalSessions.delete("child-a");
    await nextTick();
    expect(mocks.dispose).toHaveBeenCalledWith(first.scopeId);
    expect(mocks.dispose).not.toHaveBeenCalledWith(second.scopeId);
    expect(panel.session.value).toBe(second);
    expect(hasActiveAiTask("a")).toBe(false);

    runtime.tabs.tabs.value = [{ id: "b", panes: [{ id: "pane-b" }] }];
    runtime.tabs.activeTabId.value = "b";
    runtime.tabs.activePaneId.value = "pane-b";
    await nextTick();
    expect(mocks.dispose).toHaveBeenCalledWith(second.scopeId);
    scope.stop();
  });

  it("disposes a conversation when its tab closes", async () => {
    const { scope, runtime, panel } = setup();
    const first = panel.session.value!;
    runtime.tabs.activeTabId.value = "b";
    await nextTick();
    const second = panel.session.value!;

    runtime.tabs.tabs.value = [{ id: "b", panes: [{ id: "pane-b" }] }];
    await nextTick();
    expect(mocks.dispose).toHaveBeenCalledWith(first.scopeId);
    expect(mocks.dispose).not.toHaveBeenCalledWith(second.scopeId);
    expect(panel.session.value).toBe(second);
    scope.stop();
  });

  it("recovers when an active tab is registered after its id changes", async () => {
    const { scope, runtime, panel } = setup();
    runtime.tabs.activeTabId.value = "pending";
    await nextTick();
    expect(panel.session.value).toBeNull();

    runtime.tabs.tabs.value = [...runtime.tabs.tabs.value, { id: "pending", panes: [] }];
    await nextTick();
    expect(panel.session.value).not.toBeNull();
    scope.stop();
  });

  it("clears conversations when AI is disabled or the login context changes", async () => {
    const { scope, runtime, panel } = setup();
    const first = panel.session.value!;
    runtime.tabs.activeTabId.value = "b";
    await nextTick();
    const second = panel.session.value!;

    runtime.userInfoStore.currentAccountId = "new-account";
    await nextTick();
    expect(mocks.dispose).toHaveBeenCalledWith(first.scopeId);
    expect(mocks.dispose).toHaveBeenCalledWith(second.scopeId);
    expect(panel.scopeId.value).not.toBe(second.scopeId);

    for (const key of ["currentSite", "orgId"] as const) {
      const previous = panel.scopeId.value;
      runtime.userInfoStore[key] = `new-${key}`;
      await nextTick();
      expect(mocks.dispose).toHaveBeenCalledWith(previous);
      expect(panel.scopeId.value).not.toBe(previous);
    }
    setWorkspaceAiEnabled(false);
    await nextTick();
    panel.newSession();
    expect(mocks.sessions.size).toBe(0);
    setWorkspaceAiEnabled(true);
    await nextTick();
    expect(panel.session.value).not.toBeNull();
    runtime.userInfoStore.loggedIn = false;
    await nextTick();
    expect(panel.session.value).toBeNull();
    panel.newSession();
    expect(mocks.sessions.size).toBe(0);
    scope.stop();
  });

  it("explicitly replaces only the active tab conversation", async () => {
    const { scope, runtime, panel } = setup();
    const previous = panel.session.value!;
    previous.draft = "old draft";
    panel.newSession();
    expect(mocks.interrupt).toHaveBeenCalledWith(previous.scopeId);
    expect(mocks.dispose).toHaveBeenCalledWith(previous.scopeId);
    expect(panel.scopeId.value).not.toBe(previous.scopeId);
    expect(panel.session.value?.draft).toBe("");

    const replacement = panel.session.value;
    runtime.tabs.activeTabId.value = "b";
    await nextTick();
    const other = panel.session.value;
    expect(other).not.toBe(replacement);
    runtime.tabs.activeTabId.value = "a";
    await nextTick();
    expect(panel.session.value).toBe(replacement);
    scope.stop();
  });

  it.each(["pending", "completed"])("keeps the %s connection task accessible on the first desktop", async (status) => {
    const { scope, runtime, panel } = setup();
    const identity = shallowRef({});
    const release = registerLionWorkspaceSession("rdp", {
      computerUse: { getSessionId: () => "session", getConnectionIdentity: () => identity.value }
    } as unknown as LionWorkspaceSessionController);
    try {
      runtime.tabs.tabs.value = [];
      runtime.tabs.activeTabId.value = "";
      await nextTick();
      const original = panel.session.value!;
      const confirmLogin = () =>
        original.chat.messages.value.push({
          id: "result",
          role: "assistant",
          parts: [{ type: "text", text: "login confirmed" }]
        });
      if (status === "pending") mocks.busyScopes.add(original.scopeId);
      else confirmLogin();
      const pane = { id: "rdp", status: "connecting", orgId: "org" };
      runtime.tabs.tabs.value = [{ id: "remote", panes: [pane] }];
      runtime.tabs.activeTabId.value = "remote";
      runtime.tabs.activePaneId.value = pane.id;
      await nextTick();
      if (status === "completed") {
        runtime.tabs.tabs.value = [...runtime.tabs.tabs.value, { id: "other", panes: [] }];
        runtime.tabs.activeTabId.value = "other";
        await nextTick();
      }
      pane.status = "connected";
      runtime.tabs.tabs.value = [...runtime.tabs.tabs.value];
      runtime.tabs.activeTabId.value = "remote";
      await nextTick();
      if (status === "pending") {
        expect(panel.session.value).toBe(original);
        expect(panel.conversation.value).toBe("workspace");
      } else expect(panel.conversation.value).toBe("desktop");
      panel.switchConversation("desktop");
      const desktop = panel.session.value!;
      expect(desktop).not.toBe(original);
      expect(panel.conversation.value).toBe("desktop");
      if (mocks.busyScopes.delete(original.scopeId)) confirmLogin();
      panel.switchConversation("workspace");
      expect(panel.scopeId.value).toBe(original.scopeId);
      expect(panel.session.value?.chat.messages.value[0]?.parts).toEqual([{ type: "text", text: "login confirmed" }]);
      expect(mocks.interrupt).not.toHaveBeenCalled();
      identity.value = {};
      await nextTick();
      panel.switchConversation("workspace");
      expect(panel.session.value).not.toBe(original);
      expect(panel.conversation.value).toBe("");
      expect(mocks.dispose).toHaveBeenCalledWith(desktop.scopeId);
      runtime.tabs.tabs.value = [];
      await nextTick();
      expect(mocks.dispose).toHaveBeenCalledWith(original.scopeId);
    } finally {
      release();
      scope.stop();
    }
  });

  it("moves a pre-tab conversation to the first opened tab", async () => {
    const { scope, runtime, panel } = setup();
    runtime.tabs.tabs.value = [];
    runtime.tabs.activeTabId.value = "";
    await nextTick();
    const preTab = panel.session.value!;

    runtime.tabs.tabs.value = [{ id: "new", panes: [] }];
    runtime.tabs.activeTabId.value = "new";
    await nextTick();
    expect(panel.session.value).toBe(preTab);
    expect(preTab.tabId).toBe("new");

    runtime.tabs.activeTabId.value = "";
    runtime.tabs.tabs.value = [];
    await nextTick();
    expect(mocks.dispose).toHaveBeenCalledWith(preTab.scopeId);
    scope.stop();
  });
});
