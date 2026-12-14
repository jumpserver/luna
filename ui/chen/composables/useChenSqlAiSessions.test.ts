import { afterEach, expect, it, vi } from "vitest";
import { installAgentSessionHarness } from "#koko/tests/agent/sessionHarness";
import { buildAiPanelViewItems } from "~/components/RightPanel/ai/buildViewItems";
import {
  handleChenSqlAiWireMessage,
  invalidateChenSqlAiContext,
  registerChenSqlAiSession,
  unregisterChenSqlAiSession
} from "./useChenSqlAiSessions";
import type { ChenSqlEditorContext } from "./useChenSqlAiSessions";

const paneId = "sql-editor";
afterEach(() => {
  unregisterChenSqlAiSession(paneId);
  vi.restoreAllMocks();
});

it.each(["document", "selection", "new_query", "manual_edit"] as const)(
  "settles the proposal in its original run (%s)",
  async (target) => {
    const agent = installAgentSessionHarness();
    let context: ChenSqlEditorContext | null = {
      dialect: "mariadb",
      nodeKey: "db",
      paneId,
      tabId: "query",
      consoleId: "console",
      workspaceTabKind: target === "new_query" ? "data-view" : "query",
      workspaceTabId: "tab",
      currentContext: "db",
      documentSql: "SELECT 1",
      revision: 1,
      selectionFrom: 0,
      selectionTo: target === "selection" ? 8 : 0,
      selectedSql: target === "selection" ? "SELECT 1" : ""
    };
    const apply = vi.fn(() => {
      // A new query does not have an editor snapshot until it finishes mounting.
      context = target === "new_query" ? null : { ...context!, documentSql: "SELECT 2", revision: 2 };
      invalidateChenSqlAiContext(paneId);
      return { applied: true };
    });
    const session = registerChenSqlAiSession(
      paneId,
      () => true,
      () => context,
      apply
    )!;
    const resource = await agent.attach(handleChenSqlAiWireMessage, paneId, "sql");
    const pending = session.request("generate", "Update the query");
    await vi.waitFor(() => expect(agent.sendMessage).toHaveBeenCalledOnce());
    const refs = { run_id: "run", tool_call_id: "proposal" };
    agent.emit(resource, { type: "run.started", run_id: refs.run_id });
    agent.emit(resource, {
      type: "tool.call",
      ...refs,
      payload: { tool_name: "propose_sql", arguments: { sql: "SELECT 2" } }
    });
    handleChenSqlAiWireMessage(paneId, {
      type: "mcp.response",
      version: 1,
      resource_session_id: resource,
      data: {
        jsonrpc: "2.0",
        id: "proposal",
        result: {
          structuredContent: {
            kind: "proposal",
            proposal: { sql: "SELECT 2", base: { ...context, target: session.requestContext!.proposalTarget } }
          }
        }
      }
    });
    if (target === "manual_edit") {
      context = { ...context, documentSql: "SELECT 3", revision: 2 };
      expect(session.applyProposal("proposal").applied).toBe(false);
      expect(apply).not.toHaveBeenCalled();
      expect(agent.cancel).toHaveBeenCalled();
      agent.emit(resource, {
        type: "message.completed",
        run_id: refs.run_id,
        payload: { role: "assistant", text: "Stale SQL reply" }
      });
      agent.emit(resource, { type: "run.cancelled", run_id: refs.run_id });
    } else {
      expect(session.applyProposal("proposal").applied).toBe(true);
      await vi.waitFor(() => expect(agent.sendToolResult).toHaveBeenCalledOnce());
      agent.emit(resource, {
        type: "tool.result",
        ...refs,
        payload: { status: "success", done: true, result: { status: "applied" } }
      });
      agent.emit(resource, { type: "run.completed", run_id: refs.run_id });
      expect(agent.cancel).not.toHaveBeenCalled();
    }
    await pending;
    const items = buildAiPanelViewItems({
      messages: session.chat.messages.value,
      metadataApproval: null,
      terminalMetadataApproval: false,
      executionPlanLabel: "",
      stepLabel: String
    });
    if (target === "manual_edit") {
      expect(items.some((item) => item.kind === "text" && item.text === "Stale SQL reply")).toBe(false);
      expect(session.proposalDecisions.get("proposal")).toBe("stale");
    }
    expect(items.find((item) => item.kind === "agent-tool")).toMatchObject({
      data: { toolCallId: "proposal", status: target === "manual_edit" ? "unknown" : "success" }
    });
  }
);
