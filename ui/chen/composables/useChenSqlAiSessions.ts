import type { UseChatHelpers } from "@ai-sdk/vue";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import type { EffectScope } from "vue";
import type {
  AgentApprovalMode,
  AgentEvent,
  KokoMcpCancelFrame,
  KokoMcpRequestFrame,
  KokoMcpResponseFrame
} from "#koko/composables/agent/types";
import type { AgentSessionController } from "#koko/composables/agent/useAgentSession";

import { useChat } from "@ai-sdk/vue";
import { effectScope, markRaw, reactive, shallowReactive } from "vue";
import {
  agentChatEventLifecycle,
  agentChatTextId,
  agentEventLifecycle,
  closeAgentChatText
} from "#koko/composables/agent/agentChatStream";
import { AgentToolRelay } from "#koko/composables/agent/agentToolRelay";
import {
  AGENT_MCP_BINDING_META_KEY,
  AGENT_PROTOCOL_VERSION,
  isRecord,
  kokoMcpWireMessage,
  manifestFromFrame,
  parseKokoMcpFrame
} from "#koko/composables/agent/types";
import { useAgentSession } from "#koko/composables/agent/useAgentSession";

const SQL_CONTEXT_META_KEY = "com.jumpserver/sqlContext";
const SQL_OPERATION_META_KEY = "com.jumpserver/sqlOperation";
const SQL_METADATA_CATEGORIES = [
  "connection_metadata",
  "tables",
  "columns",
  "primary_keys",
  "foreign_keys",
  "indexes",
  "comments",
  "default_values"
];

export type ChenSqlAiOperation = "generate" | "explain" | "repair";
export type ChenSqlProposalTarget = "selection" | "document" | "new_query";
export type ChenSqlAiEventData = Record<string, any>;
export type ChenSqlAiChatMessage = UIMessage<ChenSqlAiEventData, Record<string, ChenSqlAiEventData>>;
export type ChenSqlAiFrameSender = (frame: ReturnType<typeof kokoMcpWireMessage>) => boolean;

export interface ChenSqlEditorContext {
  dialect: string;
  database?: string;
  schema?: string;
  table?: string;
  nodeKey: string;
  consoleId: string;
  paneId: string;
  tabId: string;
  workspaceTabId: string;
  workspaceTabKind: "query" | "console" | "data-view" | "database" | "none";
  currentContext: string;
  revision: number;
  selectionFrom: number;
  selectionTo: number;
  selectedSql: string;
  documentSql: string;
  lastError?: Record<string, any> | null;
}

export type ChenSqlRequestContext = ChenSqlEditorContext & { proposalTarget: ChenSqlProposalTarget };

export interface ChenSqlProposal {
  sql: string;
  originalSql?: string;
  explanation?: string;
  analysis?: ChenSqlAiEventData;
  base: {
    paneId: string;
    tabId: string;
    revision: number;
    target: ChenSqlProposalTarget;
    selectionFrom: number;
    selectionTo: number;
    nodeKey: string;
    database?: string;
    schema?: string;
    workspaceTabId?: string;
    workspaceTabKind?: "query" | "console" | "data-view" | "database" | "none";
    currentContext?: string;
  };
}

export interface ChenSqlProposalApplyResult {
  applied: boolean;
  reason?: string;
}

type ChenSqlProposalDecision = "applied" | "rejected" | "stale" | "cancelled" | "expired";

interface ChenSqlProposalRequest {
  toolCallId: string;
  runId: string;
}

export interface PendingChenSqlProposalCall {
  runId: string;
  requestId: string;
  resourceSessionId: string;
  proposal: ChenSqlProposal;
}

export interface ChenSqlAiTiming {
  durationMs: number;
  clientDurationMs: number;
  rounds: number;
  round: number;
  maximumRound: number;
  modelRequests: number;
  modelDurationMs: number;
  toolCalls: number;
  toolDurationMs: number;
  queueDurationMs: number;
  tool: string;
}

export interface ChenSqlMetadataApproval {
  approvalId: string;
  requestId: string;
  toolCallId: string;
  provider: string;
  model: string;
  database: string;
  schema: string;
  tables: string[];
  query: string;
  discovery: boolean;
  maxMatches: number;
  followUpTableLimit: number;
  dataCategories: string[];
  expandedScope: boolean;
  expiresInSeconds: number;
  expiresAt?: number;
  resolving: boolean;
}

export type ChenSqlMetadataApprovalDecision = "approve_once" | "approve_session" | "reject";

export interface ChenSqlAiSession {
  kind: "sql";
  paneId: string;
  sendFrame: ChenSqlAiFrameSender;
  terminalId: string;
  resourceSessionId: string;
  agent: AgentSessionController;
  chat: UseChatHelpers<ChenSqlAiChatMessage>;
  enabled: boolean;
  approvalMode: AgentApprovalMode;
  provider: string;
  model: string;
  backgroundExec: boolean;
  backgroundReason: string;
  backgroundReasonCode: string;
  approvalThreshold: number;
  executionMode: string;
  inputLocked: boolean;
  taskActive: boolean;
  draft: string;
  runtimeStatus: string;
  runtimeStatusCode: string;
  runtimeState: string;
  runtimeExecution: string;
  requestStartedAt: number;
  timing: ChenSqlAiTiming;
  errorCode: string;
  errorText: string;
  metadataApproval: ChenSqlMetadataApproval | null;
  decisions: Set<string>;
  executionOverrides: Map<string, string>;
  expansionOverrides: Map<string, boolean>;
  proposalDecisions: Map<string, ChenSqlProposalDecision>;
  proposalRequestIds: Map<string, ChenSqlProposalRequest>;
  closedProposalRequestIds: Set<string>;
  pendingProposalCalls: Map<string, PendingChenSqlProposalCall>;
  requestContext: ChenSqlRequestContext | null;
  supportsSelectedTable: boolean;
  contextProvider: () => ChenSqlEditorContext | null;
  proposalApplier: (proposal: ChenSqlProposal) => ChenSqlProposalApplyResult;
  targetNextRequestToEditor: () => void;
  request: (operation: ChenSqlAiOperation, question: string, target?: "editor") => Promise<void>;
  cancelActive: () => void;
  resolveMetadataApproval: (decision: ChenSqlMetadataApprovalDecision) => void;
  applyProposal: (toolCallId: string) => ChenSqlProposalApplyResult;
  rejectProposal: (toolCallId: string) => boolean;
}

