import { expect, it, vi } from "vitest";
import { AgentToolRelay } from "#koko/composables/agent/agentToolRelay";
import { kokoMcpWireMessage } from "#koko/composables/agent/types";

function toolCall(toolCallId = "tool-1", rpcId = toolCallId) {
  return {
    seq: 1,
    type: "tool.call" as const,
    run_id: "run-1",
    tool_call_id: toolCallId,
    payload: {
      id: rpcId,
      revision: 3,
      registration_id: "registration-1",
      invocation_id: "invocation-1",
      definition_version: "3",
      definition_digest: "definition-digest-1",
      tool_name: "execute_command",
      arguments: { command: "pwd" }
    }
  };
}

function toolResponse(toolCallId = "tool-1", rpcId = toolCallId) {
  return {
    type: "mcp.response",
    version: 1,
    resource_session_id: "resource-1",
    data: {
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        resultType: "complete",
        content: [{ type: "text", text: '{"command":"pwd","execution":"background","output":"/tmp"}' }],
        structuredContent: { command: "pwd", execution: "background", output: "/tmp" },
        _meta: { trace: "kept" }
      }
    }
  };
}

it.each([
  "stat:3:1787816033:-rw-r--r--",
  "3\0" + "1787816033\0-rw-r--r--",
  String.raw`3\u00001787816033\u0000-rw-r--r--`
])("preserves file version %j across stat results and delete requests", (version) => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame });
  const statCall = toolCall("stat-1");
  relay.forwardAgentEvent({
    ...statCall,
    payload: { ...statCall.payload, tool_name: "stat", arguments: { path: "/b.txt" } }
  });
  const response = toolResponse("stat-1");
  const entry = { path: "/b.txt", version };
  Object.assign(response.data.result, {
    content: [{ type: "text", text: JSON.stringify(entry) }],
    structuredContent: entry
  });
  const delivery = relay.consumeKokoFrame(
    JSON.parse(JSON.stringify({ ...response, data: JSON.stringify(response.data) }))
  );
  expect(delivery?.payload?.result).toEqual(entry);
  delivery?.complete(true);

  const deleteCall = toolCall("delete-1");
  const event = {
    ...deleteCall,
    payload: {
      ...deleteCall.payload,
      tool_name: "delete",
      arguments: { path: entry.path, expected_version: (delivery?.payload?.result as typeof entry).version }
    }
  };
  relay.forwardAgentEvent(JSON.parse(JSON.stringify(event)));
  const wire = JSON.parse(JSON.stringify(kokoMcpWireMessage(sendFrame.mock.calls[1]?.[0])));
  expect(JSON.parse(wire.data).params.arguments).toEqual({ path: "/b.txt", expected_version: version });

  relay.forwardAgentEvent(event);
  expect(sendFrame).toHaveBeenCalledTimes(2);
  relay.forwardAgentEvent({ ...event, tool_call_id: "delete-2", payload: { ...event.payload, id: "delete-2" } });
  expect(sendFrame).toHaveBeenCalledTimes(3);
});

it("retains registration and invocation bindings only for local workspace execution", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({
    resourceSessionId: () => "resource-1",
    includeRegistrationBinding: true,
    sendFrame
  });
  relay.forwardAgentEvent(toolCall());
  expect(sendFrame.mock.calls[0]?.[0].data.params._meta["com.jumpserver/agent"]).toEqual({
    resource_session_id: "resource-1",
    tool_call_id: "tool-1",
    revision: 3,
    registration_id: "registration-1",
    invocation_id: "invocation-1",
    run_id: "run-1"
  });
});

