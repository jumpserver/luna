import type { AgentMcpManifest } from "#koko/composables/agent/types";
import type { AgentSessionOptions } from "#koko/composables/agent/useAgentSession";
import type { LionWorkspaceSessionController } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import { afterEach, expect, it, vi } from "vitest";
import { computed, shallowRef } from "vue";
import { registerLionWorkspaceSession } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import {
  disposeWorkspaceAssistantSession,
  ensureWorkspaceAssistantSession,
  interruptWorkspaceAssistant,
  isWorkspaceDesktopInterrupted,
  submitWorkspaceAssistantPrompt
} from "./useWorkspaceAssistantSession";
import { desktopConversationKey, desktopTarget } from "./workspaceDesktopTools";

const mocks = vi.hoisted(() => ({
  createAgent: vi.fn(),
  upload: vi.fn()
}));
vi.mock("#koko/composables/agent/useAgentSession", () => ({ useAgentSession: mocks.createAgent }));
vi.mock("#koko/composables/agent/agentClient", async (original) => ({
  ...(await original<typeof import("#koko/composables/agent/agentClient")>()),
  uploadDesktopScreen: mocks.upload
}));
vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: () => ({ currentUser: null }) }));

const scopeId = "desktop-test";
const cleanups: Array<() => void> = [];
afterEach(() => {
  disposeWorkspaceAssistantSession(scopeId);
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.clearAllMocks();
});

function surface(id: string) {
  const identity = shallowRef({});
  const revision = shallowRef(0);
  const unlock = vi.fn();
  const frame = { frameId: id, image: new Blob(["test"], { type: "image/png" }), width: 640, height: 480 };
  const controller = {
    getSessionId: () => `lion-session-${id}`,
    getConnectionIdentity: () => identity.value,
    getSessionRevision: vi.fn(() => 0),
    getInputRevision: () => revision.value,
    getLastInterruption: () => "pointer",
    lockInput: vi.fn((_onTakeOver: () => void): (() => void) | null => unlock),
    capture: vi.fn().mockResolvedValue(frame),
    act: vi.fn().mockResolvedValue({ ...frame, frameId: `${id}-after` })
  };
  cleanups.push(
    registerLionWorkspaceSession(id, { computerUse: controller } as unknown as LionWorkspaceSessionController)
  );
  return { id, controller, identity, revision, frame, unlock };
}

async function run(target = "auto") {
  const first = surface("one");
  const second = surface("two");
  const panes = [first, second].map(({ id }) => ({ id, status: "connected", assetName: `host ${id}`, orgId: "org" }));
  const tab = { id: "tab", panes };
  const activePaneId = shallowRef(first.id);
  const runtime = {
    userInfoStore: {
      currentUser: { org: { id: "org" } },
      currentSite: "site",
      currentAccountId: "user",
      loggedIn: true
    },
    tabs: { tabs: shallowRef([tab]), activePaneId, getTabById: (id: string) => (id === tab.id ? tab : null) },
    automation: {
      snapshot: shallowRef({ revision: 7, candidates: [] }),
      uiRevision: shallowRef(7),
      clearAssetSelectionRequest() {}
    }
  };
  let opts!: AgentSessionOptions;
  let manifest!: AgentMcpManifest;
  const state = {
    agentSessionId: "panel",
    activeRunId: "run",
    available: true,
    registrationIds: {} as Record<string, string>
  };
  const resolveApproval = vi.fn();
  const received = vi.fn(async (frame: unknown) => {
    const result = opts.relay.consumeKokoFrame(frame);
    result?.complete(true);
    return result?.payload;
  });
  mocks.createAgent.mockImplementation((options: AgentSessionOptions) => {
    opts = options;
    return {
      state,
      actions: {
        attachManifest: async (value: AgentMcpManifest) => {
          manifest = value;
          state.registrationIds = Object.fromEntries(value.tools.map((tool) => [tool.name, `reg-${tool.name}`]));
          options.onAvailability(true);
        },
        updateContext: vi.fn(),
        cancel: vi.fn().mockResolvedValue(undefined),
        sendMessage: async (message: { id: string }) => {
          options.beforeSendMessage?.(message.id);
          expect(
            options.shouldHandleEvent?.({
              type: "run.started",
              seq: 1,
              run_id: state.activeRunId,
              message_id: message.id
            })
          ).toBe(true);
          options.onMessage({
            id: "started",
            role: "assistant",
            metadata: { agentEventType: "run.started", agentRunId: state.activeRunId },
            parts: [{ type: "data-progress", data: { state: "running" } }]
          });
        },
        receiveKokoFrame: received,
        resolveApproval,
        dispose: vi.fn()
      }
    };
  });
  const session = ensureWorkspaceAssistantSession(
    scopeId,
    runtime as unknown as Parameters<typeof ensureWorkspaceAssistantSession>[1],
    tab.id
  );
  session.target = target;
  mocks.upload.mockResolvedValue("screen-ref");
  await submitWorkspaceAssistantPrompt("Inspect the open desktop", scopeId);
  let seq = 0;
  async function call(name: string, args: Record<string, unknown>, runId = state.activeRunId) {
    const index = ++seq;
    opts.relay.forwardAgentEvent({
      seq: index,
      type: "tool.call",
      tool_call_id: `call-${index}`,
      run_id: runId,
      payload: {
        id: `rpc-${index}`,
        registration_id: state.registrationIds[name],
        invocation_id: `invoke-${index}`,
        revision: manifest.revision,
        tool_name: name,
        arguments: args
      }
    });
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(index));
    return await received.mock.results[index - 1]!.value;
  }
  async function finishRun(outcome = "completed") {
    opts.onMessage({
      id: "finished",
      role: "assistant",
      metadata: { agentEventType: `run.${outcome}`, agentRunId: state.activeRunId },
      parts: [{ type: "data-progress", data: { state: outcome } }]
    });
    await vi.waitFor(() => expect(session.chat.status.value).toBe("ready"));
  }
  return {
    call,
    first,
    second,
    panes,
    activePaneId,
    state,
    session,
    runtime,
    finishRun,
    beforeSend: opts.beforeSendMessage!,
    accept: opts.shouldHandleEvent,
    present: opts.onMessage,
    resolveApproval
  };
}