type ChenSqlAiRuntimeSession = ChenSqlAiSession & {
  activeOperation: ChenSqlAiOperation;
  nextRequestTargetsEditor: boolean;
  requestEpoch: number;
  requestInvalidated: boolean;
  applyingProposal: boolean;
  closedRunIds: Set<string>;
};

class ChenSqlAiClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requestEpoch?: number
  ) {
    super(message);
    this.name = "ChenSqlAiClientError";
  }
}

interface ActiveResponse {
  controller: ReadableStreamDefaultController<UIMessageChunk>;
  started: boolean;
  openTextIds: Set<string>;
  abortSignal?: AbortSignal;
  abortHandler?: () => void;
  finishSending: () => void;
}

class ChenSqlAiTransport implements ChatTransport<ChenSqlAiChatMessage> {
  private activeResponse: ActiveResponse | null = null;

  constructor(private readonly getSession: () => ChenSqlAiSession) {}

  sendMessages: ChatTransport<ChenSqlAiChatMessage>["sendMessages"] = async ({ messages, abortSignal }) => {
    const session = this.getSession();
    if (!session.enabled || !session.agent.state.available) {
      throw new ChenSqlAiClientError("unavailable", "SQL AI is unavailable for this database session");
    }
    if (this.activeResponse) {
      throw new ChenSqlAiClientError("response_active", "Another SQL AI request is active");
    }

    const message = messages.at(-1);
    const operation = String(message?.metadata?.operation || "generate") as ChenSqlAiOperation;
    if (
      !message ||
      message.role !== "user" ||
      !session.requestContext ||
      !["generate", "explain", "repair"].includes(operation)
    ) {
      throw new ChenSqlAiClientError("invalid_context", "An active SQL editor context is required");
    }

    const epoch = (session as ChenSqlAiRuntimeSession).requestEpoch;
    let response: ActiveResponse | null = null;
    let stream: ReadableStream<UIMessageChunk> | undefined;
    try {
      let controller!: ReadableStreamDefaultController<UIMessageChunk>;
      stream = new ReadableStream<UIMessageChunk>({
        start: (streamController) => {
          controller = streamController;
        },
        cancel: () => {
          if (response) this.clear(response);
        }
      });
      let finishSending!: () => void;
      const sendingFinished = new Promise<void>((resolve) => {
        finishSending = resolve;
      });
      response = { controller, started: false, openTextIds: new Set(), abortSignal, finishSending };
      this.activeResponse = response;
      const abortHandler = () => {
        void session.agent.actions.cancel().catch(() => undefined);
        this.finish(response!);
      };
      if (abortSignal) {
        response.abortHandler = abortHandler;
        abortSignal.addEventListener("abort", abortHandler, { once: true });
      }
      if (abortSignal?.aborted) throw new DOMException("SQL AI request was aborted", "AbortError");

      session.taskActive = true;
      session.requestStartedAt = Date.now();
      session.timing = emptyChenSqlAiTiming();
      session.runtimeStatus = "";
      session.runtimeStatusCode = "analyzing";
      session.runtimeState = "running";
      session.runtimeExecution = "";
      session.metadataApproval = null;
      // Closing this stream also releases a pending HTTP send. Its eventual
      // response belongs to the old request and cannot finish the next SDK job.
      await Promise.race([
        session.agent.actions.sendMessage({
          ...message,
          metadata: { ...message.metadata, domain: "sql", targetId: session.paneId, operation }
        }),
        sendingFinished
      ]);
      return stream;
    } catch (cause) {
      // A superseded HTTP send must not fail a newer chat stream.
      if (response && response !== this.activeResponse && stream) return stream;
      const error = new ChenSqlAiClientError(
        cause instanceof ChenSqlAiClientError ? cause.code : "send_failed",
        cause instanceof Error ? cause.message : "Failed to send SQL AI request",
        epoch
      );
      if (response) this.fail(response, error);
      throw error;
    }
  };

  reconnectToStream: ChatTransport<ChenSqlAiChatMessage>["reconnectToStream"] = async () => null;

  receive(message: ChenSqlAiChatMessage) {
    const response = this.activeResponse;
    if (!response || message.role !== "assistant") return false;
    if (!response.started) {
      response.controller.enqueue({
        type: "start",
        messageId: message.id,
        messageMetadata: message.metadata
      });
      response.started = true;
    } else if (message.metadata) {
      response.controller.enqueue({ type: "message-metadata", messageMetadata: message.metadata });
    }

    for (const [index, part] of message.parts.entries()) {
      if (part.type === "text") {
        const isDelta = message.metadata?.agentEventType === "message.delta";
        const id = agentChatTextId(response, message.id, index);
        if (!response.openTextIds.has(id)) {
          response.controller.enqueue({ type: "text-start", id });
          response.openTextIds.add(id);
        }
        response.controller.enqueue({ type: "text-delta", id, delta: part.text });
        if (!isDelta) {
          response.controller.enqueue({ type: "text-end", id });
          response.openTextIds.delete(id);
        }
        continue;
      }
      if (!part.type.startsWith("data-") || !("data" in part)) continue;
      closeAgentChatText(response);
      response.controller.enqueue({ type: part.type, id: `${message.id}-${index}`, data: part.data });
    }
    return true;
  }

