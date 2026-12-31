import type { UseChatHelpers } from "@ai-sdk/vue";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import type { EffectScope } from "vue";
import type {
  AgentApprovalDecision,
  AgentApprovalMode,
  AgentMcpManifest,
  KokoMcpCancelFrame,
  KokoMcpCancelResultFrame,
  KokoMcpRequestFrame,
  KokoMcpResponseFrame
} from "#koko/composables/agent/types";
import type { AgentSessionController } from "#koko/composables/agent/useAgentSession";
import type { ConnectionFormInfo } from "~/composables/useAssetConnection";
import type { AssetItem, ConnectionInfo, PermedAccount, PermedProtocol } from "~/types";
import { useChat } from "@ai-sdk/vue";
import { effectScope, markRaw, reactive, shallowReactive, watch } from "vue";
import {
  agentChatEventLifecycle,
  agentChatStreamMessage,
  agentChatTextId,
  agentEventLifecycle,
  closeAgentChatText
} from "#koko/composables/agent/agentChatStream";
import type { DesktopAction } from "~/lion/workspaces/desktopComputerUse";
import type { WorkspaceDesktopTarget } from "./workspaceDesktopTools";
import { desktopConversationKey, desktopTarget, sameDesktopConnection, desktopTools } from "./workspaceDesktopTools";
import { uploadDesktopScreen } from "#koko/composables/agent/agentClient";
import { AgentToolRelay } from "#koko/composables/agent/agentToolRelay";
import { AGENT_MCP_BINDING_META_KEY, AGENT_PROTOCOL_VERSION, isRecord } from "#koko/composables/agent/types";
import { useAgentSession } from "#koko/composables/agent/useAgentSession";
import { getKokoTerminalAiSession } from "#koko/composables/terminal/useTerminalAiSessions";
import type { WorkspaceTerminalTask } from "~/composables/useWorkspaceTerminalTasks";
import {
  createWorkspaceTerminalTasks,
  resolveWorkspaceTerminalTarget,
  workspaceTerminalTools
} from "~/composables/useWorkspaceTerminalTasks";
import type { WorkspacePane } from "~/composables/useWorkspaceTabs";
import {
  WorkspaceOperationError,
  localShellOperationTools,
  workspaceOperationTools,
  validateWorkspaceToolArguments,
  executeWorkspaceOperation,
  useWorkspaceAssistantTools,
  requireWorkspaceEmptyPane
} from "~/composables/useWorkspaceAssistantTools";
import { useConnectMethods, isConnectMethodAvailable } from "~/composables/useConnectMethods";
import { getAssetDetailRequest } from "~/composables/useApiRequest";
import { useConnectionLauncher } from "~/composables/useConnectionLauncher";
import { useWorkspaceTabs } from "~/composables/useWorkspaceTabs";
import { useWorkspaceUiAutomation, WorkspaceUiAutomationError } from "~/composables/useWorkspaceUiAutomation";
import { desktopModelErrorKey } from "~/shared/desktopModelCheck";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { isDesktopRuntime } from "~/utils/runtime";

export const DEFAULT_WORKSPACE_ASSISTANT_SCOPE = "global";
const WORKSPACE_TOOL_REVISION = 4;
const CONNECTION_PLAN_TTL_MS = 5 * 60_000;
const CONNECTION_PLAN_LIMIT = 8;
const COMPLETED_INVOCATION_LIMIT = 256;

export type WorkspaceAssistantEventData = Record<string, any>;
export type WorkspaceAssistantChatMessage = UIMessage<
  WorkspaceAssistantEventData,
  Record<string, WorkspaceAssistantEventData>
>;

interface WorkspaceConnectionPlan {
  id: string;
  digest: string;
  expiresAt: number;
  organizationId: string;
  contextKey: string;
  uiRevision: number;
  assetId: string;
  assetName: string;
  protocol: string;
  connectMethod: string;
  targetPane?: WorkspacePane;
  accountIdentity: string;
  personalCredentialIdentity: string;
  state: "ready" | "connecting" | "consumed";
}

interface WorkspaceSearchGuard {
  candidateIds: Set<string>;
  candidateCount: number;
  ambiguityPending: boolean;
}

export function workspaceAssistantSearchDecision(ambiguityPending: boolean, candidateCount: number) {
  const count = Math.max(0, Math.floor(candidateCount));
  const pending = ambiguityPending || count > 1;
  return {
    ambiguityPending: pending,
    selectionRequired: pending,
    status: count === 0 ? "no_matches" : pending ? "selection_required" : "match_found"
  } as const;
}

export function workspaceAssistantNeedsAssetSelection(
  guard: Pick<WorkspaceSearchGuard, "ambiguityPending" | "candidateCount">,
  hasValidUserSelection: boolean
) {
  return (guard.ambiguityPending || guard.candidateCount > 1) && !hasValidUserSelection;
}

export function workspaceAssistantPlanExpired(expiresAt: number, now = Date.now()) {
  return expiresAt <= now;
}

export function workspaceAssistantClaimConnectionPlan(plan: { state: string }) {
  if (plan.state !== "ready") return false;
  plan.state = "connecting";
  return true;
}

export function workspaceAssistantPreparationInvalidReason(input: {
  aborted: boolean;
  expectedOrganizationId: string;
  currentOrganizationId: string;
  expectedContextKey: string;
  currentContextKey: string;
  expectedUiRevision: number;
  currentUiRevision: number;
}) {
  if (input.aborted) return "aborted";
  if (input.currentOrganizationId !== input.expectedOrganizationId) return "organization_changed";
  if (input.currentContextKey !== input.expectedContextKey) return "context_changed";
  if (input.currentUiRevision !== input.expectedUiRevision) return "stale_ui";
  return "";
}

interface WorkspaceInvocation {
  fingerprint: string;
  promise: Promise<Record<string, unknown>>;
}

interface WorkspaceToolRuntime extends WorkspaceAssistantRuntime {
  automation: ReturnType<typeof useWorkspaceUiAutomation>;
  launcher: ReturnType<typeof useConnectionLauncher>;
  tabs: ReturnType<typeof useWorkspaceTabs>;
  userInfoStore: ReturnType<typeof useUserInfoStore>;
  submission?: { messageId: string; runId: string; cancelled: boolean };
  pendingUpdate?: Promise<unknown>;
  desktop:
    | (WorkspaceDesktopTarget & {
        sessionRevision: number;
        lock?: { inputRevision: number; unlock: () => void };
        panelId: string;
        registrations: Record<string, string>;
        frameId: string;
        busy: boolean;
        outcomeUnknown?: boolean;
      })
    | null;
  plans: Map<string, WorkspaceConnectionPlan>;
  invocations: Map<string, WorkspaceInvocation>;
  invocationOrder: string[];
  activeCalls: Map<string, AbortController>;
  searchGuard: WorkspaceSearchGuard;
}

interface WorkspaceAssistantRuntime {
  operations: ReturnType<typeof useWorkspaceAssistantTools>;
  methods: ReturnType<typeof useConnectMethods>;
  automation: ReturnType<typeof useWorkspaceUiAutomation>;
  launcher: ReturnType<typeof useConnectionLauncher>;
  tabs: ReturnType<typeof useWorkspaceTabs>;
  userInfoStore: ReturnType<typeof useUserInfoStore>;
}

export interface WorkspaceAssistantSession {
  kind: "workspace";
  tabId: string;
  target: string;
  runTarget: string;
  runContext: Record<string, unknown> | null;
  terminalTasks: WorkspaceTerminalTask[];
  scopeId: string;
  organizationId: string;
  contextKey: string;
  agent: AgentSessionController;
  chat: UseChatHelpers<WorkspaceAssistantChatMessage>;
  enabled: boolean;
  approvalMode: AgentApprovalMode;
  desktopApproval?: { key: string; mode: AgentApprovalMode };
  inputLocked: boolean;
  taskActive: boolean;
  draft: string;
  runtimeState: string;
  runError?: WorkspaceAssistantEventData;
  errorCode: string;
  errorText: string;
}

export function workspaceAssistantMessages(session: Pick<WorkspaceAssistantSession, "chat"> | null | undefined) {
  return session ? [...session.chat.messages.value] : [];
}

class WorkspaceAssistantError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "WorkspaceAssistantError";
  }
}

interface ActiveResponse {
  controller: ReadableStreamDefaultController<UIMessageChunk>;
  started: boolean;
  openTextIds: Set<string>;
  abortSignal?: AbortSignal;
  abortHandler?: () => void;
}

interface PendingChatDispatch {
  resolve: () => void;
  reject: (error: Error) => void;
}

class WorkspaceAssistantTransport implements ChatTransport<WorkspaceAssistantChatMessage> {
  private activeResponse: ActiveResponse | null = null;
  private readonly pendingDispatches: PendingChatDispatch[] = [];

  constructor(private readonly getSession: () => WorkspaceAssistantSession) {}