it("leaves the desktop usable throughout a non-desktop request in automatic mode", async () => {
  const { call, first, finishRun } = await run();
  first.revision.value++;
  expect(isWorkspaceDesktopInterrupted(scopeId)).toBe(false);
  expect(await call("list_terminal_targets", {})).toMatchObject({ status: "success" });
  await finishRun();
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(first.unlock).not.toHaveBeenCalled();
});

it("pins approval to the submitted desktop and never applies it to a different connection or workspace target", async () => {
  const { session, first, panes, state, finishRun } = await run();
  await finishRun();
  const key = desktopConversationKey(desktopTarget(panes[0] as Parameters<typeof desktopTarget>[0], "org"));
  session.desktopApproval = { key, mode: "never" };
  const send = vi.spyOn(session.agent.actions, "sendMessage");
  state.activeRunId = "desktop-run";
  const pending = submitWorkspaceAssistantPrompt("operate", scopeId);
  session.desktopApproval.mode = "always";
  await pending;
  expect(send.mock.calls[0]![0].metadata).toMatchObject({ desktop_approval_mode: "never" });
  await finishRun();
  session.target = "workspace";
  state.activeRunId = "workspace-run";
  await submitWorkspaceAssistantPrompt("search", scopeId);
  expect(send.mock.calls[1]![0].metadata).not.toHaveProperty("desktop_approval_mode");
  await finishRun();
  session.target = "auto";
  first.identity.value = {};
  state.activeRunId = "reconnected";
  await submitWorkspaceAssistantPrompt("inspect", scopeId);
  expect(send.mock.calls[2]![0].metadata).not.toHaveProperty("desktop_approval_mode");
});

it("locks only the original surface on first read and holds it across actions and focus changes", async () => {
  const { call, first, second, activePaneId, session, finishRun } = await run();
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(session.runContext?.desktop_target).toEqual({
    pane_id: "one",
    session_id: "lion-session-one",
    label: "host one"
  });
  activePaneId.value = second.id;
  first.revision.value++;
  expect(await call("desktop_read_screen", {})).toMatchObject({
    status: "success",
    result: { frame_id: "one", frame_ref: "screen-ref", width: 640, height: 480 }
  });
  expect(mocks.upload).toHaveBeenCalledWith(
    { site: "site", accountId: "user", organizationId: "org", panelId: "panel", runId: "run", toolCallId: "call-1" },
    first.frame.image,
    expect.any(AbortSignal),
    expect.any(Function)
  );
  const action = { kind: "click", x: 100, y: 200 };
  expect(await call("desktop_act", { frame_id: "one", action })).toMatchObject({
    status: "success",
    result: { frame_id: "one-after", frame_ref: "screen-ref" }
  });
  expect(first.controller.act).toHaveBeenCalledWith("one", action, expect.any(AbortSignal));
  expect(first.controller.lockInput).toHaveBeenCalledBefore(first.controller.capture);
  expect(first.controller.lockInput).toHaveBeenCalledOnce();
  expect(second.controller.lockInput).not.toHaveBeenCalled();
  expect(second.controller.capture).not.toHaveBeenCalled();
  expect(second.controller.act).not.toHaveBeenCalled();
  expect(first.unlock).not.toHaveBeenCalled();
  await finishRun();
  expect(first.unlock).toHaveBeenCalledOnce();
});