  finish(response = this.activeResponse) {
    if (!response || response !== this.activeResponse) return;
    response.finishSending();
    closeAgentChatText(response);
    if (response.started) response.controller.enqueue({ type: "finish", finishReason: "stop" });
    response.controller.close();
    this.clear(response);
  }

  fail(response: ActiveResponse | null, error: Error) {
    if (!response || response !== this.activeResponse) return;
    response.finishSending();
    response.controller.error(error);
    this.clear(response);
  }

  disconnect() {
    this.finish();
  }

  private clear(response: ActiveResponse) {
    if (response.abortSignal && response.abortHandler) {
      response.abortSignal.removeEventListener("abort", response.abortHandler);
    }
    if (this.activeResponse === response) this.activeResponse = null;
  }
}

const sessions = shallowReactive(new Map<string, ChenSqlAiSession>());
const transports = new WeakMap<ChenSqlAiSession, ChenSqlAiTransport>();
const chatScopes = new WeakMap<ChenSqlAiSession, EffectScope>();
const toolRelays = new WeakMap<ChenSqlAiSession, AgentToolRelay>();
const chatRequests = new WeakMap<ChenSqlAiSession, Promise<void>>();

function rememberClosedSqlRun(session: ChenSqlAiSession, runId: string) {
  if (!runId) return;
  const closed = (session as ChenSqlAiRuntimeSession).closedRunIds;
  closed.add(runId);
  if (closed.size > 256) closed.delete(closed.values().next().value!);
}

function sameSqlRequestContext(bound: ChenSqlEditorContext, current: ChenSqlEditorContext | null) {
  const fields = [
    "paneId",
    "tabId",
    "workspaceTabId",
    "workspaceTabKind",
    "consoleId",
    "nodeKey",
    "dialect",
    "database",
    "schema",
    "table",
    "currentContext",
    "revision",
    "documentSql"
  ] as const;
  return !!current && fields.every((field) => current[field] === bound[field]);
}

export function invalidateChenSqlAiContext(paneId: string) {
  const session = sessions.get(paneId);
  if (!session || !session.requestContext || (session as ChenSqlAiRuntimeSession).applyingProposal) return false;
  const bound = session.requestContext;
  // Go exposes query contexts. Legacy console/database requests may deliberately
  // generate a new query in the background and retain their original scope.
  if (bound.workspaceTabKind !== "query" && bound.workspaceTabKind !== "data-view") return false;
  // Cursor movement retains the original selection target; document and scope
  // changes invalidate the request even if the user later switches back.
  if (sameSqlRequestContext(bound, session.contextProvider())) return false;
  closeSqlInteractions(session, "stale");
  session.cancelActive();
  return true;
}

function acceptSqlAgentEvent(session: ChenSqlAiSession, event: AgentEvent) {
  if (sessions.get(session.paneId) !== session) return false;
  invalidateChenSqlAiContext(session.paneId);
  const runtime = session as ChenSqlAiRuntimeSession;
  const runId = String(event.run_id || event.payload?.run_id || "");
  if (runtime.requestInvalidated) {
    // Let the controller finish cancellation, while the SQL presenter suppresses
    // the old run's content. Session capability changes remain independent.
    if (agentEventLifecycle(event.type).runFinished || event.type.startsWith("session.")) return true;
    rememberClosedSqlRun(session, runId);
    return false;
  }
  const activeRunId = session.agent.state.activeRunId;
  return !runId || (!runtime.closedRunIds.has(runId) && (!activeRunId || activeRunId === runId));
}

function currentOperation(session: ChenSqlAiSession): ChenSqlAiOperation {
  return (session as ChenSqlAiRuntimeSession).activeOperation || "generate";
}

export function bindChenSqlProposalTarget(context: ChenSqlEditorContext, targetEditor = false): ChenSqlRequestContext {
  const documentTarget =
    context.workspaceTabKind === "query" || (targetEditor && context.workspaceTabKind === "console");
  const proposalTarget = documentTarget
    ? context.selectionTo > context.selectionFrom
      ? "selection"
      : "document"
    : "new_query";
  return { ...context, proposalTarget };
}

function sqlToolCallId(frame: KokoMcpRequestFrame) {
  const metadata = isRecord(frame.data.params._meta) ? frame.data.params._meta : {};
  const binding = isRecord(metadata[AGENT_MCP_BINDING_META_KEY]) ? metadata[AGENT_MCP_BINDING_META_KEY] : {};
  return String(binding.tool_call_id || frame.data.id);
}

function sqlProposalResult(frame: KokoMcpResponseFrame) {
  const result = isRecord(frame.data.result) ? frame.data.result : {};
  const structuredContent = isRecord(result.structuredContent) ? result.structuredContent : {};
  const proposal = isRecord(structuredContent.proposal) ? structuredContent.proposal : null;
  if (
    structuredContent.kind !== "proposal" ||
    !proposal ||
    typeof proposal.sql !== "string" ||
    !isRecord(proposal.base)
  ) {
    return null;
  }
  return {
    proposal: proposal as unknown as ChenSqlProposal,
    analysis: isRecord(structuredContent.analysis) ? structuredContent.analysis : null
  };
}

