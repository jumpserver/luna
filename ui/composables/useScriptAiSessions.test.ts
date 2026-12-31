import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptAiSnapshot } from "./useScriptAiSessions";
import { installAgentSessionHarness } from "#koko/tests/agent/sessionHarness";
import { MCP_FINAL_RESULT_META_KEY } from "#koko/composables/agent/types";
import {
  getScriptAiSession,
  normalizeScriptAiProposal,
  registerScriptAiSession,
  scriptAiManifest,
  scriptAiReadOnlyApprovalId,
  scriptAiTimelineMessage,
  submitScriptAiPrompt,
  unregisterScriptAiSession
} from "./useScriptAiSessions";

let agentHarness: ReturnType<typeof installAgentSessionHarness>;
const paneIds: string[] = [];

beforeEach(() => {
  agentHarness = installAgentSessionHarness();
});

afterEach(() => {
  for (const paneId of paneIds.splice(0)) unregisterScriptAiSession(paneId);
  vi.restoreAllMocks();
});

const snapshot: ScriptAiSnapshot = {
  paneId: "script-pane",
  scriptId: "script-id",
  name: "Check service",
  content: "systemctl status nginx",
  module: "shell",
  comment: "",
  variables: [],
  revision: 3
};

describe("script AI proposals", () => {
  const service = {
    id: "service-id",
    name: "Service",
    varName: "service",
    type: "text" as const,
    required: true,
    tips: "",
    options: "",
    defaultValue: "private-default",
    rules: { min_length: 1 },
    group: "deploy"
  };
  const token = {
    ...service,
    id: "token-id",
    name: "Token",
    varName: "token",
    type: "secret" as const,
    defaultValue: null,
    hasSecretDefault: true
  };

  it("sends parameter metadata without saved defaults or pending secret edits", async () => {
    const paneId = "script-parameters";
    paneIds.push(paneId);
    const variables = [
      service,
      { ...token, secretDefault: "pending-value", clearSecretDefault: false },
      { ...service, type: "number" as const, varName: "count", defaultValue: 0 },
      { ...service, type: "bool" as const, varName: "enabled", defaultValue: false }
    ];
    const session = registerScriptAiSession(
      paneId,
      () => ({ ...snapshot, paneId, variables }),
      () => ({ applied: true })
    )!;
    await vi.waitFor(() => expect(session.enabled).toBe(true));
    const receive = vi.spyOn(session.agent.actions, "receiveKokoFrame");
    agentHarness.emit(session.resourceSessionId, {
      type: "tool.call",
      run_id: "run-1",
      tool_call_id: "read-1",
      payload: { tool_name: "read_script", arguments: {}, definition_version: 1 }
    });
    await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce());
    const frame = receive.mock.calls[0]![0] as { data: { result: { content: [{ text: string }] } } };
    const text = frame.data.result.content[0].text;
    expect(text).not.toMatch(/private-default|pending-value|secretDefault|clearSecretDefault/);
    expect(JSON.parse(text).variables).toMatchObject(
      variables.map(({ varName, type }) => ({ varName, type, hasDefault: true }))
    );
  });

  it("merges simple edits without replacing existing definitions or dropping omitted variables", () => {
    const count = {
      ...service,
      id: "count-id",
      varName: "count",
      type: "number" as const,
      defaultValue: 0,
      rules: { min: 0 }
    };
    const edit = { name: "Server", var_name: "service", type: "text", required: true, tips: "", options: [] };
    const proposal = normalizeScriptAiProposal(
      {
        ...snapshot,
        expected_revision: snapshot.revision,
        variables: [edit, { ...edit, var_name: "token" }, { ...edit, var_name: "region" }]
      },
      { ...snapshot, variables: [service, token, count] }
    );
    expect(proposal).toMatchObject({
      variables: [{ ...service, name: "Server" }, token, count, { varName: "region", type: "text" }],
      base: { variables: [service, token, count] }
    });
  });

  it("marks the proposal tool result as final", () => {
    const proposalTool = scriptAiManifest("script-session", snapshot).tools.find(
      (tool) => tool.name === "propose_script"
    );
    expect(proposalTool?._meta?.[MCP_FINAL_RESULT_META_KEY]).toBe(true);
  });

  it("binds an accepted proposal to the current editor revision", () => {
    expect(
      normalizeScriptAiProposal(
        {
          expected_revision: 3,
          name: "Check service safely",
          content: "systemctl is-active nginx",
          module: "shell",
          comment: "Checks nginx state",
          summary: "Use a stable status command",
          risk_level: 1,
          risks: [],
          variables: [
            {
              name: "Service",
              var_name: "service",
              type: "text",
              required: true,
              tips: "Systemd service name",
              options: []
            }
          ]
        },
        snapshot
      )
    ).toMatchObject({
      name: "Check service safely",
      base: { paneId: "script-pane", revision: 3 },
      variables: [{ name: "Service", varName: "service", defaultValue: null }]
    });
  });

  it("rejects a proposal based on an outdated editor revision", () => {
    expect(
      normalizeScriptAiProposal(
        {
          expected_revision: 2,
          name: "Outdated",
          content: "echo outdated",
          module: "shell"
        },
        snapshot
      )
    ).toEqual({ error: "The script changed after it was read; read_script must be called again" });
  });
});

