import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import source from "./alarmsPanel.vue?raw";

function compileComponent(services: Record<string, unknown>) {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "alarms-panel-test", inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const scope = { ...Vue, ...services };
  return new Function("require", ...Object.keys(scope), `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => (name === "vue" ? Vue : scope),
    ...Object.values(scope)
  );
}

const event = (id: string, sessionId: string, line: string) => ({
  id,
  sessionId,
  sessionName: sessionId,
  ruleId: "rule",
  pattern: "Exception",
  line,
  count: 1,
  firstAt: 2000,
  lastAt: 2000,
  read: true
});

it.skipIf(typeof document === "undefined")(
  "drafts a Terminal AI prompt for an alarm after switching to its pane",
  async () => {
    const calls: string[] = [];
    const setActivePane = vi.fn((paneId: string) => calls.push(`pane:${paneId}`));
    const requestTerminalPrompt = vi.fn(() => calls.push("prompt"));
    const openAi = vi.fn();
    const canExplain = vi.fn((paneId: string) => paneId === "web-1");
    const component = compileComponent({
      useI18n: () => ({
        t: (key: string, params?: { rule?: string }) => `${key}${params?.rule ? `:${params.rule}` : ""}`,
        locale: Vue.ref("en")
      }),
      useTerminalAlarms: () => ({
        events: Vue.ref([event("a", "web-1", "java.io.IOException: closed"), event("b", "db-1", "Exception")])
      }),
      markTerminalAlarmsRead: vi.fn(),
      clearTerminalAlarms: vi.fn(),
      useRightPanel: () => ({ open: Vue.ref(true), activeTab: Vue.ref("alarms") }),
      useWorkspaceTabs: () => ({
        setActivePane,
        tabs: Vue.ref([
          { id: "web", panes: [{ id: "web-1" }] },
          { id: "db", panes: [{ id: "db-1" }] }
        ])
      }),
      useWorkspaceMode: () => ({ activeWorkspaceMode: Vue.ref("assets") }),
      useWorkspacePaneSurfaceRegistry: () => ({ focusPaneSurface: vi.fn() }),
      useSettingsWindow: () => ({ openSettings: vi.fn() }),
      useAiPanel: () => ({ requestTerminalPrompt, openAi }),
      useUserInfoStore: () => ({ currentSite: "site", currentAccountId: "account", orgId: "org" }),
      workspaceAiEnabled: Vue.ref(true),
      canExplainKokoTerminalAlarm: canExplain,
      readKokoTerminalAlarmContext: (_paneId: string, line: string) => `  at Reader.read\n${line}`,
      getKokoTerminalAiSession: () => ({
        paneId: "web-1",
        agent: { state: { resourceSessionId: "session", agentSessionId: "agent" } }
      }),
      navigateTo: vi.fn()
    });
    const app = Vue.createApp(component);
    app.component(
      "UButton",
      Vue.defineComponent({
        props: { ariaLabel: String },
        emits: ["click"],
        setup:
          (props, { emit }) =>
          () =>
            Vue.h("button", { "aria-label": props.ariaLabel, onClick: () => emit("click") })
      })
    );
    app.component(
      "UTooltip",
      Vue.defineComponent({
        setup:
          (_props, { slots }) =>
          () =>
            slots.default?.()
      })
    );
    for (const name of ["UEmpty", "UBadge"]) app.component(name, { render: () => null });
    const host = document.createElement("div");
    app.mount(host);
    try {
      await Vue.nextTick();
      const explainButtons = host.querySelectorAll<HTMLButtonElement>('[aria-label="TerminalAlarm.ExplainWithAi"]');
      expect(explainButtons).toHaveLength(1);
      expect(canExplain).toHaveBeenCalledWith("web-1", 2000);

      explainButtons[0]!.click();
      await vi.waitFor(() => expect(openAi).toHaveBeenCalledOnce());
      expect(calls).toEqual(["pane:web-1", "prompt"]);
      expect(requestTerminalPrompt).toHaveBeenCalledWith(
        "web-1",
        "TerminalAlarm.ExplainPrompt:Exception\n\n>   at Reader.read\n> java.io.IOException: closed",
        {
          draftOnly: true,
          resourceId: "session",
          agentId: "agent",
          loginContext: JSON.stringify(["site", "account", "org"])
        }
      );
    } finally {
      app.unmount();
    }
  }
);