it("keeps a yielded command cancellable after its RPC result is delivered", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame });
  relay.forwardAgentEvent(toolCall());
  const response = toolResponse();
  (response.data.result as Record<string, unknown>).structuredContent = {
    execution_id: "execution-1",
    tool_call_id: "tool-1",
    status: "running",
    process_finished: false,
    output: "partial"
  };
  const delivery = relay.consumeKokoFrame(response);
  expect(delivery?.payload).toMatchObject({ done: true, status: "success", result: { status: "running" } });
  delivery?.complete(true);
  expect(relay.cancelPending("run.cancelled", "different-run")).toBe(0);
  expect(relay.cancelPending("run.cancelled", "run-1")).toBe(1);
  expect(sendFrame.mock.calls.at(-1)?.[0]).toMatchObject({
    type: "mcp.cancel",
    data: { params: { requestId: "tool-1" } }
  });
});

it("preserves partial timeout output without copying it into the error envelope", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  const response = toolResponse();
  const result = response.data.result as Record<string, unknown>;
  result.isError = true;
  result.content = [{ type: "text", text: "execution deadline exceeded" }];
  result.structuredContent = { status: "timeout", process_finished: true, stop_confirmed: true, output: "partial" };
  result._meta = { "com.jumpserver/agent": { status: "timeout" } };
  expect(relay.consumeKokoFrame(response)?.payload).toMatchObject({
    status: "timeout",
    result: { output: "partial" },
    error: { message: "execution deadline exceeded" }
  });
});

it("relays each tool call once and returns a session-bound structured result", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame });
  const event = toolCall();

  relay.forwardAgentEvent(event);
  relay.forwardAgentEvent({ ...event, seq: 2 });
  expect(sendFrame).toHaveBeenCalledTimes(1);
  expect(sendFrame.mock.calls[0]?.[0]).toEqual({
    type: "mcp.request",
    version: 1,
    resource_session_id: "resource-1",
    data: {
      jsonrpc: "2.0",
      id: "tool-1",
      method: "tools/call",
      params: {
        name: "execute_command",
        arguments: { command: "pwd" },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "luna", version: "1" },
          "com.jumpserver/agent": {
            resource_session_id: "resource-1",
            tool_call_id: "tool-1",
            revision: 3
          }
        }
      }
    }
  });

  const response = toolResponse();
  const delivery = relay.consumeKokoFrame(response);
  expect(delivery?.payload).toEqual({
    jsonrpc: "2.0",
    id: "tool-1",
    run_id: "run-1",
    seq: 1,
    done: true,
    status: "success",
    result: response.data.result.structuredContent
  });
  expect(relay.consumeKokoFrame(response)).toBeNull();
  delivery?.complete(true);
  expect(relay.consumeKokoFrame(response)).toBeNull();
});

it("falls back to MCP text content when structured content is null", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  const response = toolResponse();
  (response.data.result as Record<string, unknown>).structuredContent = null;

  expect(relay.consumeKokoFrame(response)?.payload).toMatchObject({
    status: "success",
    result: { command: "pwd", execution: "background", output: "/tmp" }
  });
});

it("applies the local execution policy before forwarding tool arguments", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({
    resourceSessionId: () => "resource-1",
    transformToolArguments: (_toolCallId, _toolName, argumentsValue) => ({
      ...(argumentsValue as Record<string, unknown>),
      execution: "pty"
    }),
    sendFrame
  });

  relay.forwardAgentEvent(toolCall());

  expect(sendFrame.mock.calls[0]?.[0]).toMatchObject({
    data: { params: { arguments: { command: "pwd", execution: "pty" } } }
  });
});

it("converts an MCP tool error into a generic Agent error", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  const response = toolResponse();
  (response.data as { result: Record<string, unknown> }).result = {
    content: [{ type: "text", text: "command denied" }],
    isError: true,
    _meta: { trace: "kept" }
  };

  expect(relay.consumeKokoFrame(response)?.payload).toMatchObject({
    status: "error",
    error: { code: -32000, message: "command denied" }
  });
});