function presentSqlProposal(
  session: ChenSqlAiSession,
  toolCallId: string,
  proposal: ChenSqlProposal,
  analysis: Record<string, unknown> | null
) {
  const parts: ChenSqlAiChatMessage["parts"] = [];
  if (analysis) parts.push({ type: "data-sql-analysis", data: analysis });
  parts.push({ type: "data-sql-proposal", data: { ...proposal, toolCallId } });
  const message = {
    id: `sql-proposal-${toolCallId}`,
    role: "assistant",
    metadata: { domain: "sql", targetId: session.paneId, agentEventType: "tool.proposal" },
    parts
  } as ChenSqlAiChatMessage;
  if (!transports.get(session)?.receive(message)) {
    session.chat.messages.value = [...session.chat.messages.value, message];
  }
}

function queueSqlProposalResponse(session: ChenSqlAiSession, frame: KokoMcpResponseFrame) {
  const epoch = (session as ChenSqlAiRuntimeSession).requestEpoch;
  queueMicrotask(() => {
    if (sessions.get(session.paneId) !== session || epoch !== (session as ChenSqlAiRuntimeSession).requestEpoch) return;
    void session.agent.actions.receiveKokoFrame(frame).catch((cause) => {
      if (epoch !== (session as ChenSqlAiRuntimeSession).requestEpoch) return;
      session.errorCode = "tool_result_failed";
      session.errorText = cause instanceof Error ? cause.message : "Failed to deliver SQL AI tool result";
    });
  });
}

function settleSqlProposal(
  session: ChenSqlAiSession,
  toolCallId: string,
  status: "applied" | "rejected" | null,
  error = ""
) {
  const pending = session.pendingProposalCalls.get(toolCallId);
  if (!pending) return false;
  session.pendingProposalCalls.delete(toolCallId);
  const text =
    status === "applied"
      ? "The user applied the SQL proposal to the editor. It has not been executed."
      : "The user rejected the SQL proposal. It was not applied or executed.";
  queueSqlProposalResponse(session, {
    type: "mcp.response",
    version: AGENT_PROTOCOL_VERSION,
    resource_session_id: pending.resourceSessionId,
    data: {
      jsonrpc: "2.0",
      id: pending.requestId,
      ...(error
        ? { error: { code: -32602, message: error } }
        : {
            result: {
              content: [{ type: "text", text }],
              structuredContent: { proposal_id: toolCallId, status }
            }
          })
    }
  });
  return true;
}

function closeSqlProposalRequest(session: ChenSqlAiSession, requestId: string) {
  session.closedProposalRequestIds.add(requestId);
  if (session.closedProposalRequestIds.size > 256) {
    session.closedProposalRequestIds.delete(session.closedProposalRequestIds.values().next().value!);
  }
  session.proposalRequestIds.delete(requestId);
}

function cancelPendingSqlProposal(session: ChenSqlAiSession, requestId: string) {
  const requested = session.proposalRequestIds.get(requestId);
  closeSqlProposalRequest(session, requestId);
  if (requested) session.proposalDecisions.set(requested.toolCallId, "cancelled");
  for (const [toolCallId, pending] of session.pendingProposalCalls) {
    if (pending.requestId !== requestId) continue;
    session.pendingProposalCalls.delete(toolCallId);
    session.proposalDecisions.set(toolCallId, "cancelled");
    return;
  }
}

function closeSqlInteractions(session: ChenSqlAiSession, decision: "expired" | "cancelled" | "stale", runId?: string) {
  if (!runId || session.metadataApproval?.requestId === runId) session.metadataApproval = null;
  for (const [requestId, request] of session.proposalRequestIds) {
    if (runId && request.runId !== runId) continue;
    session.proposalDecisions.set(request.toolCallId, decision);
    closeSqlProposalRequest(session, requestId);
  }
  for (const [toolCallId, pending] of session.pendingProposalCalls) {
    if (runId && pending.runId !== runId) continue;
    session.proposalDecisions.set(toolCallId, decision);
    closeSqlProposalRequest(session, pending.requestId);
    session.pendingProposalCalls.delete(toolCallId);
  }
}

function acceptSqlProposal(session: ChenSqlAiSession, toolCallId: string): ChenSqlProposalApplyResult {
  const pending = session.pendingProposalCalls.get(toolCallId);
  if (!pending) return { applied: false, reason: "The SQL proposal is no longer available" };
  if (invalidateChenSqlAiContext(session.paneId) || (session as ChenSqlAiRuntimeSession).requestInvalidated)
    return { applied: false, reason: "The SQL editor changed before the proposal was applied" };
  const runtime = session as ChenSqlAiRuntimeSession;
  runtime.applyingProposal = true;
  let applied: ChenSqlProposalApplyResult;
  try {
    applied = session.proposalApplier(pending.proposal);
  } finally {
    runtime.applyingProposal = false;
  }

  if (!applied.applied) {
    settleSqlProposal(
      session,
      toolCallId,
      null,
      "The SQL editor changed before the proposal was applied; read_sql_context must be called again"
    );
    return applied;
  }
  // propose_sql is the final tool. Its receipt belongs to the original run,
  // even when applying the draft changes the document or opens a new query.
  session.requestContext = null;
  settleSqlProposal(session, toolCallId, "applied");
  return applied;
}

function rejectSqlProposal(session: ChenSqlAiSession, toolCallId: string) {
  return settleSqlProposal(session, toolCallId, "rejected");
}

