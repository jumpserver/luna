import type { WorkspaceAssistantChatMessage } from "~/composables/useWorkspaceAssistantSession";
import type { WorkspaceTerminalTarget, WorkspaceTerminalTask } from "~/composables/useWorkspaceTerminalTasks";
import ts from "typescript";
import { afterEach, expect, it } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import type { AgentModelRetry } from "#koko/composables/agent/useAgentSession";
import * as terminal from "#koko/composables/terminal/useTerminalAiSessions";
import { workspaceAssistantRunErrorText } from "~/composables/useWorkspaceAssistantSession";
import { resolveWorkspaceTerminalTarget, workspaceTerminalTaskSummary } from "~/composables/useWorkspaceTerminalTasks";
import { terminalAiPanelDomain } from "./ai/domains/terminal/adapter";
import source from "./WorkspaceAssistantPanel.vue?raw";
import timelineSource from "./workspace/WorkspaceAssistantTimeline.vue?raw";
import retrySource from "./workspace/WorkspaceModelRetry.vue?raw";

function compile(content: string) {
  const { descriptor } = parse(content);
  const script = compileScript(descriptor, { id: "workspace-terminal-policy", inlineTemplate: true });
  return ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
  }).outputText;
}
const panelScript = compile(source);
const timelineScript = compile(timelineSource);
const retryScript = compile(retrySource);
const cleanups: Array<() => void> = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup())
);