describe("script AI approvals", () => {
  it("auto-approves only unresolved read-only script tools", () => {
    expect(scriptAiReadOnlyApprovalId({ approvalId: "approval-1", tool: "read_script" })).toBe("approval-1");
    expect(scriptAiReadOnlyApprovalId({ id: "approval-2", tool: "propose_script" })).toBe("approval-2");
    expect(scriptAiReadOnlyApprovalId({ approvalId: "approval-3", tool: "execute_command" })).toBe("");
    expect(scriptAiReadOnlyApprovalId({ approvalId: "approval-4", tool: "propose_script", resolved: true })).toBe("");
  });
});

describe("script AI timeline", () => {
  it("keeps visible conversation content and proposal cards only", () => {
    const message = {
      id: "script-events",
      role: "assistant",
      metadata: { domain: "script" },
      parts: [
        { type: "data-capability", data: { enabled: true } },
        { type: "data-progress", data: { code: "tool_running", tool_name: "read_script" } },
        {
          type: "data-progress",
          data: { code: "tool_running", tool_name: "propose_script", toolCallId: "proposal-1" }
        },
        {
          type: "data-agent-tool",
          data: {
            id: "tool-1",
            toolCallId: "tool-1",
            domain: "script",
            toolName: "read_script",
            status: "running"
          }
        },
        { type: "text", text: "Proposal ready" }
      ]
    } as Parameters<typeof scriptAiTimelineMessage>[0];

    expect(scriptAiTimelineMessage(message)?.parts).toEqual([
      {
        type: "data-progress",
        data: { code: "tool_running", tool_name: "propose_script", toolCallId: "proposal-1" }
      },
      {
        type: "data-agent-tool",
        data: {
          id: "tool-1",
          toolCallId: "tool-1",
          domain: "script",
          toolName: "read_script",
          status: "running"
        }
      },
      { type: "text", text: "Proposal ready" }
    ]);
    expect(scriptAiTimelineMessage({ ...message, parts: [message.parts[0]!] })).toBeNull();
  });

  it("keeps streamed script text ordered across progress events", async () => {
    const paneId = "script-stream-pane";
    paneIds.push(paneId);
    const session = registerScriptAiSession(
      paneId,
      () => ({ ...snapshot, paneId }),
      () => ({ applied: true })
    )!;
    await vi.waitFor(() => expect(getScriptAiSession(paneId)?.enabled).toBe(true));
    await submitScriptAiPrompt(paneId, "优化脚本");

    for (const text of ["正在", "检查"]) {
      agentHarness.emit(session.resourceSessionId, {
        type: "message.delta",
        run_id: "run-1",
        message_id: "answer-1",
        payload: { role: "assistant", delta: text }
      });
    }
    agentHarness.emit(session.resourceSessionId, {
      type: "model.completed",
      run_id: "run-1",
      message_id: "answer-1",
      payload: { duration_ms: 10 }
    });
    agentHarness.emit(session.resourceSessionId, {
      type: "message.delta",
      run_id: "run-1",
      message_id: "answer-1",
      payload: { role: "assistant", delta: "完成" }
    });
    agentHarness.emit(session.resourceSessionId, {
      type: "message.completed",
      run_id: "run-1",
      message_id: "answer-1",
      payload: {
        role: "assistant",
        parts: [{ type: "text", text: "正在检查完成" }]
      }
    });
    await vi.waitFor(() => {
      expect(session.chat.status.value).toBe("streaming");
      expect(session.taskActive).toBe(true);
    });

    agentHarness.emit(session.resourceSessionId, { type: "run.completed", run_id: "run-1" });

    await vi.waitFor(() => {
      expect(session.chat.status.value).toBe("ready");
      expect(session.taskActive).toBe(false);
      const text = session.chat.messages.value
        .filter((message) => message.role === "assistant")
        .flatMap((message) => message.parts)
        .flatMap((part) => (part.type === "text" ? [part.text] : []));
      expect(text).toEqual(["正在检查完成"]);
    });
  });
});