  sendMessages: ChatTransport<WorkspaceAssistantChatMessage>["sendMessages"] = async ({ messages, abortSignal }) => {
    const dispatch = this.pendingDispatches.shift();
    const session = this.getSession();
    if (!session.enabled || !session.agent.state.available) {
      const error = new WorkspaceAssistantError("unavailable", "Workspace Assistant is unavailable");
      dispatch?.reject(error);
      throw error;
    }
    if (this.activeResponse) {
      const error = new WorkspaceAssistantError("response_active", "Another Workspace Assistant request is active");
      dispatch?.reject(error);
      throw error;
    }

    const message = messages.at(-1);
    if (!message || message.role !== "user") {
      const error = new WorkspaceAssistantError("invalid_message", "Workspace Assistant requires a user message");
      dispatch?.reject(error);
      throw error;
    }

    let response: ActiveResponse | null = null;
    try {
      let controller!: ReadableStreamDefaultController<UIMessageChunk>;
      const stream = new ReadableStream<UIMessageChunk>({
        start(streamController) {
          controller = streamController;
        },
        cancel: () => {
          if (response) this.clear(response);
        }
      });
      response = { controller, started: false, openTextIds: new Set(), abortSignal };
      this.activeResponse = response;
      const abortHandler = () => this.finish(response!);
      if (abortSignal) {
        response.abortHandler = abortHandler;
        abortSignal.addEventListener("abort", abortHandler, { once: true });
      }
      if (abortSignal?.aborted) throw new DOMException("Workspace Assistant request was aborted", "AbortError");

      session.taskActive = true;
      await session.agent.actions.sendMessage({
        ...message,
        metadata: { ...message.metadata, domain: "workspace", targetId: session.scopeId }
      });
      dispatch?.resolve();
      return stream;
    } catch (cause) {
      const error =
        cause instanceof WorkspaceAssistantError
          ? cause
          : new WorkspaceAssistantError(
              "send_failed",
              cause instanceof Error ? cause.message : "Failed to send Workspace Assistant request"
            );
      dispatch?.reject(error);
      if (response) this.fail(response, error);
      throw error;
    }
  };

  reconnectToStream: ChatTransport<WorkspaceAssistantChatMessage>["reconnectToStream"] = async () => null;

  receive(message: WorkspaceAssistantChatMessage) {
    const response = this.activeResponse;
    if (!response || message.role !== "assistant") return false;
    if (!response.started) {
      response.controller.enqueue({ type: "start", messageId: message.id, messageMetadata: message.metadata });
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
      if (part.type.startsWith("data-") && "data" in part) {
        closeAgentChatText(response);
        response.controller.enqueue({ type: part.type, id: `${message.id}-${index}`, data: part.data });
      }
    }
    return true;
  }

  finish(response = this.activeResponse) {
    if (!response) return;
    closeAgentChatText(response);
    if (response.started) response.controller.enqueue({ type: "finish", finishReason: "stop" });
    response.controller.close();
    this.clear(response);
  }

  disconnect() {
    const error = new WorkspaceAssistantError("unavailable", "Workspace Assistant session disconnected");
    for (const dispatch of this.pendingDispatches.splice(0)) dispatch.reject(error);
    this.finish();
  }

  waitForNextDispatch() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    this.pendingDispatches.push({ resolve, reject });
    return promise;
  }

  cancelPendingDispatch(error: Error) {
    this.pendingDispatches.shift()?.reject(error);
  }

  private fail(response: ActiveResponse, error: Error) {
    response.controller.error(error);
    this.clear(response);
  }

  private clear(response: ActiveResponse) {
    if (response.abortSignal && response.abortHandler) {
      response.abortSignal.removeEventListener("abort", response.abortHandler);
    }
    if (this.activeResponse === response) this.activeResponse = null;
  }
}

const sessions = shallowReactive(new Map<string, WorkspaceAssistantSession>());
const transports = new WeakMap<WorkspaceAssistantSession, WorkspaceAssistantTransport>();
const chatScopes = new WeakMap<WorkspaceAssistantSession, EffectScope>();
const runtimes = new WeakMap<WorkspaceAssistantSession, WorkspaceToolRuntime>();
const terminalManagers = new WeakMap<WorkspaceAssistantSession, ReturnType<typeof createWorkspaceTerminalTasks>>();

export function useWorkspaceAssistantRuntime(): WorkspaceAssistantRuntime {
  return {
    operations: useWorkspaceAssistantTools(),
    methods: useConnectMethods(),
    automation: useWorkspaceUiAutomation(),
    launcher: useConnectionLauncher(),
    tabs: useWorkspaceTabs(),
    userInfoStore: useUserInfoStore()
  };
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};

const readOnlyNonIdempotentAnnotations = {
  ...readOnlyAnnotations,
  idempotentHint: false
};

export function workspaceAssistantManifest(
  resourceSessionId: string,
  context: {
    scopeId: string;
    organizationId: string;
    uiRevision: number;
    tabId?: string;
    localShell?: boolean;
    desktop?: boolean;
  }
): AgentMcpManifest {
  return {
    profile: "workspace",
    resourceSessionId,
    revision: WORKSPACE_TOOL_REVISION,
    context: {
      session_kind: "workspace",
      interaction_mode: "workspace_and_terminal_tasks",
      scope_id: context.scopeId,
      organization_id: context.organizationId,
      ui_revision: context.uiRevision,
      ...(context.tabId ? { tab_id: context.tabId } : {}),
      ...(context.localShell ? { local_shell_available: true } : {}),
      ...(context.desktop ? { desktop_available: true } : {})
    },
    tools: [
      ...workspaceOperationTools,
      ...workspaceTerminalTools,
      ...(context.localShell ? localShellOperationTools : []),
      ...(context.desktop ? desktopTools : []),
      {
        name: "get_asset_connection_options",
        description:
          "Revalidate an authorized asset and list credential-free protocol, account and connection method choices. Use only a choice explicitly specified by the user or the sole available choice. Does not connect.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["asset_id"],
          properties: { asset_id: { type: "string", minLength: 1, maxLength: 128 } }
        },
        annotations: readOnlyAnnotations
      },
      {
        name: "search_connectable_assets",
        title: "Search connectable assets",
        description:
          "Search current authorized assets and mirror results in the asset tree. Never merge recent/favorite references into candidates. Matches may include comments; candidate_count counts matching asset IDs, not all assets. Multiple matches require selection.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: {
            query: { type: "string", minLength: 1, maxLength: 256 },
            limit: { type: "integer", minimum: 1, maximum: 20, default: 10 }
          }
        },
        annotations: readOnlyAnnotations
      },
      {
        name: "prepare_asset_connection",
        title: "Prepare an asset connection",
        description:
          "Revalidate one authorized asset and prepare a short-lived local connection plan. Use protocol/account_id only when explicitly selected by the user or uniquely available; use connect_method from get_asset_connection_options. Optional pane_id must identify an empty pane. External client connections and missing choices open prefilled setup for user action. Never return credentials.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["asset_id"],
          properties: {
            asset_id: { type: "string", minLength: 1, maxLength: 128 },
            protocol: { type: "string", minLength: 1, maxLength: 64 },
            account_id: { type: "string", minLength: 1, maxLength: 256 },
            connect_method: { type: "string", minLength: 1, maxLength: 128 },
            pane_id: { type: "string", minLength: 1, maxLength: 1024 }
          }
        },
        annotations: readOnlyNonIdempotentAnnotations
      },
      {
        name: "connect_asset",
        title: "Connect an asset",
        description:
          "Consume an unexpired Luna-local connection plan after explicit approval and ask Luna's existing connection launcher to start the session. Use the returned pane_id with get_workspace_state (pane_id, wait_ms) to observe remote connection readiness; session_started alone is not proof of remote login. A plan is single-use and cannot be replayed.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["plan_id", "plan_digest", "asset_id", "protocol", "account_id", "connect_method"],
          properties: {
            plan_id: { type: "string", minLength: 1, maxLength: 160 },
            plan_digest: { type: "string", minLength: 16, maxLength: 160 },
            asset_id: { type: "string", minLength: 1, maxLength: 128 },
            asset_name: { type: "string", maxLength: 256 },
            protocol: { type: "string", minLength: 1, maxLength: 64 },
            account_id: { type: "string", minLength: 1, maxLength: 256 },
            connect_method: { type: "string", minLength: 1, maxLength: 128 }
          }
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        }
      }
    ]
  };
}

function boundedString(value: unknown, maximum: number) {
  return String(value ?? "")
    .trim()
    .slice(0, maximum);
}