function sendToolFrame(session: ChenSqlAiSession, frame: KokoMcpRequestFrame | KokoMcpCancelFrame) {
  let outgoing: KokoMcpRequestFrame | KokoMcpCancelFrame = frame;
  let proposalRequestId = "";
  if (frame.type === "mcp.request") {
    if (invalidateChenSqlAiContext(session.paneId) || (session as ChenSqlAiRuntimeSession).requestInvalidated) return;
    const request = frame as KokoMcpRequestFrame;
    const context = session.requestContext;
    if (!context) throw new ChenSqlAiClientError("invalid_context", "An active SQL editor context is required");
    const operation = currentOperation(session);
    const verifiedContext = operation === "repair" ? context : { ...context, lastError: null };
    const metadata = isRecord(request.data.params._meta) ? request.data.params._meta : {};
    outgoing = {
      ...request,
      data: {
        ...request.data,
        params: {
          ...request.data.params,
          _meta: {
            ...metadata,
            [SQL_CONTEXT_META_KEY]: verifiedContext,
            [SQL_OPERATION_META_KEY]: operation
          }
        }
      }
    };
    if (String(request.data.params.name || "") === "propose_sql") {
      proposalRequestId = String(request.data.id);
      session.proposalRequestIds.set(proposalRequestId, {
        toolCallId: sqlToolCallId(request),
        runId: session.agent.state.activeRunId
      });
    }
  } else {
    cancelPendingSqlProposal(session, String(frame.data.params.requestId));
  }
  if (!session.sendFrame(kokoMcpWireMessage(outgoing))) {
    if (proposalRequestId) session.proposalRequestIds.delete(proposalRequestId);
    throw new ChenSqlAiClientError("unavailable", "Chen SQL tools are unavailable");
  }
}