it("does not capture or release another request's desktop lock", async () => {
  const { call, first, finishRun } = await run();
  first.controller.lockInput.mockReturnValueOnce(null);
  expect(await call("desktop_read_screen", {})).toMatchObject({
    status: "error",
    error: { message: expect.stringMatching(/another request/i) }
  });
  await finishRun();
  expect(first.controller.capture).not.toHaveBeenCalled();
  expect(first.unlock).not.toHaveBeenCalled();
});

it("releases the lock if the run fails after its first capture", async () => {
  const { call, first, finishRun } = await run();
  await call("desktop_read_screen", {});
  await finishRun("failed");
  expect(first.unlock).toHaveBeenCalledOnce();
});

it("cancels the owning run on explicit takeover during the first screen read", async () => {
  const { first, session, call } = await run();
  const pending = Promise.withResolvers<typeof first.frame>();
  first.controller.capture.mockReturnValueOnce(pending.promise);
  const read = call("desktop_read_screen", {});
  await vi.waitFor(() => expect(first.controller.capture).toHaveBeenCalledOnce());
  first.controller.lockInput.mock.calls[0]![0]();
  pending.resolve(first.frame);
  await read;
  expect(session.agent.actions.cancel).toHaveBeenCalledOnce();
  expect(session.taskActive).toBe(false);
  expect(first.unlock).toHaveBeenCalledOnce();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
  expect(first.controller.capture).toHaveBeenCalledOnce();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it.each(["success", "failure"])(
  "ignores a late context %s after cancellation and immediate resubmission",
  async (outcome) => {
    const { first, session, finishRun, state } = await run();
    await finishRun();
    state.activeRunId = "";
    const pending = Promise.withResolvers<void>();
    const update = vi.mocked(session.agent.actions.updateContext).mockClear().mockReturnValueOnce(pending.promise);
    const send = vi.spyOn(session.agent.actions, "sendMessage");
    const old = submitWorkspaceAssistantPrompt("old", scopeId);
    interruptWorkspaceAssistant(scopeId);
    const next = submitWorkspaceAssistantPrompt("new", scopeId);
    const concurrentUpdates = update.mock.calls.length;
    state.activeRunId = "next";
    if (outcome === "failure") pending.reject(new Error("old failure"));
    else pending.resolve();
    await Promise.all([old, next]);
    expect(concurrentUpdates).toBe(1);
    expect(send.mock.calls.map(([message]) => message.parts)).toEqual([[{ type: "text", text: "new" }]]);
    expect(first.controller.lockInput).not.toHaveBeenCalled();
    expect(first.unlock).not.toHaveBeenCalled();
    expect(session.errorText).toBe("");
  }
);

it("ignores old run events before and after a replacement run starts", async () => {
  const { first, session, state, call, present, accept } = await run();
  await call("desktop_read_screen", {});
  first.controller.lockInput.mock.calls[0]![0]();
  await vi.waitFor(() => expect(session.chat.status.value).toBe("ready"));
  const pending = Promise.withResolvers<void>();
  const update = vi.mocked(session.agent.actions.updateContext).mockClear().mockReturnValueOnce(pending.promise);
  const next = submitWorkspaceAssistantPrompt("new", scopeId);
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(accept?.({ type: "run.queued", seq: 98, run_id: "run", message_id: "old" })).toBe(false);
  expect(accept?.({ type: "run.started", seq: 99, run_id: "run" })).toBe(false);
  const lateCancel = () =>
    present({
      id: "late",
      role: "assistant",
      metadata: { agentEventType: "run.cancelled", agentRunId: "run" },
      parts: [{ type: "data-progress", data: { state: "cancelled" } }]
    });
  lateCancel();
  state.activeRunId = "new-run";
  pending.resolve();
  await next;
  const latest = session.chat.messages.value.at(-1)!.id;
  present({
    id: "receipt",
    role: "assistant",
    metadata: { agentEventType: "tool.cancel", agentRunId: "run" },
    parts: [{ type: "data-agent-tool", data: { toolCallId: "old-call", status: "cancelled" } }]
  });
  lateCancel();
  expect(session.chat.messages.value.some((message) => message.id === "receipt")).toBe(true);
  expect(session.chat.messages.value.at(-1)!.id).toBe(latest);
  expect(accept?.({ type: "run.started", seq: 100, run_id: "run", message_id: "old" })).toBe(false);
  expect(session.taskActive).toBe(true);
  expect(first.unlock).toHaveBeenCalledOnce();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
});

it.each(["context", "send"])("uses the recovered panel for the first screen read after a %s retry", async (phase) => {
  const { session, finishRun, state, first, call, beforeSend } = await run();
  await finishRun();
  state.activeRunId = "next-run";
  const recover = async () => {
    first.revision.value++;
    state.agentSessionId = "recovered";
    state.registrationIds = { desktop_read_screen: "read-2", desktop_act: "act-2" };
  };
  if (phase === "context") vi.mocked(session.agent.actions.updateContext).mockImplementationOnce(recover);
  else {
    const send = session.agent.actions.sendMessage;
    vi.spyOn(session.agent.actions, "sendMessage").mockImplementationOnce(async (message) => {
      beforeSend(message.id);
      await recover();
      await send(message);
    });
  }
  await submitWorkspaceAssistantPrompt("read", scopeId);
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
  expect(mocks.upload.mock.calls[0]![0]).toMatchObject({ panelId: "recovered", runId: "next-run" });
});

it("blocks a recovered panel retry after cancellation without reporting a send error", async () => {
  const { session, finishRun, state, first, beforeSend } = await run();
  await finishRun();
  const sent = vi.fn();
  vi.spyOn(session.agent.actions, "sendMessage").mockImplementationOnce(async (message) => {
    beforeSend(message.id);
    interruptWorkspaceAssistant(scopeId);
    state.agentSessionId = "recovered";
    beforeSend(message.id);
    sent();
  });
  await submitWorkspaceAssistantPrompt("read", scopeId);
  await vi.waitFor(() => expect(session.chat.status.value).toBe("ready"));
  expect(sent).not.toHaveBeenCalled();
  expect(session.errorCode).toBe("");
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(first.unlock).not.toHaveBeenCalled();
});

it("releases a busy desktop on conversation disposal", async () => {
  const { first, call } = await run();
  await call("desktop_read_screen", {});
  disposeWorkspaceAssistantSession(scopeId);
  expect(first.unlock).toHaveBeenCalledOnce();
});

it("rejects previous runs and same-pane reconnections, even when Lion reuses its session id", async () => {
  const { call, first, panes } = await run();
  expect(await call("desktop_read_screen", {}, "other")).toMatchObject({ status: "error" });
  const pane = panes[0] as Parameters<typeof desktopTarget>[0];
  const oldKey = desktopConversationKey(desktopTarget(pane, "org"));
  first.identity.value = {};
  expect(desktopConversationKey(desktopTarget(pane, "org"))).not.toBe(oldKey);
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(first.controller.capture).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("keeps workspace-only requests from reading an open desktop", async () => {
  const { call, session, first } = await run("workspace");
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(session.runContext?.desktop_target).toBeUndefined();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
  expect(first.controller.capture).not.toHaveBeenCalled();
});

it("drops a frame when its connection changes during capture and reports completed input if its upload fails", async () => {
  const { call, first } = await run();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
  mocks.upload.mockRejectedValueOnce(new Error("Screen upload failed"));
  expect(await call("desktop_act", { frame_id: "one", action: { kind: "key", keys: ["Enter"] } })).toMatchObject({
    status: "error",
    error: { message: expect.stringMatching(/action was sent.*read the screen/i) }
  });
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
  expect(await call("desktop_act", { frame_id: "one", action: { kind: "key", keys: ["Enter"] } })).toMatchObject({
    status: "error",
    error: { message: expect.stringMatching(/new user request/) }
  });
  expect(first.controller.act).toHaveBeenCalledTimes(1);
  first.controller.capture.mockImplementation(async () => {
    first.identity.value = {};
    return first.frame;
  });
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
  expect(mocks.upload).toHaveBeenCalledTimes(3);
});

it("requires a frame received in this run and retires it after one action", async () => {
  const { call, first } = await run();
  const args = { frame_id: "one", action: { kind: "key", keys: ["Enter"] } };
  expect(await call("desktop_act", args)).toMatchObject({
    status: "error",
    error: { message: expect.stringMatching(/frame_id/) }
  });
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
  expect(await call("desktop_act", args)).toMatchObject({ status: "success" });
  expect(await call("desktop_act", args)).toMatchObject({ status: "error" });
  expect(first.controller.act).toHaveBeenCalledTimes(1);
});

it("stops after a takeover during input without asking for a second screen read", async () => {
  const { call, first } = await run();
  await call("desktop_read_screen", {});
  first.controller.act.mockImplementationOnce(async () => {
    first.revision.value++;
    return first.frame;
  });
  expect(await call("desktop_act", { frame_id: "one", action: { kind: "key", keys: ["Enter"] } })).toMatchObject({
    status: "error",
    error: {
      message: expect.stringMatching(/Stop all desktop tools/),
      data: { code: "desktop_interrupted", reason: "pointer", outcomeUnknown: true }
    }
  });
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it("stops every remaining desktop action and read after manual takeover without rotating the conversation", async () => {
  const { call, first, panes, finishRun, state } = await run();
  const interrupted = computed(() => isWorkspaceDesktopInterrupted(scopeId));
  expect(interrupted.value).toBe(false);
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
  const pane = panes[0] as Parameters<typeof desktopTarget>[0];
  const key = desktopConversationKey(desktopTarget(pane, "org"));
  expect(interrupted.value).toBe(false);
  first.revision.value++;
  expect(interrupted.value).toBe(true);
  expect(desktopConversationKey(desktopTarget(pane, "org"))).toBe(key);
  expect(await call("desktop_act", { frame_id: "one", action: { kind: "click", x: 1, y: 1 } })).toMatchObject({
    status: "error",
    error: {
      message: expect.stringMatching(/new user request/),
      data: { code: "desktop_interrupted", reason: "pointer" }
    }
  });
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
  expect(first.controller.act).not.toHaveBeenCalled();
  expect(first.controller.capture).toHaveBeenCalledTimes(1);
  await finishRun();
  state.activeRunId = "new-run";
  await submitWorkspaceAssistantPrompt("Read the screen again", scopeId);
  expect(isWorkspaceDesktopInterrupted(scopeId)).toBe(false);
  expect(await call("desktop_read_screen", {})).toMatchObject({ status: "success" });
});

it.each(["site", "org", "registration", "panel", "run", "session"] as const)(
  "rejects a changed %s binding before capture",
  async (change) => {
    const { call, first, runtime, state } = await run();
    if (change === "site") runtime.userInfoStore.currentSite = "another";
    if (change === "org") runtime.userInfoStore.currentUser.org.id = "new-org";
    if (change === "panel") state.agentSessionId = "new-panel";
    if (change === "run") state.activeRunId = "new-run";
    if (change === "session") first.controller.getSessionRevision.mockReturnValue(1);
    if (change === "registration") state.registrationIds = { desktop_read_screen: "replaced" };
    expect(await call("desktop_read_screen", {})).toMatchObject({ status: "error" });
    expect(first.controller.lockInput).not.toHaveBeenCalled();
    expect(first.controller.capture).not.toHaveBeenCalled();
  }
);

it("shows desktop approvals against their original target and leaves the decision with the user", async () => {
  const { present, session, first, resolveApproval } = await run();
  const approval = {
    id: "approval",
    tool: "desktop_act",
    runId: "run",
    resolved: false,
    desktopLabel: "",
    arguments: { frame_id: "one", action: { kind: "click", x: 10, y: 20 } }
  };
  present({ id: "approval-requested", role: "assistant", parts: [{ type: "data-approval", data: approval }] });
  expect(session.runtimeState).toBe("waiting_approval");
  expect(approval.desktopLabel).toBe("host one");
  expect(first.controller.lockInput).not.toHaveBeenCalled();
  expect(resolveApproval).not.toHaveBeenCalled();
  present({
    id: "approval-resolved",
    role: "assistant",
    parts: [{ type: "data-approval", data: { ...approval, resolved: true } }]
  });
  expect(session.runtimeState).toBe("running");
});