function opaqueId(prefix: string) {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${random}`;
}

export function workspaceAssistantScopeId() {
  return opaqueId("workspace-scope");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function connectionPlanDigest(value: Record<string, unknown>) {
  const nonce = opaqueId("nonce");
  const input = new TextEncoder().encode(stableJson({ ...value, nonce }));
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // Desktop and supported browsers provide WebCrypto. This opaque verifier is
  // only a compatibility fallback and is still checked against the local plan.
  return opaqueId("workspace-verifier");
}

function choiceValue(value: unknown) {
  if (typeof value === "string") return value;
  if (isRecord(value)) return boundedString(value.name || value.value || value.label, 256);
  return "";
}

function normalizeCandidate(value: unknown) {
  if (!isRecord(value)) return null;
  const id = boundedString(value.id || value.assetId || value.asset_id, 128);
  if (!id) return null;
  return {
    id,
    name: boundedString(value.name, 256),
    address: boundedString(value.address, 256),
    platform: choiceValue(value.platform),
    zone: choiceValue(value.zone),
    category: choiceValue(value.category),
    type: choiceValue(value.type),
    is_active: value.isActive !== false && value.is_active !== false
  };
}

function uniqueProtocols(protocols: PermedProtocol[]) {
  const names = protocols
    .filter((protocol) => protocol?.public !== false)
    .map((protocol) => boundedString(protocol.name, 64).toLowerCase())
    .filter(Boolean);
  return [...new Set(names)];
}

export function workspaceAssistantConnectionChoices(asset: AssetItem, protocolValue = "", accountId = "") {
  const protocols = uniqueProtocols(asset.permedProtocols || []);
  const accounts = uniqueAccounts(asset.permedAccounts || []);
  const protocol = protocolValue
    ? protocols.find((value) => value === protocolValue.toLowerCase())
    : protocols.length === 1
      ? protocols[0]
      : undefined;
  const account = accountId
    ? accounts.find((value) => accountIdentity(value) === accountId)
    : accounts.length === 1
      ? accounts[0]
      : undefined;
  if (protocolValue && !protocol)
    throw new WorkspaceAssistantError("invalid_protocol", "The selected protocol is not authorized");
  if (accountId && !account)
    throw new WorkspaceAssistantError("invalid_account", "The selected account is not authorized");
  return { protocols, accounts, protocol, account };
}

function uniqueAccounts(accounts: PermedAccount[]) {
  const seen = new Set<string>();
  return accounts.filter((account) => {
    const key = accountIdentity(account);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function accountIdentity(account: PermedAccount) {
  return boundedString(account.id || account.alias || account.name || account.username, 256);
}

export function workspaceAssistantConnectionForUniqueAccount(
  protocol: string,
  account: PermedAccount,
  saved: ConnectionInfo | undefined
): ConnectionFormInfo | null {
  const alias = boundedString(account.alias, 64);
  const savedMatchesProtocol = saved?.protocol?.toLowerCase() === protocol;
  const base = {
    protocol,
    manualUsername: "",
    manualPassword: "",
    dynamicPassword: "",
    rememberSecret: false,
    rememberSelection: false,
    preserveStoredSelection: true,
    connectMethod: savedMatchesProtocol ? saved?.connectMethod || "" : "",
    connectOptions: savedMatchesProtocol ? { ...(saved?.connectOptions || {}) } : {},
    availableProtocols: [protocol]
  };
  if (!alias.startsWith("@")) {
    return {
      ...base,
      account: account.name,
      accountId: account.id,
      accountMode: "hosted"
    };
  }
  if (alias === "@ANON") return { ...base, account: "@ANON", accountMode: "anonymous" };
  if (alias === "@INPUT" && savedMatchesProtocol && saved?.personalCredentialId) {
    return {
      ...base,
      account: account.name || alias,
      accountMode: "manual",
      manualUsername: saved.manualUsername || "",
      personalCredentialId: saved.personalCredentialId,
      personalCredentialVersion: saved.personalCredentialVersion,
      personalCredentialSecretType: saved.personalCredentialSecretType || "password"
    };
  }
  if (alias === "@USER" && savedMatchesProtocol && saved?.rememberSecret && saved.dynamicPassword) {
    return {
      ...base,
      account: account.name || alias,
      accountMode: "dynamic",
      dynamicPassword: saved.dynamicPassword,
      rememberSecret: true
    };
  }
  return null;
}

// Keep credential references local; a changed selection requires a new connection plan.
export function workspaceAssistantPersonalCredentialIdentity(connection: ConnectionFormInfo) {
  return stableJson({
    id: connection.personalCredentialId || "",
    version: connection.personalCredentialVersion ?? null
  });
}

function currentOrganizationId(userInfoStore: ReturnType<typeof useUserInfoStore>) {
  return boundedString(userInfoStore.currentUser?.org?.id, 128);
}

function currentWorkspaceContextKey(userInfoStore: ReturnType<typeof useUserInfoStore>) {
  return stableJson({
    site: boundedString(userInfoStore.currentSite, 512),
    account_id: boundedString(userInfoStore.currentAccountId, 256),
    organization_id: currentOrganizationId(userInfoStore)
  });
}

async function loadAuthorizedAsset(assetId: string, runtime: WorkspaceToolRuntime): Promise<AssetItem> {
  const candidates = [
    runtime.automation.snapshot.value?.focusedAsset,
    ...(runtime.automation.snapshot.value?.candidates || [])
  ];
  const candidate = candidates.map(normalizeCandidate).find((item) => item?.id === assetId) || null;
  const organizationId = currentOrganizationId(runtime.userInfoStore);
  const detail = await getAssetDetailRequest(assetId, organizationId);
  const resolvedId = boundedString(detail.id || assetId, 128);
  if (resolvedId !== assetId)
    throw new WorkspaceAssistantError("asset_mismatch", "Authorized asset lookup was inconsistent");
  const protocols = (detail.permed_protocols || detail.permedProtocols || []) as PermedProtocol[];
  const accounts = (detail.permed_accounts || detail.permedAccounts || []) as PermedAccount[];
  return {
    id: resolvedId,
    name: boundedString(detail.name || candidate?.name, 256),
    address: boundedString(detail.address || candidate?.address, 256),
    org_id: boundedString(detail.org_id || organizationId, 128) || undefined,
    platform: choiceValue(detail.platform) || candidate?.platform || "",
    zone: choiceValue(detail.zone) || candidate?.zone || "",
    category: choiceValue(detail.category) || candidate?.category || "",
    type: choiceValue(detail.type) || candidate?.type || "",
    isActive: detail.is_active !== false && candidate?.is_active !== false,
    permedProtocols: protocols,
    permedAccounts: accounts,
    savedConnection: runtime.userInfoStore.getConnectionInfoForAsset(assetId) || undefined
  };
}

export function workspaceAssistantSearchCandidates(value: unknown) {
  if (!Array.isArray(value)) return [];
  const candidates = new Map<string, NonNullable<ReturnType<typeof normalizeCandidate>>>();
  for (const entry of value) {
    const candidate = normalizeCandidate(entry);
    if (candidate) candidates.set(candidate.id, candidate);
  }
  return [...candidates.values()];
}

function pruneConnectionPlans(runtime: WorkspaceToolRuntime, assetId = "", reserveSlot = false) {
  const now = Date.now();
  for (const [planId, plan] of runtime.plans) {
    if (
      plan.state === "consumed" ||
      plan.expiresAt <= now ||
      (assetId && plan.assetId === assetId && plan.state === "ready")
    ) {
      runtime.plans.delete(planId);
    }
  }
  if (reserveSlot) {
    for (const [planId, plan] of runtime.plans) {
      if (runtime.plans.size < CONNECTION_PLAN_LIMIT) break;
      if (plan.state === "ready") runtime.plans.delete(planId);
    }
  }
  if (reserveSlot && runtime.plans.size >= CONNECTION_PLAN_LIMIT) {
    throw new WorkspaceAssistantError("plan_limit", "Too many workspace connections are already starting");
  }
}

function assertWorkspacePreparationCurrent(
  runtime: WorkspaceToolRuntime,
  expectedOrganizationId: string,
  expectedContextKey: string,
  expectedUiRevision: number,
  signal: AbortSignal
) {
  const reason = workspaceAssistantPreparationInvalidReason({
    aborted: signal.aborted,
    expectedOrganizationId,
    currentOrganizationId: currentOrganizationId(runtime.userInfoStore),
    expectedContextKey,
    currentContextKey: currentWorkspaceContextKey(runtime.userInfoStore),
    expectedUiRevision,
    currentUiRevision: runtime.automation.uiRevision.value
  });
  if (reason === "aborted") throw new DOMException("Workspace connection preparation was cancelled", "AbortError");
  if (reason === "organization_changed") {
    throw new WorkspaceAssistantError("organization_changed", "The active organization changed during preparation");
  }
  if (reason === "context_changed") {
    throw new WorkspaceAssistantError("context_changed", "The active site or account changed during preparation");
  }
  if (reason === "stale_ui") {
    throw new WorkspaceAssistantError("stale_ui", "The workspace changed during connection preparation");
  }
}

async function executeDesktopTool(
  session: WorkspaceAssistantSession,
  runtime: WorkspaceToolRuntime,
  name: "desktop_read_screen" | "desktop_act",
  args: Record<string, unknown>,
  signal: AbortSignal,
  call: { toolCallId: string; runId: string; panelId: string },
  assertCurrent: () => void
) {
  const target = runtime.desktop;
  if (!target) throw new WorkspaceAssistantError("desktop_unavailable", "No desktop was bound to this request");
  const assertControl = () => {
    if (
      target.sessionRevision !== target.controller.getSessionRevision() ||
      (target.lock && target.lock.inputRevision !== target.controller.getInputRevision())
    )
      throw new WorkspaceAssistantError(
        "desktop_interrupted",
        `${
          target.outcomeUnknown ? "Earlier input may have taken effect. " : ""
        }Desktop control was interrupted. Stop all desktop tools, including screen reads. A new user request is required.`
      );
  };
  const assertDesktop = () => {
    assertCurrent();
    const pane = runtime.tabs.getTabById(session.tabId)?.panes.find((item) => item.id === target.paneId);
    if (
      !session.taskActive ||
      !runtime.userInfoStore.loggedIn ||
      session.runTarget !== "auto" ||
      !session.agent.state.available ||
      target.panelId !== call.panelId ||
      session.agent.state.agentSessionId !== call.panelId ||
      session.agent.state.registrationIds[name] !== target.registrations[name] ||
      runtime.submission?.runId !== call.runId ||
      !call.runId ||
      session.agent.state.activeRunId !== call.runId ||
      !call.toolCallId ||
      runtime.desktop !== target ||
      !sameDesktopConnection(target, desktopTarget(pane, session.organizationId))
    )
      throw new WorkspaceAssistantError("desktop_changed", "The bound desktop connection or assistant run changed");
    assertControl();
  };
  assertDesktop();
  if (target.busy)
    throw new WorkspaceAssistantError("desktop_busy", "Wait for the pending desktop operation to finish");
  if (name === "desktop_act" && target.outcomeUnknown)
    throw new WorkspaceAssistantError(
      "desktop_outcome_unknown",
      "Earlier input may have taken effect. Inspect the screen and wait for a new user request before acting."
    );
  if (name === "desktop_act" && (!target.frameId || args.frame_id !== target.frameId))
    throw new WorkspaceAssistantError("stale_frame", "Read the current screen and use its frame_id before acting");
  if (!target.lock) {
    const unlock = target.controller.lockInput(() => {
      if (runtime.desktop === target && sessions.get(session.scopeId) === session)
        interruptWorkspaceAssistant(session.scopeId);
    });
    if (!unlock) throw new WorkspaceAssistantError("desktop_busy", "Another request controls this desktop");
    target.lock = { inputRevision: target.controller.getInputRevision(), unlock };
  }
  target.frameId = "";
  target.busy = true;
  let actionCompleted = false;
  try {
    const frame =
      name === "desktop_act"
        ? await target.controller.act(String(args.frame_id), args.action as DesktopAction, signal)
        : await target.controller.capture(signal);
    actionCompleted = name === "desktop_act";
    assertDesktop();
    const frameRef = await uploadDesktopScreen(
      {
        ...call,
        organizationId: session.organizationId,
        site: runtime.userInfoStore.currentSite,
        accountId: runtime.userInfoStore.currentAccountId
      },
      frame.image,
      signal,
      assertDesktop
    );
    assertDesktop();
    target.frameId = frame.frameId;
    return { frame_ref: frameRef, frame_id: frame.frameId, width: frame.width, height: frame.height };
  } catch (cause) {
    if (actionCompleted || (cause instanceof Error && cause.message.startsWith("action_outcome_unknown:")))
      target.outcomeUnknown = true;
    if (signal.aborted) throw cause;
    assertControl();
    if (cause instanceof WorkspaceAssistantError && !actionCompleted) throw cause;
    const detail = cause instanceof Error ? cause.message.slice(0, 256) : "Desktop capture unavailable";
    throw new WorkspaceAssistantError(
      "desktop_failed",
      actionCompleted
        ? "The desktop action was sent, but its screenshot is unavailable. Read the screen and wait for a new user request."
        : detail
    );
  } finally {
    target.busy = false;
  }
}

async function executeWorkspaceTool(
  session: WorkspaceAssistantSession,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  call: { toolCallId: string; runId: string; panelId: string }
): Promise<Record<string, unknown>> {
  const runtime = runtimes.get(session);
  if (!runtime) throw new WorkspaceAssistantError("session_closed", "Workspace Assistant session is closed");
  const automation = runtime.automation;
  const scopedTabs = () => (session.tabId ? runtime.tabs.tabs.value.filter((tab) => tab.id === session.tabId) : []);
  const assertCurrent = () => {
    if (signal.aborted) throw new DOMException("Workspace tool call was cancelled", "AbortError");
    if (session.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore))
      throw new WorkspaceAssistantError("context_changed", "The active site, account or organization changed");
    if (session.tabId && !runtime.tabs.getTabById(session.tabId))
      throw new WorkspaceAssistantError("session_closed", "The workspace tab was closed");
  };
  assertCurrent();
  const localShell = scopedTabs().some((tab) => tab.panes.some((pane) => pane.protocol === "local-shell"));
  const definition = workspaceAssistantManifest("", {
    scopeId: session.scopeId,
    organizationId: session.organizationId,
    uiRevision: automation.uiRevision.value,
    tabId: session.tabId,
    localShell,
    desktop: Boolean(runtime.desktop)
  }).tools.find((tool) => tool.name === name);
  if (!definition) throw new WorkspaceAssistantError("unknown_tool", "Unknown workspace tool");
  validateWorkspaceToolArguments(definition, args);
  if (name === "desktop_read_screen" || name === "desktop_act")
    return executeDesktopTool(session, runtime, name, args, signal, call, assertCurrent);
  const terminalManager = terminalManagers.get(session);
  if (name === "list_terminal_targets")
    return {
      targets: terminalManager?.list() || [],
      default_terminal_target: session.runContext?.default_terminal_target || null
    };
  if (name === "start_terminal_task") {
    if (!terminalManager) throw new WorkspaceAssistantError("session_closed", "Terminal task manager is unavailable");
    try {
      return await terminalManager.start(String(args.target_id), String(args.prompt));
    } catch (cause) {
      throw new WorkspaceAssistantError(
        "terminal_task_failed",
        cause instanceof Error ? cause.message : "Terminal task failed"
      );
    }
  }
  if (name === "get_terminal_task") {
    if (!terminalManager) throw new WorkspaceAssistantError("session_closed", "Terminal task manager is unavailable");
    try {
      return await terminalManager.read(String(args.task_id), Number(args.wait_ms) || 0, signal);
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw new WorkspaceAssistantError(
        "terminal_task_failed",
        cause instanceof Error ? cause.message : "Terminal task failed"
      );
    }
  }
  if (
    [...workspaceOperationTools, ...localShellOperationTools].some((tool) => tool.name === name) &&
    !(name === "navigate_workspace" && args.target === "asset")
  ) {
    if (localShellOperationTools.some((tool) => tool.name === name) && session.runTarget !== "auto") {
      throw new WorkspaceAssistantError("target_mismatch", "Select Automatic before using the Local Shell");
    }
    return executeWorkspaceOperation(
      runtime.operations,
      name,
      args,
      signal,
      session.organizationId,
      assertCurrent,
      session.tabId
    );
  }
  const availableMethods = async (protocol: string, assetId: string) => {
    const methods = await runtime.methods.getMethodsForProtocol(protocol, assetId);
    assertCurrent();
    return methods.filter(
      (method) =>
        (isDesktopRuntime() || method.type === "web") &&
        isConnectMethodAvailable(method.value, methods, protocol, runtime.operations.preferences.appConfig.value)
    );
  };
  if (name === "get_asset_connection_options") {
    const asset = await loadAuthorizedAsset(String(args.asset_id), runtime);
    assertCurrent();
    const protocols = [];
    for (const protocol of uniqueProtocols(asset.permedProtocols || []).slice(0, 32)) {
      protocols.push({
        protocol,
        methods: (await availableMethods(protocol, asset.id))
          .slice(0, 32)
          .map((method) => ({ value: method.value, label: method.label, type: method.type }))
      });
    }
    const accounts = uniqueAccounts(asset.permedAccounts || []);
    return {
      status: asset.isActive ? "ok" : "asset_inactive",
      asset: normalizeCandidate(asset),
      protocols,
      accounts: accounts
        .slice(0, 50)
        .map((account) => ({ account_id: accountIdentity(account), name: account.name, username: account.username })),
      accounts_truncated: accounts.length > 50
    };
  }

  if (name === "search_connectable_assets") {
    const query = boundedString(args.query, 256);
    if (!query) throw new WorkspaceAssistantError("invalid_arguments", "A non-empty asset search query is required");
    const limit = Math.max(1, Math.min(20, Math.floor(Number(args.limit) || 10)));
    const ack = await automation.setSearch(query, { signal });
    assertCurrent();
    const matchedCandidates = workspaceAssistantSearchCandidates(ack.candidates);
    const candidateCount = matchedCandidates.length;
    const candidates = matchedCandidates.slice(0, limit);
    runtime.searchGuard.candidateIds = new Set(matchedCandidates.map((candidate) => candidate.id));
    runtime.searchGuard.candidateCount = candidateCount;
    const searchDecision = workspaceAssistantSearchDecision(runtime.searchGuard.ambiguityPending, candidateCount);
    runtime.searchGuard.ambiguityPending = searchDecision.ambiguityPending;
    if (searchDecision.selectionRequired) automation.requestAssetSelection();
    else automation.clearAssetSelectionRequest();
    return {
      status: searchDecision.status,
      source: "authorized",
      permission_status: "authorized",
      organization_id: session.organizationId,
      returned_count: candidates.length,
      query,
      revision: ack.revision,
      candidate_count: candidateCount,
      candidates,
      candidates_truncated: candidateCount > candidates.length,
      user_selection_required: searchDecision.selectionRequired,
      ...(runtime.searchGuard.ambiguityPending ? { reason: "unresolved_asset_ambiguity" } : {})
    };
  }

  if (name === "navigate_workspace" && args.target === "asset") {
    const assetId = boundedString(args.id, 128);
    const asset = await loadAuthorizedAsset(assetId, runtime);
    assertCurrent();
    if (!assetId) throw new WorkspaceAssistantError("invalid_arguments", "asset_id is required");
    const ack = await automation.focusAsset(assetId, {
      query: (asset.name || asset.address).slice(0, 256),
      signal
    });
    const focusedAsset = normalizeCandidate(ack.focusedAsset);
    return {
      status: "revealed",
      revision: ack.revision,
      asset: focusedAsset || { id: assetId }
    };
  }

  if (name === "prepare_asset_connection") {
    const assetId = boundedString(args.asset_id, 128);
    if (!assetId) throw new WorkspaceAssistantError("invalid_arguments", "asset_id is required");
    if (!runtime.searchGuard.candidateIds.has(assetId)) {
      return {
        status: "search_required",
        reason: "asset_not_in_latest_search",
        user_selection_required: true
      };
    }
    const uiSnapshot = automation.snapshot.value;
    const preparationOrganizationId = currentOrganizationId(runtime.userInfoStore);
    const preparationContextKey = currentWorkspaceContextKey(runtime.userInfoStore);
    const selectionReceipt = uiSnapshot.selectionReceipt;
    const hasValidUserSelection =
      uiSnapshot.focusedAssetSource === "user" &&
      uiSnapshot.focusedAsset?.id === assetId &&
      selectionReceipt?.assetId === assetId &&
      selectionReceipt.revision === uiSnapshot.revision;
    if (workspaceAssistantNeedsAssetSelection(runtime.searchGuard, hasValidUserSelection)) {
      return {
        status: "selection_required",
        reason: runtime.searchGuard.ambiguityPending ? "unresolved_asset_ambiguity" : "multiple_assets",
        user_selection_required: true,
        candidate_count: runtime.searchGuard.candidateCount
      };
    }
    const asset = await loadAuthorizedAsset(assetId, runtime);
    assertWorkspacePreparationCurrent(
      runtime,
      preparationOrganizationId,
      preparationContextKey,
      uiSnapshot.revision,
      signal
    );
    if (!asset.isActive) throw new WorkspaceAssistantError("asset_inactive", "The selected asset is inactive");
    runtime.searchGuard.ambiguityPending = runtime.searchGuard.ambiguityPending && !hasValidUserSelection;
    if (hasValidUserSelection) {
      runtime.searchGuard.candidateIds = new Set([assetId]);
      runtime.searchGuard.candidateCount = 1;
    }
    const reveal = hasValidUserSelection
      ? { revision: uiSnapshot.revision }
      : await automation.focusAsset(assetId, { query: asset.name || asset.address, signal });
    assertWorkspacePreparationCurrent(
      runtime,
      preparationOrganizationId,
      preparationContextKey,
      reveal.revision,
      signal
    );
    const {
      protocols,
      accounts,
      protocol: selectedProtocol,
      account: selectedAccount
    } = workspaceAssistantConnectionChoices(asset, String(args.protocol || ""), String(args.account_id || ""));
    const connection =
      selectedProtocol && selectedAccount
        ? workspaceAssistantConnectionForUniqueAccount(selectedProtocol, selectedAccount, asset.savedConnection)
        : null;
    const targetPane = args.pane_id
      ? requireWorkspaceEmptyPane(scopedTabs(), String(args.pane_id), preparationOrganizationId)
      : undefined;
    const assertEmptyTarget = () => {
      if (targetPane) requireWorkspaceEmptyPane(scopedTabs(), targetPane.id, preparationOrganizationId, targetPane);
    };
    const methods = selectedProtocol ? await availableMethods(selectedProtocol, asset.id) : [];
    assertWorkspacePreparationCurrent(
      runtime,
      preparationOrganizationId,
      preparationContextKey,
      reveal.revision,
      signal
    );
    assertEmptyTarget();
    const requestedMethod = String(args.connect_method || "");
    if (requestedMethod && !methods.some((method) => method.value === requestedMethod))
      throw new WorkspaceAssistantError("invalid_method", "The selected connection method is unavailable");
    if (connection)
      connection.connectMethod =
        requestedMethod ||
        methods.find((method) => method.value === connection.connectMethod)?.value ||
        methods[0]?.value ||
        "";

    const externalMethod =
      connection && methods.find((method) => method.value === connection.connectMethod)?.type !== "web";
    if (!connection || !connection.connectMethod || externalMethod) {
      pruneConnectionPlans(runtime, asset.id);
      const setupPane = runtime.tabs.openSetupSession(asset, {
        protocol: selectedProtocol,
        paneId: targetPane?.id,
        newTab: !targetPane
      });
      return {
        status: !selectedProtocol || !selectedAccount ? "selection_required" : "user_action_required",
        setup_opened: true,
        pane_id: setupPane.id,
        asset: normalizeCandidate(asset),
        revision: reveal.revision,
        protocol_count: protocols.length,
        account_count: accounts.length,
        user_selection_required: true,
        reason: !selectedProtocol
          ? "multiple_protocols"
          : !selectedAccount
            ? "multiple_accounts"
            : "connection_input_required"
      };
    }

    pruneConnectionPlans(runtime, asset.id, true);
    const planId = opaqueId("workspace-plan");
    const expiresAt = Date.now() + CONNECTION_PLAN_TTL_MS;
    const planDigest = await connectionPlanDigest({
      plan_id: planId,
      asset_id: asset.id,
      protocol: connection.protocol,
      account_id: accountIdentity(selectedAccount!),
      connect_method: connection.connectMethod,
      pane_id: targetPane?.id,
      ui_revision: reveal.revision,
      expires_at: expiresAt,
      organization_id: currentOrganizationId(runtime.userInfoStore)
    });
    assertWorkspacePreparationCurrent(
      runtime,
      preparationOrganizationId,
      preparationContextKey,
      reveal.revision,
      signal
    );
    assertEmptyTarget();
    runtime.plans.set(planId, {
      id: planId,
      digest: planDigest,
      expiresAt,
      organizationId: currentOrganizationId(runtime.userInfoStore),
      contextKey: currentWorkspaceContextKey(runtime.userInfoStore),
      uiRevision: reveal.revision,
      assetId: asset.id,
      assetName: asset.name,
      protocol: connection.protocol,
      connectMethod: connection.connectMethod,
      targetPane,
      accountIdentity: accountIdentity(selectedAccount!),
      personalCredentialIdentity: workspaceAssistantPersonalCredentialIdentity(connection),
      state: "ready"
    });
    return {
      status: "ready_to_connect",
      asset: normalizeCandidate(asset),
      protocol: connection.protocol,
      account_id: accountIdentity(selectedAccount!),
      account_name: selectedAccount!.name,
      connect_method: connection.connectMethod,
      pane_id: targetPane?.id,
      account_count: 1,
      plan_id: planId,
      plan_digest: planDigest,
      expires_in_seconds: Math.floor(CONNECTION_PLAN_TTL_MS / 1000),
      approval_required: true
    };
  }

  if (name === "connect_asset") {
    const planId = boundedString(args.plan_id, 160);
    const planDigest = boundedString(args.plan_digest, 160);
    const assetId = boundedString(args.asset_id, 128);
    const assetName = boundedString(args.asset_name, 256);
    const protocol = boundedString(args.protocol, 64).toLowerCase();
    const plan = runtime.plans.get(planId);
    if (
      !plan ||
      plan.digest !== planDigest ||
      plan.assetId !== assetId ||
      plan.protocol !== protocol ||
      plan.accountIdentity !== args.account_id ||
      plan.connectMethod !== args.connect_method ||
      (assetName && plan.assetName !== assetName)
    ) {
      throw new WorkspaceAssistantError("invalid_plan", "The local connection plan is invalid");
    }
    if (workspaceAssistantPlanExpired(plan.expiresAt)) {
      runtime.plans.delete(planId);
      throw new WorkspaceAssistantError("expired_plan", "The local connection plan expired");
    }
    if (plan.organizationId !== currentOrganizationId(runtime.userInfoStore)) {
      throw new WorkspaceAssistantError("organization_changed", "The active organization changed");
    }
    if (plan.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore)) {
      throw new WorkspaceAssistantError("context_changed", "The active site or account changed");
    }
    if (automation.uiRevision.value !== plan.uiRevision) {
      throw new WorkspaceAssistantError("stale_ui", "The workspace changed after the connection was prepared");
    }
    if (signal.aborted) throw new DOMException("Workspace connection was cancelled", "AbortError");
    if (!workspaceAssistantClaimConnectionPlan(plan)) {
      throw new WorkspaceAssistantError("plan_consumed", "The local connection plan was already consumed");
    }
    try {
      const revalidatedAsset = await loadAuthorizedAsset(plan.assetId, runtime);
      const { protocol: currentProtocol, account: currentAccount } = workspaceAssistantConnectionChoices(
        revalidatedAsset,
        plan.protocol,
        plan.accountIdentity
      );
      const currentConnection =
        currentProtocol && currentAccount
          ? workspaceAssistantConnectionForUniqueAccount(
              currentProtocol,
              currentAccount,
              revalidatedAsset.savedConnection
            )
          : null;
      const methods = await availableMethods(plan.protocol, revalidatedAsset.id);
      if (
        !revalidatedAsset.isActive ||
        !currentConnection ||
        !methods.some((method) => method.value === plan.connectMethod && method.type === "web") ||
        workspaceAssistantPersonalCredentialIdentity(currentConnection) !== plan.personalCredentialIdentity
      ) {
        throw new WorkspaceAssistantError(
          "connection_changed",
          "The authorized connection or personal credential changed after preparation"
        );
      }
      currentConnection.connectMethod = plan.connectMethod;
      const assertTarget = () => {
        assertCurrent();
        if (plan.targetPane) {
          requireWorkspaceEmptyPane(scopedTabs(), plan.targetPane.id, plan.organizationId, plan.targetPane);
        }
      };
      assertTarget();
      if (workspaceAssistantPlanExpired(plan.expiresAt)) {
        throw new WorkspaceAssistantError("expired_plan", "The local connection plan expired during revalidation");
      }
      if (plan.organizationId !== currentOrganizationId(runtime.userInfoStore)) {
        throw new WorkspaceAssistantError(
          "organization_changed",
          "The active organization changed during revalidation"
        );
      }
      if (plan.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore)) {
        throw new WorkspaceAssistantError("context_changed", "The active site or account changed during revalidation");
      }
      if (automation.uiRevision.value !== plan.uiRevision) {
        throw new WorkspaceAssistantError("stale_ui", "The workspace changed after the connection was prepared");
      }
      if (signal.aborted) throw new DOMException("Workspace connection was cancelled", "AbortError");
      let openedPaneId = "";
      const sessionStarted = await runtime.launcher.launchWithInfo(
        {
          ...revalidatedAsset,
          permedProtocols: (revalidatedAsset.permedProtocols || []).filter(
            (item) => item.name.toLowerCase() === plan.protocol
          ),
          permedAccounts: [currentAccount!]
        },
        currentConnection,
        {
          paneId: plan.targetPane?.id,
          onPaneOpened: (paneId) => {
            openedPaneId = paneId;
          },
          assertCurrent: assertTarget
        }
      );
      if (!sessionStarted) throw new WorkspaceAssistantError("connection_failed", "The asset session did not start");
      return {
        status: openedPaneId ? "session_started" : "external_session_started",
        ...(openedPaneId ? { pane_id: openedPaneId } : {}),
        asset: normalizeCandidate(revalidatedAsset),
        protocol: plan.protocol
      };
    } finally {
      plan.state = "consumed";
      runtime.plans.delete(planId);
    }
  }

  throw new WorkspaceAssistantError("unknown_tool", `Unknown Workspace Assistant tool: ${name}`);
}

function toolBinding(frame: KokoMcpRequestFrame) {
  const meta = isRecord(frame.data.params._meta) ? frame.data.params._meta : {};
  return isRecord(meta[AGENT_MCP_BINDING_META_KEY]) ? meta[AGENT_MCP_BINDING_META_KEY] : {};
}

function queueLocalResponse(
  session: WorkspaceAssistantSession,
  frame: KokoMcpResponseFrame | KokoMcpCancelResultFrame
) {
  queueMicrotask(() => {
    void session.agent.actions.receiveKokoFrame(frame).catch((cause) => {
      session.errorCode = "tool_result_failed";
      session.errorText = cause instanceof Error ? cause.message : "Failed to deliver Workspace Assistant tool result";
    });
  });
}

function toolResponse(result: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result
  };
}

function rememberInvocation(runtime: WorkspaceToolRuntime, invocationId: string) {
  runtime.invocationOrder.push(invocationId);
  while (runtime.invocationOrder.length > COMPLETED_INVOCATION_LIMIT) {
    const evicted = runtime.invocationOrder.shift();
    if (evicted) runtime.invocations.delete(evicted);
  }
}

function workspaceMessageContext(runtime: WorkspaceAssistantRuntime, tabId: string) {
  const snapshot = runtime.automation.snapshot.value;
  const tab = tabId ? runtime.tabs.getTabById(tabId) : null;
  const activePaneId = tab?.panes.some((pane) => pane.id === runtime.tabs.activePaneId.value)
    ? runtime.tabs.activePaneId.value
    : "";
  const selectedAssetId =
    snapshot.selectionReceipt?.assetId ||
    (snapshot.candidates.length === 1 ? snapshot.candidates[0]?.id : "") ||
    snapshot.focusedAsset?.id ||
    "";
  const localShell = tab?.panes.find(
    (pane) => pane.protocol === "local-shell" && (!activePaneId || pane.id === activePaneId)
  );
  return {
    ui_revision: snapshot.revision,
    active_tab_id: tab?.id || "",
    active_pane_id: activePaneId,
    ...(localShell ? { local_shell_target: { pane_id: localShell.id, status: localShell.status } } : {}),
    ...(selectedAssetId ? { selected_asset_id: selectedAssetId } : {}),
    ...(snapshot.focusedAsset?.id ? { focused_asset_id: snapshot.focusedAsset.id } : {}),
    ...(snapshot.focusedAssetSource ? { focused_asset_source: snapshot.focusedAssetSource } : {})
  };
}

async function handleLocalToolFrame(
  session: WorkspaceAssistantSession,
  frame: KokoMcpRequestFrame | KokoMcpCancelFrame
) {
  const runtime = runtimes.get(session);
  if (!runtime) return;
  if (frame.type === "mcp.cancel") {
    const requestId = String(frame.data.params.requestId);
    runtime.activeCalls.get(requestId)?.abort();
    runtime.activeCalls.delete(requestId);
    queueLocalResponse(session, {
      type: "mcp.cancel_result",
      version: AGENT_PROTOCOL_VERSION,
      resource_session_id: frame.resource_session_id,
      data: { jsonrpc: "2.0", id: requestId, result: { cancelled: true } }
    });
    return;
  }

  const requestId = String(frame.data.id);
  const name = boundedString(frame.data.params.name, 128);
  const args = isRecord(frame.data.params.arguments) ? frame.data.params.arguments : {};
  const binding = toolBinding(frame);
  const registrationId = boundedString(binding.registration_id, 128);
  const expectedRegistrationId = session.agent.state.registrationIds[name] || "";
  const invocationId = boundedString(binding.invocation_id, 160);
  const revision = Number(binding.revision);
  let result: Record<string, unknown> | undefined;
  let error: KokoMcpResponseFrame["data"]["error"];

  try {
    if (!registrationId || !expectedRegistrationId || registrationId !== expectedRegistrationId) {
      throw new WorkspaceAssistantError("invalid_registration", "Workspace tool registration binding is invalid");
    }
    if (!invocationId) {
      throw new WorkspaceAssistantError("invalid_invocation", "Workspace tool invocation binding is missing");
    }
    if (revision !== WORKSPACE_TOOL_REVISION) {
      throw new WorkspaceAssistantError("stale_revision", "Workspace tool definition revision is stale");
    }
    const call = {
      toolCallId: boundedString(binding.tool_call_id, 128),
      runId: boundedString(binding.run_id, 128),
      panelId: session.agent.state.agentSessionId
    };
    const fingerprint = stableJson({
      ...(name === "desktop_read_screen" || name === "desktop_act" ? { call } : {}),
      tool: name,
      arguments: args
    });
    let invocation = runtime.invocations.get(invocationId);
    if (invocation && invocation.fingerprint !== fingerprint) {
      throw new WorkspaceAssistantError(
        "invocation_conflict",
        "Workspace tool invocation id was reused with different arguments"
      );
    }
    if (!invocation) {
      const controller = new AbortController();
      runtime.activeCalls.set(requestId, controller);
      invocation = {
        fingerprint,
        promise: executeWorkspaceTool(session, name, args, controller.signal, call)
      };
      runtime.invocations.set(invocationId, invocation);
      rememberInvocation(runtime, invocationId);
    }
    result = await invocation.promise;
  } catch (cause) {
    const cancelled =
      (cause instanceof DOMException && cause.name === "AbortError") ||
      (cause instanceof WorkspaceUiAutomationError && cause.code === "aborted");
    error = {
      code: cancelled ? -32800 : -32602,
      message:
        cause instanceof WorkspaceAssistantError ||
        cause instanceof WorkspaceOperationError ||
        cause instanceof WorkspaceUiAutomationError
          ? cause.message
          : cancelled
            ? "Workspace tool call was cancelled"
            : "Workspace tool execution failed"
    };
    if (cause instanceof WorkspaceAssistantError && cause.code === "desktop_interrupted") {
      error.data = {
        code: cause.code,
        reason: runtime.desktop?.controller.getLastInterruption(),
        outcomeUnknown: runtime.desktop?.outcomeUnknown
      };
    }
  } finally {
    runtime.activeCalls.delete(requestId);
  }

  queueLocalResponse(session, {
    type: "mcp.response",
    version: AGENT_PROTOCOL_VERSION,
    resource_session_id: frame.resource_session_id,
    data: {
      jsonrpc: "2.0",
      id: requestId,
      ...(error ? { error } : { result: toolResponse(result!) })
    }
  });
}

function partData(message: WorkspaceAssistantChatMessage, type: string) {
  const part = message.parts.find((candidate) => candidate.type === type);
  return part && "data" in part ? (part.data as WorkspaceAssistantEventData) : undefined;
}

function isWorkspaceAssistantChatMessage(value: unknown): value is WorkspaceAssistantChatMessage {
  if (!isRecord(value) || typeof value.id !== "string") return false;
  if ((value.role !== "user" && value.role !== "assistant") || !Array.isArray(value.parts)) return false;
  return value.parts.every((part) => {
    if (!isRecord(part) || typeof part.type !== "string") return false;
    return part.type === "text" ? typeof part.text === "string" : part.type.startsWith("data-") && "data" in part;
  });
}

export function workspaceAssistantTimelineMessage(message: WorkspaceAssistantChatMessage, terminalTaskActive = false) {
  return agentChatStreamMessage(
    message,
    (part) =>
      !["data-capability", "data-input-lock", "data-progress"].includes(part.type) &&
      // The terminal task owns progress and approvals until it finishes. Parent polling
      // commentary is transient; it must not reappear as a stale answer after approval.
      !(terminalTaskActive && message.role === "assistant" && part.type === "text")
  );
}

export function workspaceAssistantRunErrorText(error: WorkspaceAssistantEventData, t: (key: string) => string) {
  const code = String(error.code || error.error_code || "");
  switch (code) {
    case "model_invalid_request":
      return t("RightPanel.AIModelInvalidRequest");
    case "model_unavailable":
      return t("RightPanel.AIModelUnavailable");
    case "model_authentication":
      return t("RightPanel.AIModelAuthentication");
    case "model_rate_limit":
      return t("RightPanel.AIModelRateLimit");
    case "model_timeout":
      return t("RightPanel.AIModelTimeout");
    case "model_context_exceeded":
      return t("RightPanel.AIModelContextExceeded");
    case "model_output_limit_exceeded":
      return t("RightPanel.AIModelOutputLimitExceeded");
    case "model_invalid_output":
      return t("RightPanel.AIModelInvalidOutput");
    case "approval_expired":
      return t("RightPanel.AIApprovalExpired");
    case "approval_rejected":
      return t("RightPanel.AIErrorApprovalRejected");
    case "run_timeout":
      return t("RightPanel.AIRunTimeout");
    case "tool_result_failed":
      return t("RightPanel.AIToolResultUnknown");
    default: {
      if (code === "run_failed" || code.startsWith("model_")) return t("RightPanel.LunaAiRunFailed");
      const desktopKey = desktopModelErrorKey(code);
      return desktopKey ? t(desktopKey) : String(error.message || code || t("RightPanel.LunaAiRunFailed"));
    }
  }
}

export function workspaceAssistantTerminalTraceTaskId(
  data: WorkspaceAssistantEventData,
  tasks: WorkspaceTerminalTask[]
) {
  const name = String(data.toolName || data.tool_name || "");
  if (!["start_terminal_task", "get_terminal_task"].includes(name)) return "";
  if (!["running", "success", "completed"].includes(String(data.status || "running"))) return "";
  const args = isRecord(data.arguments) ? data.arguments : {};
  const result = isRecord(data.result) ? data.result : {};
  const taskId = name === "get_terminal_task" ? args.task_id : result.task_id;
  if (taskId) return tasks.find((task) => task.id === taskId)?.id || "";
  // The task card is created before the start call's receipt arrives.
  return name === "start_terminal_task"
    ? tasks.findLast((task) => task.target.target_id === args.target_id && task.prompt === args.prompt)?.id || ""
    : "";
}

export function workspaceAssistantReadOnlyApprovalId(value: unknown) {
  if (!isRecord(value) || value.resolved === true) return "";
  const tool = String(value.tool || "");
  if (!["search_connectable_assets", "navigate_workspace", "prepare_asset_connection"].includes(tool)) return "";
  return String(value.approvalId || value.id || "");
}

function handleWorkspaceAssistantMessage(scopeId: string, value: unknown) {
  const session = sessions.get(scopeId);
  if (!session || !isWorkspaceAssistantChatMessage(value)) return;
  const runtime = runtimes.get(session);
  const submission = runtime?.submission;
  const { eventType, runFinished } = agentChatEventLifecycle(value);
  const runId = String(value.metadata?.agentRunId || "");
  if (submission && runId) {
    if (!submission.cancelled && !submission.runId && (eventType === "run.queued" || eventType === "run.started"))
      submission.runId = runId;
    if (submission.cancelled || submission.runId !== runId) {
      // Keep late action receipts out of a newer request's stream and lifecycle.
      const receipt =
        (runFinished || eventType === "tool.cancel" || eventType === "tool.result") &&
        workspaceAssistantTimelineMessage(value, false);
      if (receipt) {
        const messages = [...session.chat.messages.value];
        const next = submission.cancelled ? -1 : messages.findIndex((message) => message.id === submission.messageId);
        messages.splice(next < 0 ? messages.length : next, 0, receipt);
        session.chat.messages.value = messages;
      }
      return;
    }
  }
  const transport = transports.get(session);
  const capability = partData(value, "data-capability");
  if (capability) {
    session.enabled = Boolean(capability.enabled);
    if (!session.enabled) {
      session.taskActive = false;
      session.inputLocked = false;
    }
  }
  const inputLock = partData(value, "data-input-lock");
  if (inputLock) session.inputLocked = Boolean(inputLock.locked);
  const approval = partData(value, "data-approval");
  if (
    approval &&
    (approval.tool === "desktop_act" || approval.tool === "desktop_read_screen") &&
    runtime?.desktop &&
    submission?.runId === approval.runId
  ) {
    approval.desktopLabel = runtime.desktop.label;
    session.runtimeState = approval.resolved ? "running" : "waiting_approval";
  }
  const readOnlyApprovalId = workspaceAssistantReadOnlyApprovalId(approval);
  if (readOnlyApprovalId) {
    void session.agent.actions.resolveApproval(readOnlyApprovalId, "approve").catch((cause) => {
      session.errorCode = "approval_failed";
      session.errorText = cause instanceof Error ? cause.message : "Failed to approve Workspace Assistant tool";
    });
  }
  const progress = partData(value, "data-progress");
  const runtimeState = String(progress?.state || "");
  if (progress) {
    session.runtimeState = runtimeState;
    if (runtimeState && !runFinished) session.taskActive = true;
  }
  if (runFinished) {
    if (runtime) runtime.desktop = null;
    session.taskActive = false;
    session.inputLocked = false;
    if (eventType !== "run.completed") {
      runtimes.get(session)?.automation.clearAssetSelectionRequest();
      terminalManagers.get(session)?.cancel();
    }
  }
  const runtimeError = partData(value, "data-error");
  if (runtimeError) {
    terminalManagers.get(session)?.cancel();
    session.taskActive = false;
    session.inputLocked = false;
    // Run errors already appear in the timeline. Keep footer errors independent.
    session.runError = runtimeError;
  }

  const timelineMessage = workspaceAssistantTimelineMessage(
    value,
    session.terminalTasks.some((task) => task.active)
  );
  if (timelineMessage && !transport?.receive(timelineMessage)) {
    session.chat.messages.value = [...session.chat.messages.value, timelineMessage];
  }
  if (!session.enabled || runtimeError || runFinished) {
    transport?.finish();
  }
}

function createWorkspaceAssistantSession(scopeId: string, dependencies: WorkspaceAssistantRuntime, tabId: string) {
  const organizationId = currentOrganizationId(dependencies.userInfoStore);
  const contextKey = currentWorkspaceContextKey(dependencies.userInfoStore);
  const resourceSessionId = opaqueId("workspace");
  let session: WorkspaceAssistantSession;
  const transport = markRaw(new WorkspaceAssistantTransport(() => session));
  const relay = markRaw(
    new AgentToolRelay({
      resourceSessionId: () => resourceSessionId,
      revision: () => WORKSPACE_TOOL_REVISION,
      includeRegistrationBinding: true,
      sendFrame: (frame) => {
        void handleLocalToolFrame(session, frame);
      }
    })
  );
  const agent = markRaw(
    useAgentSession({
      domain: "workspace",
      allowedApprovalModes: ["auto"],
      relay,
      shouldHandleEvent: (event) => {
        const runtime = runtimes.get(session);
        const submission = runtime?.submission;
        const runId = String(event.run_id || event.payload?.run_id || "");
        // Let the relay close pending calls and approvals even for a cancelled run.
        if (!submission || !runId || agentEventLifecycle(event.type).runFinished) return true;
        if (submission.cancelled) return false;
        if (submission.runId) return submission.runId === runId;
        if (runtime?.desktop && !runtime.desktop.panelId) return false;
        // Local Codex may omit the input message ID. Desktop runs always have one.
        return (
          (event.type === "run.queued" || event.type === "run.started") &&
          (event.message_id ? event.message_id === submission.messageId : !runtime?.desktop)
        );
      },
      beforeSendMessage: (messageId) => {
        const runtime = runtimes.get(session);
        const submission = runtime?.submission;
        if (
          !submission ||
          submission.cancelled ||
          submission.messageId !== messageId ||
          submission.runId ||
          !session.taskActive
        )
          throw new DOMException("Workspace request cancelled", "AbortError");
        if (!runtime.userInfoStore.loggedIn || session.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore))
          throw new WorkspaceAssistantError("context_changed", "The conversation changed before the request was sent");
        const target = runtime.desktop;
        if (!target) return;
        const pane = runtime.tabs.getTabById(session.tabId)?.panes.find((item) => item.id === target.paneId);
        if (
          !sameDesktopConnection(target, desktopTarget(pane, session.organizationId)) ||
          target.sessionRevision !== target.controller.getSessionRevision()
        )
          throw new WorkspaceAssistantError("desktop_changed", "The bound desktop connection changed");
        target.panelId = session.agent.state.agentSessionId;
        target.registrations = { ...session.agent.state.registrationIds };
      },
      messageMetadata: () => ({
        domain: "workspace",
        targetId: scopeId,
        context: session?.runContext || workspaceMessageContext(dependencies, session?.tabId || tabId)
      }),
      onMessage: (message) => handleWorkspaceAssistantMessage(scopeId, message),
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
        terminalManagers.get(session)?.cancel();
        session.terminalTasks.splice(0);
        session.chat.messages.value = [];
        session.taskActive = false;
        session.inputLocked = false;
        session.runtimeState = "";
        session.runError = undefined;
        session.errorCode = "";
        session.errorText = "";
      },
      onUnavailable: (cause) => {
        if (!session) return;
        terminalManagers.get(session)?.cancel();
        dependencies.automation.clearAssetSelectionRequest();
        session.errorCode = "agent_unavailable";
        session.errorText = cause.message;
        session.taskActive = false;
        transport.disconnect();
      }
    })
  );
  const chatScope = effectScope(true);
  const chat = markRaw(
    chatScope.run(() =>
      useChat<WorkspaceAssistantChatMessage>({
        id: `workspace:${scopeId}`,
        transport,
        generateId: () => opaqueId("workspace-message"),
        onError: (cause) => {
          if (runtimes.get(session)?.submission?.cancelled) return;
          terminalManagers.get(session)?.cancel();
          session.taskActive = false;
          session.inputLocked = false;
          session.errorCode = cause instanceof WorkspaceAssistantError ? cause.code : "failed";
          session.errorText = cause.message;
        }
      })
    )!
  );

  session = reactive({
    kind: "workspace",
    tabId,
    target: "auto",
    runTarget: "auto",
    runContext: null,
    terminalTasks: [],
    scopeId,
    organizationId,
    contextKey,
    agent,
    chat,
    enabled: false,
    approvalMode: "auto",
    inputLocked: false,
    taskActive: false,
    draft: "",
    runtimeState: "",
    errorCode: "",
    errorText: ""
  }) as WorkspaceAssistantSession;
  runtimes.set(session, {
    ...dependencies,
    desktop: null,
    plans: new Map(),
    invocations: new Map(),
    invocationOrder: [],
    activeCalls: new Map(),
    searchGuard: { candidateIds: new Set(), candidateCount: 0, ambiguityPending: false }
  });
  const terminalManager = createWorkspaceTerminalTasks({
    panes: () => {
      const tab = session.tabId ? dependencies.tabs.getTabById(session.tabId) : null;
      return tab?.panes || [];
    },
    organizationId,
    targetScope: () => session.runTarget,
    assertCurrent: () => {
      if (
        !runtimes.has(session) ||
        session.contextKey !== currentWorkspaceContextKey(dependencies.userInfoStore) ||
        (session.tabId && !dependencies.tabs.getTabById(session.tabId)) ||
        !dependencies.userInfoStore.loggedIn
      )
        throw new WorkspaceAssistantError("context_changed", "The active site, account or organization changed");
    },
    onStart: (task) =>
      handleWorkspaceAssistantMessage(scopeId, {
        id: `terminal-task-${task.id}`,
        role: "assistant",
        metadata: { domain: "workspace" },
        parts: [{ type: "data-terminal-task", data: { taskId: task.id } }]
      })
  });
  terminalManagers.set(session, terminalManager);
  session.terminalTasks = terminalManager.tasks;
  transports.set(session, transport);
  chatScopes.set(session, chatScope);
  const uiRevision = Number(
    dependencies.automation.snapshot.value?.revision || dependencies.automation.uiRevision.value || 0
  );
  const localShell = Boolean(
    tabId && dependencies.tabs.getTabById(tabId)?.panes.some((pane) => pane.protocol === "local-shell")
  );
  const activePane = dependencies.tabs
    .getTabById(tabId)
    ?.panes.find((pane) => pane.id === dependencies.tabs.activePaneId.value);
  const desktop = Boolean(desktopTarget(activePane, organizationId));
  void agent.actions
    .attachManifest(
      workspaceAssistantManifest(resourceSessionId, { scopeId, organizationId, uiRevision, tabId, localShell, desktop })
    )
    .catch((cause) => {
      session.errorCode = "agent_unavailable";
      session.errorText = cause instanceof Error ? cause.message : "Failed to create Workspace Assistant session";
    });
  return session;
}

export function ensureWorkspaceAssistantSession(scopeId: string, dependencies: WorkspaceAssistantRuntime, tabId = "") {
  const normalizedScopeId = boundedString(scopeId, 128) || DEFAULT_WORKSPACE_ASSISTANT_SCOPE;
  const existing = sessions.get(normalizedScopeId);
  if (existing && existing.contextKey === currentWorkspaceContextKey(dependencies.userInfoStore)) return existing;
  if (existing) disposeWorkspaceAssistantSession(normalizedScopeId);
  const session = createWorkspaceAssistantSession(normalizedScopeId, dependencies, tabId);
  sessions.set(normalizedScopeId, session);
  return session;
}

export function isWorkspaceDesktopInterrupted(scopeId: string) {
  const session = sessions.get(scopeId);
  if (!session?.taskActive || !session.runContext?.desktop_target) return false;
  const target = runtimes.get(session)?.desktop;
  return Boolean(target?.lock && target.lock.inputRevision !== target.controller.getInputRevision());
}

export function isWorkspaceAssistantBusy(scopeId = DEFAULT_WORKSPACE_ASSISTANT_SCOPE) {
  const session = sessions.get(scopeId);
  if (!session) return false;
  const status = session.chat.status.value;
  return (
    session.inputLocked ||
    session.taskActive ||
    session.terminalTasks.some((task) => task.active) ||
    status === "submitted" ||
    status === "streaming"
  );
}

export async function submitWorkspaceAssistantPrompt(prompt: string, scopeId = DEFAULT_WORKSPACE_ASSISTANT_SCOPE) {
  const session = sessions.get(scopeId);
  if (!session?.enabled || !session.agent.state.available) {
    throw new WorkspaceAssistantError("unavailable", "Workspace Assistant is unavailable");
  }
  const text = prompt.trim();
  if (!text) throw new WorkspaceAssistantError("invalid_message", "Workspace Assistant requires a user message");
  if (isWorkspaceAssistantBusy(scopeId)) {
    throw new WorkspaceAssistantError("response_active", "A Workspace Assistant response is active");
  }
  const transport = transports.get(session);
  if (!transport) throw new WorkspaceAssistantError("unavailable", "Workspace Assistant is unavailable");

  const runtime = runtimes.get(session);
  const chatScope = chatScopes.get(session);
  if (!runtime || !chatScope)
    throw new WorkspaceAssistantError("session_closed", "Workspace Assistant session is closed");
  const submission = { messageId: opaqueId("workspace-message"), runId: "", cancelled: false };
  runtime.submission = submission;
  const current = () => runtime.submission === submission && !submission.cancelled && sessions.get(scopeId) === session;
  session.runError = undefined;
  session.errorCode = "";
  session.errorText = "";
  session.chat.clearError();
  session.taskActive = true;
  try {
    const targets = terminalManagers.get(session)?.list() || [];
    const defaultTarget = resolveWorkspaceTerminalTarget(targets, runtime.tabs.activePaneId.value, session.target);
    if (!["auto", "workspace"].includes(session.target) && !defaultTarget)
      throw new WorkspaceAssistantError(
        "terminal_changed",
        "The selected terminal was closed or reconnected. Select a current target."
      );
    session.runTarget = session.target;
    const pane = runtime.tabs
      .getTabById(session.tabId)
      ?.panes.find((item) => item.id === runtime.tabs.activePaneId.value);
    const registrations = session.agent.state.registrationIds;
    const desktop =
      session.target === "auto" && (registrations?.desktop_read_screen || registrations?.desktop_act)
        ? desktopTarget(pane, session.organizationId)
        : null;
    // Pin the selected session's policy before any async work. Other workspace tools stay on auto.
    const noApprovalTargetId =
      !desktop &&
      defaultTarget?.available &&
      getKokoTerminalAiSession(defaultTarget.session_id)?.approvalMode === "never"
        ? defaultTarget.target_id
        : undefined;
    const desktopMode =
      desktop && session.desktopApproval?.key === desktopConversationKey(desktop)
        ? session.desktopApproval.mode
        : "auto";
    runtime.desktop = desktop
      ? shallowReactive({
          ...desktop,
          sessionRevision: desktop.controller.getSessionRevision(),
          panelId: "",
          registrations: {},
          frameId: "",
          busy: false
        })
      : null;
    if (runtime.desktop) {
      const target = runtime.desktop;
      // The conversation can outlive the panel that submitted the request.
      chatScope.run(() =>
        watch(
          () => session.taskActive,
          () => {
            runtime.desktop = null;
            target.lock?.unlock();
          },
          { flush: "sync", once: true }
        )
      );
    }
    session.runContext = {
      ...workspaceMessageContext(runtime, session.tabId),
      terminal_target_mode: session.target === "auto" ? "auto" : session.target === "workspace" ? "workspace" : "fixed",
      default_terminal_target: defaultTarget,
      ...(runtime.desktop
        ? {
            desktop_target: {
              pane_id: runtime.desktop.paneId,
              session_id: runtime.desktop.sessionId,
              label: runtime.desktop.label
            }
          }
        : {})
    };
    // Context writes share a panel base_version. A takeover releases the desktop
    // immediately, but its pending write and cancellation must settle before the next PUT.
    if (runtime.pendingUpdate) await runtime.pendingUpdate;
    if (!current() || !session.taskActive) return;
    const update = session.agent.actions.updateContext({
      session_kind: "workspace",
      interaction_mode: "workspace_and_terminal_tasks",
      scope_id: session.scopeId,
      organization_id: session.organizationId,
      ...session.runContext
    });
    runtime.pendingUpdate = update;
    await update;
    if (!current()) return;
    runtime.pendingUpdate = undefined;
    if (
      !session.taskActive ||
      !runtime.userInfoStore.loggedIn ||
      session.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore)
    )
      throw new WorkspaceAssistantError("context_changed", "The conversation changed before the request was sent");
    const dispatched = transport.waitForNextDispatch();
    const response = session.chat.sendMessage({
      id: submission.messageId,
      role: "user",
      parts: [{ type: "text", text }],
      metadata: {
        domain: "workspace",
        targetId: scopeId,
        ...(desktopMode !== "auto" ? { desktop_approval_mode: desktopMode } : {}),
        ...(noApprovalTargetId ? { terminal_task_no_approval_target_id: noApprovalTargetId } : {})
      }
    });
    void response.catch(() => {
      if (!current()) return;
      session.taskActive = false;
      if (!session.runError && !session.errorCode && !session.errorText) session.errorCode = "send_failed";
    });
    await dispatched;
  } catch (cause) {
    if (!current()) return;
    runtime.pendingUpdate = undefined;
    session.taskActive = false;
    const error = cause instanceof Error ? cause : new WorkspaceAssistantError("send_failed", "Request failed");
    transport.cancelPendingDispatch(error);
    session.errorCode = error instanceof WorkspaceAssistantError ? error.code : "send_failed";
    session.errorText = error.message;
    throw error;
  }
}

export function interruptWorkspaceAssistant(scopeId = DEFAULT_WORKSPACE_ASSISTANT_SCOPE) {
  const session = sessions.get(scopeId);
  if (!session) return;
  const runtime = runtimes.get(session);
  const submission = runtime?.submission;
  if (submission) submission.cancelled = true;
  if (runtime) {
    runtime.desktop = null;
    runtime.automation.clearAssetSelectionRequest();
  }
  terminalManagers.get(session)?.cancel();
  const cancellation = session.agent.actions.cancel().catch((cause) => {
    if (submission !== runtime?.submission) return;
    session.errorCode = "interrupt_failed";
    session.errorText = cause instanceof Error ? cause.message : "Failed to interrupt Workspace Assistant";
  });
  if (runtime) runtime.pendingUpdate = Promise.allSettled([runtime.pendingUpdate, cancellation]);
  for (const controller of runtimes.get(session)?.activeCalls.values() || []) controller.abort();
  session.chat.stop();
  session.taskActive = false;
  session.inputLocked = false;
}

export async function resolveWorkspaceAssistantApproval(
  approvalId: string,
  decision: AgentApprovalDecision,
  scopeId = DEFAULT_WORKSPACE_ASSISTANT_SCOPE
) {
  const session = sessions.get(scopeId);
  if (!session) throw new WorkspaceAssistantError("unavailable", "Workspace Assistant is unavailable");
  await session.agent.actions.resolveApproval(approvalId, decision);
}

export function disposeWorkspaceAssistantSession(scopeId = DEFAULT_WORKSPACE_ASSISTANT_SCOPE) {
  const session = sessions.get(scopeId);
  if (!session) return;
  session.taskActive = false;
  runtimes.get(session)?.automation.clearAssetSelectionRequest();
  for (const controller of runtimes.get(session)?.activeCalls.values() || []) controller.abort();
  terminalManagers.get(session)?.dispose();
  terminalManagers.delete(session);
  transports.get(session)?.disconnect();
  void session.agent.actions.dispose();
  chatScopes.get(session)?.stop();
  runtimes.delete(session);
  transports.delete(session);
  chatScopes.delete(session);
  sessions.delete(scopeId);
}

export function workspaceAssistantTerminalTargets(scopeId: string) {
  const session = sessions.get(scopeId);
  // Context changes invalidate targets before the panel's cleanup watcher runs.
  if (!session) return [];
  const runtime = runtimes.get(session);
  if (!runtime?.userInfoStore.loggedIn || session.contextKey !== currentWorkspaceContextKey(runtime.userInfoStore))
    return [];
  return terminalManagers.get(session)?.list() || [];
}

export function assertWorkspaceTerminalTaskCurrent(scopeId: string, taskId: string) {
  const session = sessions.get(scopeId);
  const task = session?.terminalTasks.find((item) => item.id === taskId);
  const manager = session && terminalManagers.get(session);
  if (!task || !manager || !task.active) throw new Error("terminal_task_inactive");
  manager.assertTask(task);
  return task;
}