function createSession(
  paneId: string,
  sendFrame: ChenSqlAiFrameSender,
  contextProvider: () => ChenSqlEditorContext | null,
  proposalApplier: (proposal: ChenSqlProposal) => ChenSqlProposalApplyResult
) {
  let session: ChenSqlAiSession;
  const transport = markRaw(new ChenSqlAiTransport(() => session));
  const relay = markRaw(
    new AgentToolRelay({
      resourceSessionId: () => session.resourceSessionId,
      revision: () => session.agent.state.revision || 1,
      sendFrame: (frame) => sendToolFrame(session, frame)
    })
  );
  const agent = markRaw(
    useAgentSession({
      domain: "sql",
      relay,
      messageMetadata: () => ({ domain: "sql", targetId: paneId, operation: currentOperation(session) }),
      shouldHandleEvent: (event) => acceptSqlAgentEvent(session, event),
      onMessage: (message) => {
        if (sessions.get(paneId) === session) handleChenSqlAiMessage(paneId, message);
      },
      onAvailability: (available) => {
        if (session) session.enabled = available;
      },
      onApprovalMode: (mode) => {
        if (session) session.approvalMode = mode;
      },
      onInputLock: (locked) => {
        if (session) session.inputLocked = locked;
      },
      onHistoryReset: () => {
        if (!session) return;
        transport.disconnect();
        session.chat.messages.value = [];
        session.taskActive = false;
        session.inputLocked = false;
        session.metadataApproval = null;
        session.decisions.clear();
        session.executionOverrides.clear();
        session.expansionOverrides.clear();
        session.proposalDecisions.clear();
        session.proposalRequestIds.clear();
        session.closedProposalRequestIds.clear();
        session.pendingProposalCalls.clear();
        session.requestContext = null;
        const runtime = session as ChenSqlAiRuntimeSession;
        runtime.requestEpoch++;
        runtime.requestInvalidated = false;
        runtime.closedRunIds.clear();
        runtime.nextRequestTargetsEditor = false;
        session.runtimeStatus = "";
        session.runtimeStatusCode = "";
        session.runtimeState = "";
        session.runtimeExecution = "";
        session.requestStartedAt = 0;
        session.timing = emptyChenSqlAiTiming();
        session.errorCode = "";
        session.errorText = "";
      },
      onUnavailable: (cause) => {
        if (!session) return;
        session.enabled = false;
        session.taskActive = false;
        closeSqlInteractions(session, "cancelled");
        session.errorCode = "agent_unavailable";
        session.errorText = cause.message;
        transport.disconnect();
      }
    })
  );
  const chatScope = effectScope(true);
  const chat = markRaw(
    chatScope.run(() =>
      useChat<ChenSqlAiChatMessage>({
        id: `chen-sql:${paneId}`,
        transport,
        generateId: () => createChenSqlAiMessageId("message"),
        onError: (cause) => {
          if (
            sessions.get(paneId) !== session ||
            (session as ChenSqlAiRuntimeSession).requestInvalidated ||
            (cause instanceof ChenSqlAiClientError &&
              cause.requestEpoch !== undefined &&
              cause.requestEpoch !== (session as ChenSqlAiRuntimeSession).requestEpoch)
          )
            return;
          finishChenSqlAiTiming(session);
          session.taskActive = false;
          session.inputLocked = false;
          session.runtimeStatus = "";
          session.runtimeStatusCode = "";
          session.runtimeState = "idle";
          closeSqlInteractions(session, "cancelled");
          session.errorCode = cause instanceof ChenSqlAiClientError ? cause.code : "failed";
          session.errorText = cause.message;
        }
      })
    )!
  );

  session = reactive({
    kind: "sql",
    paneId,
    sendFrame,
    terminalId: "",
    resourceSessionId: "",
    agent,
    chat,
    enabled: false,
    approvalMode: "auto",
    provider: "",
    model: "",
    backgroundExec: false,
    backgroundReason: "",
    backgroundReasonCode: "",
    approvalThreshold: 4,
    executionMode: "draft_only",
    inputLocked: false,
    taskActive: false,
    activeOperation: "generate",
    nextRequestTargetsEditor: false,
    requestEpoch: 0,
    requestInvalidated: false,
    applyingProposal: false,
    closedRunIds: new Set<string>(),
    draft: "",
    runtimeStatus: "",
    runtimeStatusCode: "",
    runtimeState: "",
    runtimeExecution: "",
    requestStartedAt: 0,
    timing: emptyChenSqlAiTiming(),
    errorCode: "",
    errorText: "",
    metadataApproval: null,
    decisions: new Set<string>(),
    executionOverrides: new Map<string, string>(),
    expansionOverrides: new Map<string, boolean>(),
    proposalDecisions: new Map<string, ChenSqlProposalDecision>(),
    proposalRequestIds: new Map<string, ChenSqlProposalRequest>(),
    closedProposalRequestIds: new Set<string>(),
    pendingProposalCalls: new Map<string, PendingChenSqlProposalCall>(),
    requestContext: null,
    supportsSelectedTable: false,
    contextProvider: markRaw(contextProvider),
    proposalApplier: markRaw(proposalApplier),
    targetNextRequestToEditor: () => {
      (session as ChenSqlAiRuntimeSession).nextRequestTargetsEditor = true;
    },
    request: async (operation: ChenSqlAiOperation, question: string, target?: "editor") => {
      const text = question.trim();
      if (!text) throw new ChenSqlAiClientError("invalid_message", "SQL AI requires a user message");
      if (session.taskActive) throw new ChenSqlAiClientError("response_active", "Another SQL AI request is active");
      const context = session.contextProvider();
      if (!context) throw new ChenSqlAiClientError("invalid_context", "An active SQL editor context is required");
      const previous = chatRequests.get(session);
      if (previous) {
        if (!(session as ChenSqlAiRuntimeSession).requestInvalidated)
          throw new ChenSqlAiClientError("response_active", "Another SQL AI request is active");
        // Drain the cancelled SDK job before starting another one. Stream closure
        // releases its HTTP wait, so this does not wait for a late network reply.
        await previous.catch(() => undefined);
        if (session.taskActive || chatRequests.has(session))
          throw new ChenSqlAiClientError("response_active", "Another SQL AI request is active");
        if (sessions.get(paneId) !== session || !sameSqlRequestContext(context, session.contextProvider()))
          throw new ChenSqlAiClientError("invalid_context", "SQL editor changed while starting the request");
      }
      const targetEditor = target === "editor" || (session as ChenSqlAiRuntimeSession).nextRequestTargetsEditor;
      (session as ChenSqlAiRuntimeSession).nextRequestTargetsEditor = false;
      const runtime = session as ChenSqlAiRuntimeSession;
      runtime.requestEpoch++;
      runtime.requestInvalidated = false;
      session.requestContext = bindChenSqlProposalTarget(context, targetEditor);
      (session as ChenSqlAiRuntimeSession).activeOperation = operation;
      session.errorCode = "";
      session.errorText = "";
      session.chat.clearError();
      const pending = session.chat.sendMessage({ text, metadata: { domain: "sql", targetId: paneId, operation } });
      chatRequests.set(session, pending);
      try {
        await pending;
      } finally {
        if (chatRequests.get(session) === pending) chatRequests.delete(session);
      }
    },
    cancelActive: () => {
      const runtime = session as ChenSqlAiRuntimeSession;
      runtime.requestEpoch++;
      runtime.requestInvalidated = true;
      session.requestContext = null;
      closeSqlInteractions(session, "cancelled");
      toolRelays.get(session)?.cancelPending("sql_context_cancelled");
      toolRelays.get(session)?.reset();
      const epoch = runtime.requestEpoch;
      void session.agent.actions.cancel().catch((cause) => {
        if (sessions.get(paneId) !== session || epoch !== runtime.requestEpoch) return;
        session.errorCode = "cancel_failed";
        session.errorText = cause instanceof Error ? cause.message : "Failed to cancel SQL AI request";
      });
      session.chat.stop();
    },
    resolveMetadataApproval: (decision: ChenSqlMetadataApprovalDecision) => {
      const approval = session.metadataApproval;
      if (!approval || approval.resolving || (approval.expiresAt !== undefined && approval.expiresAt <= Date.now()))
        return;
      approval.resolving = true;
      void session.agent.actions
        .resolveApproval(approval.approvalId, decision === "reject" ? "reject" : "approve")
        .catch((cause) => {
          approval.resolving = false;
          session.errorCode = "approval_failed";
          session.errorText = cause instanceof Error ? cause.message : "Failed to resolve metadata approval";
        });
    },
    applyProposal: (toolCallId: string) => acceptSqlProposal(session, toolCallId),
    rejectProposal: (toolCallId: string) => rejectSqlProposal(session, toolCallId)
  }) as ChenSqlAiSession;
  transports.set(session, transport);
  toolRelays.set(session, relay);
  chatScopes.set(session, chatScope);
  return session;
}

export function registerChenSqlAiSession(
  paneId: string,
  sendFrame: ChenSqlAiFrameSender,
  contextProvider: () => ChenSqlEditorContext | null,
  proposalApplier: (proposal: ChenSqlProposal) => ChenSqlProposalApplyResult
) {
  if (!paneId) return null;
  const existing = sessions.get(paneId);
  if (existing?.sendFrame === sendFrame) {
    existing.contextProvider = markRaw(contextProvider);
    existing.proposalApplier = markRaw(proposalApplier);
    return existing;
  }
  if (existing) unregisterChenSqlAiSession(paneId);
  const session = createSession(paneId, sendFrame, contextProvider, proposalApplier);
  sessions.set(paneId, session);
  return session;
}