function mountPanel() {
  const first = terminal.registerKokoTerminalAiSession("mode-first", { readyState: WebSocket.OPEN } as WebSocket, "1")!;
  const second = terminal.registerKokoTerminalAiSession(
    "mode-second",
    { readyState: WebSocket.OPEN } as WebSocket,
    "2"
  )!;
  cleanups.push(() => {
    terminal.unregisterKokoTerminalAiSession(first.paneId);
    terminal.unregisterKokoTerminalAiSession(second.paneId);
  });
  first.backgroundExec = true;
  second.backgroundExec = true;
  const targets = Vue.shallowRef<WorkspaceTerminalTarget[]>(
    [first, second].map((session) => ({
      target_id: session.paneId,
      pane_id: session.paneId,
      session_id: session.paneId,
      label: session.paneId,
      asset_name: session.paneId,
      address: "",
      account: "root",
      protocol: "ssh",
      available: true,
      busy: false
    }))
  );
  const activePaneId = Vue.shallowRef(first.paneId);
  const messages = Vue.shallowRef<WorkspaceAssistantChatMessage[]>([]);
  const assistant = Vue.shallowRef(
    Vue.shallowReactive({
      draft: "",
      target: "auto",
      enabled: true,
      agent: { state: Vue.shallowReactive<{ modelRetry?: AgentModelRetry }>({}) },
      terminalTasks: Vue.shallowReactive<WorkspaceTerminalTask[]>([]),
      taskActive: false,
      errorText: "",
      runError: undefined as { code: string; message: string } | undefined,
      runContext: null as { default_terminal_target: WorkspaceTerminalTarget | null } | null
    })
  );
  const pendingTerminalPrompt = Vue.shallowRef<{
    id: string;
    paneId: string;
    resourceId: string;
    agentId: string;
    loginContext: string;
    text: string;
    draftOnly: boolean;
  } | null>(null);
  const globals = {
    computed: Vue.computed,
    reactive: Vue.reactive,
    watch: Vue.watch,
    useTemplateRef: Vue.useTemplateRef,
    useI18n: () => ({
      t: (key: string, values?: Record<string, number>) =>
        values?.attempt ? `${key} ${values.attempt}/${values.total} ${values.status || ""}`.trim() : key
    }),
    useWorkspaceTabs: () => ({ activePaneId, activeTab: Vue.shallowRef(null) }),
    useAiPanel: () => ({
      pendingTerminalPrompt,
      takeTerminalPrompt: () => {
        pendingTerminalPrompt.value = null;
      }
    })
  };
  const services = {
    ...terminal,
    localCodexSettings: Vue.shallowRef({ enabled: false }),
    terminalAiPanelDomain,
    resolveWorkspaceTerminalTarget,
    useWorkspaceAssistantRuntime: () => ({
      userInfoStore: { currentSite: "site", currentAccountId: "user", orgId: "org" }
    }),
    useWorkspaceAssistantPanelSession: () => ({ session: assistant, scopeId: Vue.shallowRef("scope") }),
    isWorkspaceAssistantBusy: () => false,
    workspaceAssistantMessages: () => messages.value,
    workspaceAssistantRunErrorText,
    workspaceTerminalTaskSummary,
    useAiTimelineScroll: () => {},
    workspaceAssistantTerminalTargets: () => targets.value,
    useAiConnectionNotice: () => ({
      noticeKey: Vue.shallowRef(""),
      statusKey: Vue.shallowRef(""),
      blocked: Vue.shallowRef(false)
    })
  };
  let composer!: {
    executionMode: string;
    modeOptions: Array<{ value: string; disabled?: boolean }>;
    showPolicy: boolean;
    contextItems: Array<{ label: string }>;
  };
  let updateMode!: (value: string) => void;
  const composerComponent = Vue.defineComponent({
    props: ["executionMode", "modeOptions", "showPolicy", "contextItems"],
    emits: ["updateExecutionMode"],
    setup(props, { emit }) {
      composer = props as typeof composer;
      updateMode = (value) => emit("updateExecutionMode", value);
      return () => null;
    }
  });
  const emptyComponent = { render: () => null };
  const components: Record<string, Vue.Component> = { "AiComposer.vue": composerComponent };
  const load = (outputText: string) =>
    new Function("require", ...Object.keys(globals), `const exports = {};\n${outputText}\nreturn exports.default;`)(
      (name: string) => {
        if (name === "vue") return Vue;
        if (name.endsWith(".vue"))
          return { __esModule: true, default: components[name.split("/").at(-1)!] || emptyComponent };
        return services;
      },
      ...Object.values(globals)
    );
  components["WorkspaceModelRetry.vue"] = load(retryScript);
  components["WorkspaceAssistantTimeline.vue"] = load(timelineScript);
  const component = load(panelScript);
  const labels: string[] = [];
  const alerts: Array<{ title: string; description?: string; color: string }> = [];
  const renderer = Vue.createRenderer({
    insert() {},
    remove() {},
    patchProp() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText(_element, text) {
      labels.push(text);
    },
    parentNode: () => null,
    nextSibling: () => null
  });
  const app = renderer.createApp(component);
  for (const name of ["UButton", "UIcon", "UTooltip", "USelect", "UEmpty"]) app.component(name, emptyComponent);
  app.component(
    "UAlert",
    Vue.defineComponent({
      props: ["title", "description", "color"],
      setup(props) {
        alerts.push(props as (typeof alerts)[number]);
        return () => null;
      }
    })
  );
  cleanups.push(() => app.unmount());
  app.mount({});
  return {
    first,
    second,
    targets,
    activePaneId,
    assistant,
    composer,
    updateMode,
    pendingTerminalPrompt,
    messages,
    labels,
    alerts
  };
}

it("replaces the loading row with the current retry count without adding error alerts", async () => {
  const { assistant, alerts, labels } = mountPanel();
  assistant.value.taskActive = true;
  const state = assistant.value.agent.state;
  state.modelRetry = { code: "model_unavailable", attempt: 1, maxRetries: 5, httpStatus: 502 };
  await Vue.nextTick();
  expect(labels).toContain("RightPanel.AIModelRetryingHttp 1/5 502");
  state.modelRetry = { code: "model_timeout", attempt: 5, maxRetries: 5 };
  await Vue.nextTick();
  expect(labels).toContain("RightPanel.AIModelRetrying 5/5");
  expect(alerts).toHaveLength(0);
});