it("rejects a response that contains both a result and an error", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  expect(() =>
    relay.consumeKokoFrame({
      ...toolResponse(),
      data: { ...toolResponse().data, error: { code: -32603, message: "failed" } }
    })
  ).toThrow("exactly one result or error");
});

it("does not let an old completion mutate a reset relay generation", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  const oldDelivery = relay.consumeKokoFrame(toolResponse());
  relay.reset();
  relay.forwardAgentEvent(toolCall());
  const currentDelivery = relay.consumeKokoFrame(toolResponse());
  oldDelivery?.complete(false);
  expect(relay.consumeKokoFrame(toolResponse())).toBeNull();
  currentDelivery?.complete(true);
});

it("ignores delayed responses that no longer have live RPC correlation", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall("tool-a", "rpc-a"));
  relay.reset();
  relay.forwardAgentEvent(toolCall("tool-b", "rpc-b"));
  expect(relay.consumeKokoFrame(toolResponse("tool-a", "rpc-a"))).toBeNull();
  expect(relay.consumeKokoFrame(toolResponse("tool-b", "rpc-b"))).toMatchObject({ toolCallId: "tool-b" });
});

it("forwards cancellation without execution credentials", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame });
  relay.forwardAgentEvent(toolCall());
  relay.forwardAgentEvent({
    seq: 2,
    type: "tool.cancel",
    run_id: "run-1",
    tool_call_id: "tool-1",
    payload: { reason: "user" }
  });

  expect(sendFrame.mock.calls[1]?.[0]).toMatchObject({
    type: "mcp.cancel",
    data: {
      method: "notifications/cancelled",
      params: {
        requestId: "tool-1",
        reason: "user",
        _meta: {
          "com.jumpserver/agent": {
            resource_session_id: "resource-1",
            tool_call_id: "tool-1",
            revision: 3
          }
        }
      }
    }
  });
});

it("cancels every pending Koko execution with its saved RPC id", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame });
  relay.forwardAgentEvent(toolCall("tool-1", "rpc-17"));
  expect(relay.cancelPending("agent_unavailable")).toBe(1);
  expect(sendFrame.mock.calls[1]?.[0]).toMatchObject({
    type: "mcp.cancel",
    data: { params: { requestId: "rpc-17", reason: "agent_unavailable" } }
  });
  expect(relay.cancelPending("agent_unavailable")).toBe(0);
});

it("discards tool responses after cancellation", () => {
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", sendFrame: vi.fn() });
  relay.forwardAgentEvent(toolCall());
  relay.forwardAgentEvent({
    seq: 2,
    type: "tool.cancel",
    run_id: "run-1",
    tool_call_id: "tool-1",
    payload: { reason: "user" }
  });
  expect(relay.consumeKokoFrame(toolResponse())?.payload).toBeNull();
});

it("keeps toolset version separate from the Kael registry revision for calls and cancellation", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", revision: () => 2, sendFrame });
  const event = toolCall();
  event.payload.revision = 1;
  event.payload.definition_version = "2";
  event.payload.tool_name = "list_assets";
  relay.forwardAgentEvent(event);
  expect(sendFrame.mock.calls[0]?.[0].data.params._meta["com.jumpserver/agent"]).toEqual({
    resource_session_id: "resource-1",
    tool_call_id: "tool-1",
    revision: 2
  });
  relay.cancelPending("cancelled");
  expect(sendFrame.mock.calls[1]?.[0].data.params._meta["com.jumpserver/agent"].revision).toBe(2);
});

it("preserves an explicitly stale definition version instead of replacing it with the local version", () => {
  const sendFrame = vi.fn();
  const relay = new AgentToolRelay({ resourceSessionId: () => "resource-1", revision: () => 2, sendFrame });
  const event = toolCall();
  event.payload.revision = 2;
  event.payload.definition_version = "1";
  relay.forwardAgentEvent(event);
  expect(sendFrame.mock.calls[0]?.[0].data.params._meta["com.jumpserver/agent"].revision).toBe(1);
});