export function unregisterChenSqlAiSession(paneId: string, sendFrame?: ChenSqlAiFrameSender) {
  const session = sessions.get(paneId);
  if (!session || (sendFrame && session.sendFrame !== sendFrame)) return;
  transports.get(session)?.disconnect();
  void session.agent.actions.dispose();
  chatScopes.get(session)?.stop();
  transports.delete(session);
  chatScopes.delete(session);
  sessions.delete(paneId);
}

export function getChenSqlAiSession(paneId: string) {
  return sessions.get(paneId) || null;
}

export function handleChenSqlAiWireMessage(paneId: string, value: unknown) {
  const session = sessions.get(paneId);
  const frame = parseKokoMcpFrame(value);
  if (!session || !frame) return false;
  if (frame.type === "mcp.manifest") {
    if (frame.data.profile !== "sql") return false;
    session.resourceSessionId = frame.resource_session_id;
    session.supportsSelectedTable = frame.data.context?.supports_selected_table === true;
    void session.agent.actions.attachManifest(manifestFromFrame(frame)).catch((cause) => {
      session.enabled = false;
      session.errorCode = "agent_unavailable";
      session.errorText = cause instanceof Error ? cause.message : "Failed to create SQL AI session";
    });
    return true;
  }
  if (frame.resource_session_id !== session.resourceSessionId) return false;
  if (invalidateChenSqlAiContext(paneId) || (session as ChenSqlAiRuntimeSession).requestInvalidated) return true;
  const epoch = (session as ChenSqlAiRuntimeSession).requestEpoch;
  if (frame.type === "mcp.response") {
    const requestId = String(frame.data.id);
    if (session.closedProposalRequestIds.has(requestId)) return true;
    if ([...session.pendingProposalCalls.values()].some((pending) => pending.requestId === requestId)) return true;
    const request = session.proposalRequestIds.get(requestId);
    const toolCallId = request?.toolCallId || "";
    const proposalResult = sqlProposalResult(frame);
    if (toolCallId && proposalResult) {
      session.proposalRequestIds.delete(requestId);
      session.pendingProposalCalls.set(toolCallId, {
        runId: request!.runId,
        requestId,
        resourceSessionId: frame.resource_session_id,
        proposal: proposalResult.proposal
      });
      presentSqlProposal(session, toolCallId, proposalResult.proposal, proposalResult.analysis);
      return true;
    }
    if (toolCallId) session.proposalRequestIds.delete(requestId);
  } else if (frame.type === "mcp.cancel_result") {
    cancelPendingSqlProposal(session, String(frame.data.id));
  }
  void session.agent.actions.receiveKokoFrame(frame).catch((cause) => {
    if (sessions.get(paneId) !== session || epoch !== (session as ChenSqlAiRuntimeSession).requestEpoch) return;
    session.errorCode = "tool_result_failed";
    session.errorText = cause instanceof Error ? cause.message : "Failed to deliver SQL AI tool result";
  });
  return true;
}

export function handleChenSqlAiError(paneId: string, data: ChenSqlAiEventData) {
  const session = sessions.get(paneId);
  if (!session) return;
  session.enabled = false;
  session.taskActive = false;
  session.inputLocked = false;
  session.errorCode = String(data.code || "failed");
  session.errorText = String(data.message || "SQL AI failed");
  finishChenSqlAiTiming(session);
  session.runtimeStatus = "";
  session.runtimeStatusCode = "";
  session.runtimeState = "idle";
  closeSqlInteractions(session, "cancelled");
  transports.get(session)?.disconnect();
}