it("localizes model errors while preserving other public failure details", () => {
  const t = (key: string) => key;
  expect(workspaceAssistantRunErrorText({ code: "model_output_limit_exceeded", message: "partial" }, t)).toBe(
    "RightPanel.AIModelOutputLimitExceeded"
  );
  expect(workspaceAssistantRunErrorText({ code: "model_future", message: "provider diagnostic" }, t)).toBe(
    "RightPanel.LunaAiRunFailed"
  );
  expect(workspaceAssistantRunErrorText({ code: "storage_capacity_exceeded", message: "Disk full" }, t)).toBe(
    "Disk full"
  );
});

it("keeps model errors in their own turn and still shows a later footer error", async () => {
  const { assistant, first, targets, messages, alerts, labels } = mountPanel();
  const failure = { code: "model_invalid_request", message: "provider diagnostic" };
  assistant.value.runError = failure;
  assistant.value.terminalTasks.push({
    id: "task",
    target: targets.value[0]!,
    session: first,
    status: "completed",
    active: false,
    error: "",
    prompt: "Inspect",
    messages: [{ id: "result", role: "assistant", parts: [{ type: "text", text: "Done" }] }]
  });
  messages.value = [
    { id: "prompt", role: "user", parts: [{ type: "text", text: "Inspect" }] },
    {
      id: "reply",
      role: "assistant",
      parts: [
        { type: "data-terminal-task", data: { taskId: "task" } },
        { type: "data-error", data: failure }
      ]
    }
  ];
  await Vue.nextTick();
  expect(alerts).toMatchObject([
    {
      color: "warning",
      title: "RightPanel.LunaAiTerminalResultRetained",
      description: "RightPanel.AIModelInvalidRequest"
    }
  ]);
  expect(labels).not.toContain(failure.message);
  const next = { code: "model_unavailable", message: "provider diagnostic" };
  assistant.value.runError = next;
  messages.value = [
    ...messages.value,
    { id: "next", role: "user", parts: [{ type: "text", text: "Next" }] },
    { id: "failed", role: "assistant", parts: [{ type: "data-error", data: next }] }
  ];
  assistant.value.errorText = "Target changed";
  await Vue.nextTick();
  expect(alerts.at(-1)).toMatchObject({ color: "error", title: "RightPanel.AIModelUnavailable" });
  expect(labels).toContain("Target changed");
});

it("binds execution options and updates to the selected terminal session", async () => {
  const panel = mountPanel();
  expect(panel.composer.modeOptions.map((option) => option.value)).toEqual(["auto", "pty", "background"]);
  panel.updateMode("pty");
  await Vue.nextTick();
  expect(panel.first.executionMode).toBe("pty");
  expect(panel.second.executionMode).toBe("auto");
  expect(panel.composer.executionMode).toBe("pty");

  panel.assistant.value.target = panel.second.paneId;
  await Vue.nextTick();
  expect(panel.composer.executionMode).toBe("auto");
  panel.updateMode("background");
  await Vue.nextTick();
  expect(panel.first.executionMode).toBe("pty");
  expect(panel.second.executionMode).toBe("background");

  panel.assistant.value.target = "auto";
  panel.activePaneId.value = panel.second.paneId;
  await Vue.nextTick();
  expect(panel.composer.executionMode).toBe("background");
  panel.assistant.value.target = "workspace";
  await Vue.nextTick();
  expect(panel.composer.showPolicy).toBe(false);
  expect(panel.composer.modeOptions).toEqual([]);
  panel.updateMode("pty");
  expect(panel.second.executionMode).toBe("background");
});

it.each(["pty", "background"])("keeps unsupported %s execution disabled", async (mode) => {
  const panel = mountPanel();
  panel.first.ptyExec = false;
  panel.first.backgroundExec = false;
  await Vue.nextTick();
  expect(panel.composer.modeOptions.find((option) => option.value === mode)?.disabled).toBe(true);
  panel.updateMode(mode);
  expect(panel.first.executionMode).toBe("auto");
});

it.each(["running", "waiting_approval"] as const)(
  "keeps the %s task terminal bound across focus changes",
  async (status) => {
    const panel = mountPanel();
    panel.first.executionMode = "pty";
    panel.first.backgroundExec = false;
    panel.second.executionMode = "background";
    const task = Vue.shallowReactive<WorkspaceTerminalTask>({
      id: "task-1",
      prompt: "Inspect the terminal",
      target: panel.targets.value[0]!,
      session: panel.first,
      messages: [],
      status,
      error: "",
      active: true
    });
    panel.assistant.value.terminalTasks.push(task);
    panel.activePaneId.value = panel.second.paneId;
    await Vue.nextTick();

    expect(panel.composer.contextItems[0]?.label).toBe(`@${panel.first.paneId}`);
    expect(panel.composer.executionMode).toBe("pty");
    expect(panel.composer.modeOptions.find((option) => option.value === "background")?.disabled).toBe(true);
    panel.updateMode("background");
    expect(panel.first.executionMode).toBe("pty");
    panel.updateMode("auto");
    expect(panel.first.executionMode).toBe("auto");
    expect(panel.second.executionMode).toBe("background");

    task.active = false;
    await Vue.nextTick();
    expect(panel.composer.contextItems[0]?.label).toBe(`@${panel.second.paneId}`);
    expect(panel.composer.executionMode).toBe("background");
    panel.updateMode("pty");
    expect(panel.second.executionMode).toBe("pty");
    expect(panel.first.executionMode).toBe("auto");
  }
);

it("uses the captured run target before a terminal task is created", async () => {
  const panel = mountPanel();
  panel.first.executionMode = "pty";
  panel.assistant.value.runContext = { default_terminal_target: panel.targets.value[0]! };
  panel.assistant.value.taskActive = true;
  panel.activePaneId.value = panel.second.paneId;
  await Vue.nextTick();

  expect(panel.composer.executionMode).toBe("pty");
  panel.updateMode("background");
  expect(panel.first.executionMode).toBe("background");
  expect(panel.second.executionMode).toBe("auto");
});

it("does not fall back to the focused terminal when the captured target disappears", async () => {
  const panel = mountPanel();
  panel.assistant.value.runContext = { default_terminal_target: panel.targets.value[0]! };
  panel.assistant.value.taskActive = true;
  panel.activePaneId.value = panel.second.paneId;
  panel.targets.value = [panel.targets.value[1]!];
  await Vue.nextTick();

  expect(panel.composer.showPolicy).toBe(false);
  expect(panel.composer.modeOptions).toEqual([]);
  panel.updateMode("pty");
  expect(panel.second.executionMode).toBe("auto");
});

it("appends selected terminal output to the originating pane's draft for review", async () => {
  const panel = mountPanel();
  panel.assistant.value.draft = "Earlier question";
  const request = {
    id: "selection",
    paneId: panel.first.paneId,
    resourceId: panel.first.agent.state.resourceSessionId,
    agentId: panel.first.agent.state.agentSessionId,
    loginContext: JSON.stringify(["site", "user", "org"]),
    text: "Explain this output\n\n> permission denied",
    draftOnly: true
  };
  panel.pendingTerminalPrompt.value = request;
  await Vue.nextTick();
  expect(panel.assistant.value.draft).toBe(`Earlier question\n\n${request.text}`);
  expect(panel.pendingTerminalPrompt.value).toBeNull();
  panel.activePaneId.value = panel.second.paneId;
  panel.pendingTerminalPrompt.value = { ...request };
  await Vue.nextTick();
  expect(panel.assistant.value.draft).toBe(`Earlier question\n\n${request.text}`);
});