export function handleChenSqlAiMessage(paneId: string, value: unknown) {
  const session = sessions.get(paneId);
  if (!session || !isChenSqlAiChatMessage(value)) return;
  const message = value;
  const transport = transports.get(session);
  const { runFinished } = agentChatEventLifecycle(message);
  const runtime = session as ChenSqlAiRuntimeSession;
  const runId = String(message.metadata?.agentRunId || "");
  invalidateChenSqlAiContext(paneId);
  const capability = partData(message, "data-capability");
  if (runtime.requestInvalidated && !capability) {
    rememberClosedSqlRun(session, runId);
    if (runFinished || partData(message, "data-error")) {
      // An invalidated run may settle its existing tool rows, but must never
      // append its old SQL, proposal or assistant text to the current editor.
      const parts = message.parts.flatMap((part): ChenSqlAiChatMessage["parts"] => {
        if (part.type !== "data-agent-tool" || !isRecord(part.data) || part.data.status !== "unknown") return [];
        const { toolCallId } = part.data;
        return typeof toolCallId === "string"
          ? [{ type: part.type, data: { toolCallId, domain: "sql", status: "unknown" } }]
          : [];
      });
      if (parts.length) {
        // stop() closes the transport before the SDK flushes its queued tool.call.
        // Append the final statuses after that flush, without touching a newer stream.
        const append = () => {
          if (sessions.get(paneId) === session && runtime.closedRunIds.has(runId)) {
            session.chat.messages.value = [...session.chat.messages.value, { ...message, parts }];
          }
        };
        const pending = chatRequests.get(session);
        if (pending) void pending.then(append, append);
        else append();
      }
      session.taskActive = false;
      session.inputLocked = false;
      session.runtimeStatus = "";
      session.runtimeStatusCode = "";
      session.runtimeState = "idle";
      finishChenSqlAiTiming(session);
      transport?.finish();
    }
    return;
  }
  if (runId && runtime.closedRunIds.has(runId)) return;

  if (capability) {
    session.enabled = Boolean(capability.enabled);
    if (!session.enabled) closeSqlInteractions(session, "cancelled");
  }
  const inputLock = partData(message, "data-input-lock");
  if (inputLock) session.inputLocked = Boolean(inputLock.locked);

  const approval = partData(message, "data-approval");
  if (approval?.resolved === true) {
    if (session.metadataApproval?.approvalId === String(approval.approvalId || approval.id || "")) {
      session.metadataApproval = null;
    }
  } else if (String(approval?.tool || "") === "inspect_schema") {
    const argumentsValue = isRecord(approval?.arguments) ? approval.arguments : {};
    const context = session.requestContext || session.contextProvider();
    const query = String(argumentsValue.query || "").slice(0, 1024);
    const tables = boundedStringArray(argumentsValue.tables, 8);
    if (!query.trim() && !tables.length && context?.workspaceTabKind === "data-view" && context.table)
      tables.push(context.table);
    const expiresAt = Date.parse(String(approval?.expires_at || ""));
    session.metadataApproval = {
      approvalId: String(approval?.approvalId || approval?.id || ""),
      requestId: String(approval?.runId || ""),
      toolCallId: String(approval?.toolCallId || ""),
      provider: session.provider,
      model: session.model,
      database: String(context?.database || ""),
      schema: String(argumentsValue.schema || context?.schema || "").slice(0, 1024),
      tables,
      query,
      discovery: query === "*",
      maxMatches: 100,
      followUpTableLimit: 8,
      dataCategories: [...SQL_METADATA_CATEGORIES],
      expandedScope: query === "*" || Boolean(query && !tables.length),
      expiresInSeconds: Number.isFinite(expiresAt) ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : undefined,
      resolving: false
    };
    session.runtimeStatusCode = "approval";
    session.runtimeState = "running";
    session.runtimeExecution = "inspect_schema";
  }

  const progress = partData(message, "data-progress");
  const runtimeState = String(progress?.state || "");
  if (progress) {
    session.runtimeStatus = String(progress.text || "");
    session.runtimeStatusCode = String(progress.code || "");
    session.runtimeState = runtimeState;
    session.runtimeExecution = String(progress.tool_name || progress.name || progress.tool || "");
    updateChenSqlAiTiming(session, progress);
    if (runtimeState && !runFinished) session.taskActive = true;
  }
  if (runFinished) {
    rememberClosedSqlRun(session, runId);
    closeSqlInteractions(
      session,
      ["run_timeout", "approval_expired"].includes(String(progress?.code || "")) ? "expired" : "cancelled",
      String(message.metadata?.agentRunId || "") || undefined
    );
    session.taskActive = false;
    session.inputLocked = false;
    finishChenSqlAiTiming(session);
  }
  const runtimeError = partData(message, "data-error");
  if (runtimeError) {
    rememberClosedSqlRun(session, runId);
    closeSqlInteractions(session, "cancelled", String(message.metadata?.agentRunId || "") || undefined);
    session.taskActive = false;
    session.inputLocked = false;
    session.errorCode = String(runtimeError.code || "failed");
    session.errorText = String(runtimeError.message || "SQL AI failed");
  }

  if (!transport?.receive(message)) {
    session.chat.messages.value = [...session.chat.messages.value, message];
  }
  if (!session.enabled || runtimeError || runFinished) {
    transport?.finish();
  }
}

function emptyChenSqlAiTiming(): ChenSqlAiTiming {
  return {
    durationMs: 0,
    clientDurationMs: 0,
    rounds: 0,
    round: 0,
    maximumRound: 0,
    modelRequests: 0,
    modelDurationMs: 0,
    toolCalls: 0,
    toolDurationMs: 0,
    queueDurationMs: 0,
    tool: ""
  };
}

function updateChenSqlAiTiming(session: ChenSqlAiSession, data: ChenSqlAiEventData) {
  const next = { ...session.timing };
  const numberKeys: Exclude<keyof ChenSqlAiTiming, "tool">[] = [
    "durationMs",
    "clientDurationMs",
    "rounds",
    "round",
    "maximumRound",
    "modelRequests",
    "modelDurationMs",
    "toolCalls",
    "toolDurationMs",
    "queueDurationMs"
  ];
  for (const key of numberKeys) {
    if (data[key] === undefined) continue;
    const number = Number(data[key]);
    if (Number.isFinite(number) && number >= 0) next[key] = number;
  }
  if (data.tool !== undefined) next.tool = String(data.tool || "");
  session.timing = next;
}

function finishChenSqlAiTiming(session: ChenSqlAiSession) {
  if (session.requestStartedAt <= 0) return;
  session.timing.clientDurationMs = Math.max(session.timing.clientDurationMs, Date.now() - session.requestStartedAt);
  session.requestStartedAt = 0;
}

function partData(message: ChenSqlAiChatMessage, type: string) {
  const part = message.parts.find((candidate) => candidate.type === type);
  return part && "data" in part ? (part.data as ChenSqlAiEventData) : undefined;
}

function boundedStringArray(value: unknown, maximum: number) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maximum).map((item) => String(item).slice(0, 1024));
}

function isChenSqlAiChatMessage(value: unknown): value is ChenSqlAiChatMessage {
  if (!isRecord(value) || typeof value.id !== "string") return false;
  if ((value.role !== "user" && value.role !== "assistant") || !Array.isArray(value.parts)) return false;
  return value.parts.every((part) => {
    if (!isRecord(part) || typeof part.type !== "string") return false;
    return part.type === "text" ? typeof part.text === "string" : part.type.startsWith("data-") && "data" in part;
  });
}

export function createChenSqlAiMessageId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
