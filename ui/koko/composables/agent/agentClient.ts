import type {
  AgentApprovalMode,
  AgentApprovalModeRequest,
  AgentApprovalRequest,
  AgentBootstrapResponse,
  AgentHistoryResponse,
  AgentMcpManifest,
  AgentMessageRequest,
  AgentMessageResponse,
  AgentSessionCreateResponse,
  AgentToolResultRequest
} from "./types";
import type { DesktopModelCheckResult } from "~/shared/desktopModelCheck";
import { isDesktopModelCode } from "~/shared/desktopModelCheck";
import type { LangType } from "~/types";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { getWebApiHeaders, getWebApiMutationHeaders, isDesktopRuntime, withWebSitePrefix } from "~/utils/runtime";
import { isExpiredAgentPanel, normalizeAgentEvent } from "./agentSse";
import {
  AGENT_CAPABILITY_VERSION,
  AGENT_PROTOCOL_VERSION,
  isRecord,
  KAEL_API_ROOT,
  terminalTaskNoApprovalTargetId
} from "./types";

export interface AgentHttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  orgId?: string;
  expectedLogin?: { site: string; accountId: string };
}

type AgentRequest = <T>(request: AgentHttpRequest) => Promise<T>;

interface KaelBootstrap {
  features?: { desktop_approval_modes?: boolean; terminal_task_no_approval?: boolean };
  agent_engine: string;
  agent_protocol_version: number;
  cluster_id?: string;
  instance_id?: string;
  protocol_version: string | number;
  capability_version: string | number;
}

interface KaelConversation {
  id: string;
}

interface KaelPanel {
  id: string;
  cursor?: number;
  resume_token?: string;
}

interface KaelRegistry {
  registry_revision: number;
  registrations?: Array<{
    id?: string;
    client_key?: string;
    name?: string;
  }>;
}

interface KaelContext {
  version?: number;
}

interface KaelMessage {
  id: string;
}

interface KaelRun {
  id: string;
}

interface KaelDeliveryPage {
  events?: Array<Record<string, unknown>>;
  next_cursor?: number;
  has_more?: boolean;
}

interface AgentBinding {
  resourceSessionId: string;
  conversationId: string;
  panelId: string;
  activeRunId: string;
  pendingMessage?: Promise<AgentMessageResponse>;
  surface: string;
  profile: string;
  contextVersion: number;
  context: Record<string, unknown>;
  heartbeat: ReturnType<typeof setInterval>;
  disabled?: boolean;
}

export class AgentHttpError extends Error {
  readonly code: string;
  readonly detail: string;
  constructor(
    readonly status: number,
    readonly responseBody = ""
  ) {
    super(`Kael request failed with HTTP ${status}${responseBody ? `: ${responseBody}` : ""}`);
    this.name = "AgentHttpError";
    let body: { code?: unknown; detail?: unknown } = {};
    try {
      body = JSON.parse(responseBody) || {};
    } catch {
      /* Non-JSON proxy errors keep their HTTP status. */
    }
    this.code = typeof body.code === "string" ? body.code : "";
    this.detail = typeof body.detail === "string" ? body.detail : "";
  }
}

export class AgentInstanceChangedError extends Error {
  readonly code = "agent_instance_changed";

  constructor(expected: string, received: string) {
    super(`Kael instance changed for the resource session: expected ${expected}, received ${received}`);
    this.name = "AgentInstanceChangedError";
  }
}

async function defaultAgentRequest<T>(request: AgentHttpRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (isDesktopRuntime()) {
    try {
      // IPC cannot clone nested Vue proxies. Use the same JSON data contract as the web request.
      const plainRequest = JSON.parse(JSON.stringify({ ...request, service: "kael" }));
      return await desktopInvoke<T>("api_request", { request: plainRequest });
    } catch (error) {
      // Electron IPC serializes Error properties into the existing error message.
      const match =
        error instanceof Error && error.message.match(/api request failed: status=(\d{3}), body=([\s\S]*)$/);
      if (match) throw new AgentHttpError(Number(match[1]), match[2]);
      throw error;
    }
  }
  const hasBody = request.body !== undefined;
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 15_000);
  const response = await fetch(withWebSitePrefix(request.path), {
    method: request.method,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: "no-store",
    credentials: "include",
    headers: {
      ...(request.method === "GET" ? getWebApiHeaders(request.orgId) : getWebApiMutationHeaders(request.orgId)),
      ...request.headers,
      ...(hasBody ? { "Content-Type": "application/json" } : {})
    },
    body: hasBody ? JSON.stringify(request.body) : undefined
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) throw new AgentHttpError(response.status, text);
  return data as T;
}

export async function checkDesktopModel(
  login: { site: string; accountId: string; organizationId: string },
  signal: AbortSignal
): Promise<DesktopModelCheckResult> {
  try {
    const result = await defaultAgentRequest<{ code?: unknown }>(
      {
        method: "POST",
        path: `${KAEL_API_ROOT}/desktop-model-check`,
        timeoutMs: 130_000,
        orgId: login.organizationId,
        expectedLogin: { site: login.site, accountId: login.accountId }
      },
      signal
    );
    return isDesktopModelCode(result?.code) ? result.code : "desktop_model_check_unavailable";
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof AgentHttpError) {
      if (cause.status === 401) return "login_required";
      if (cause.status === 403) return "permission_denied";
      if (cause.status === 404) return "check_not_found";
      if (cause.status === 429) return "check_rate_limited";
    }
    return "desktop_model_check_unavailable";
  }
}

/** The blob stays out of tool result JSON and the panel event history. */
export async function uploadDesktopScreen(
  binding: {
    toolCallId: string;
    panelId: string;
    runId: string;
    organizationId: string;
    site: string;
    accountId: string;
  },
  image: Blob,
  signal: AbortSignal,
  assertCurrent: () => void
): Promise<string> {
  const path = `${KAEL_API_ROOT}/tool-calls/${encodeURIComponent(binding.toolCallId)}/screen`;
  if (!image.size || image.size > 1024 * 1024 || !["image/jpeg", "image/png"].includes(image.type))
    throw new Error("Invalid desktop screenshot");
  let response: { frame_ref?: string };
  if (isDesktopRuntime()) {
    const bytes = await image.arrayBuffer();
    assertCurrent();
    response = await desktopInvoke("api_request", {
      request: {
        service: "kael",
        method: "POST",
        path,
        orgId: binding.organizationId,
        desktopScreen: {
          bytes,
          mediaType: image.type,
          runId: binding.runId,
          panelId: binding.panelId,
          site: binding.site,
          accountId: binding.accountId
        }
      }
    });
  } else {
    const form = new FormData();
    form.set("file", image, image.type === "image/png" ? "screen.png" : "screen.jpg");
    form.set("run_id", binding.runId);
    form.set("panel_session_id", binding.panelId);
    assertCurrent();
    const result = await fetch(withWebSitePrefix(path), {
      method: "POST",
      body: form,
      credentials: "include",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      headers: getWebApiMutationHeaders(binding.organizationId)
    });
    if (!result.ok) throw new AgentHttpError(result.status);
    response = await result.json();
  }
  assertCurrent();
  if (typeof response?.frame_ref !== "string" || !response.frame_ref)
    throw new Error("Missing desktop screenshot reference");
  return response.frame_ref;
}

function sessionPath(sessionId: string, suffix = "") {
  const normalized = sessionId.trim();
  if (!normalized) throw new Error("Kael panel session id is required");
  return `${KAEL_API_ROOT}/panel-sessions/${encodeURIComponent(normalized)}${suffix ? `/${suffix}` : ""}`;
}

export class AgentClient {
  private readonly bootstraps = new Map<string, AgentBootstrapResponse>();
  private readonly instanceByResource = new Map<string, string>();
  private readonly usersByResource = new Map<string, number>();
  private readonly bindings = new Map<string, AgentBinding>();
  private responseLanguage?: LangType;

  constructor(private readonly request: AgentRequest = defaultAgentRequest) {}

  getResponseLanguage() {
    return this.responseLanguage;
  }

  setResponseLanguage(language: LangType) {
    this.responseLanguage = language;
  }

  private contextWithResponseLanguage(context: Record<string, unknown> = {}): Record<string, unknown> {
    // Keep the uploaded snapshot independent of reactive workspace state.
    return JSON.parse(
      JSON.stringify({
        ...context,
        ...(this.responseLanguage ? { response_language: this.responseLanguage } : {})
      })
    );
  }

  retainResource(resourceSessionId: string) {
    this.usersByResource.set(resourceSessionId, (this.usersByResource.get(resourceSessionId) || 0) + 1);
  }

  releaseResource(resourceSessionId: string) {
    const users = Math.max(0, (this.usersByResource.get(resourceSessionId) || 0) - 1);
    if (users) {
      this.usersByResource.set(resourceSessionId, users);
      return false;
    }
    this.usersByResource.delete(resourceSessionId);
    this.bootstraps.delete(resourceSessionId);
    this.instanceByResource.delete(resourceSessionId);
    return true;
  }

  async bootstrap(resourceSessionId: string, force = false): Promise<AgentBootstrapResponse> {
    const resourceId = resourceSessionId.trim();
    if (!resourceId) throw new Error("Resource session id is required for Kael bootstrap");
    const cached = this.bootstraps.get(resourceId);
    if (cached && !force) return cached;
    const response = await this.request<KaelBootstrap>({ method: "GET", path: `${KAEL_API_ROOT}/bootstrap` });
    if (response.agent_engine !== "codex" || response.agent_protocol_version !== 1) {
      throw new Error("This Luna build requires the Codex harness version of Kael");
    }
    const instanceId = String(response.cluster_id || response.instance_id || "");
    if (!instanceId) throw new Error("Kael bootstrap did not return an instance id");
    const previous = this.instanceByResource.get(resourceId);
    if (previous && previous !== instanceId) throw new AgentInstanceChangedError(previous, instanceId);
    if (String(response.protocol_version) !== String(AGENT_PROTOCOL_VERSION)) {
      throw new Error(`Unsupported Kael protocol version: ${response.protocol_version}`);
    }
    if (String(response.capability_version) !== String(AGENT_CAPABILITY_VERSION)) {
      throw new Error(`Unsupported Kael capability version: ${response.capability_version}`);
    }
    const value: AgentBootstrapResponse = {
      desktop_approval_modes: response.features?.desktop_approval_modes === true,
      terminal_task_no_approval: response.features?.terminal_task_no_approval === true,
      csrf_token: "",
      expires_at: Number.MAX_SAFE_INTEGER,
      refresh_at: Number.MAX_SAFE_INTEGER,
      instance_id: instanceId,
      protocol_version: response.protocol_version,
      capability_version: response.capability_version
    };
    this.instanceByResource.set(resourceId, instanceId);
    this.bootstraps.set(resourceId, value);
    return value;
  }

  async createSession(
    manifest: AgentMcpManifest,
    approvalMode: AgentApprovalMode,
    options: { previousSessionId?: string; onExpired?: (error: Error) => void } = {}
  ): Promise<AgentSessionCreateResponse> {
    const previous = options.previousSessionId
      ? this.binding(options.previousSessionId, manifest.resourceSessionId)
      : undefined;
    if (previous) clearInterval(previous.heartbeat);
    await this.bootstrap(manifest.resourceSessionId);
    const surface = `session.${manifest.profile}`;
    const conversation = previous
      ? { id: previous.conversationId }
      : await this.request<KaelConversation>({
          method: "POST",
          path: `${KAEL_API_ROOT}/conversations`,
          body: {
            kind: "capability",
            assistant: manifest.profile,
            profile: manifest.profile,
            surface,
            metadata: {
              resource_session_id: manifest.resourceSessionId,
              ...(manifest.profile === "sql" && manifest.coreSessionId
                ? { core_session_id: manifest.coreSessionId }
                : {})
            }
          }
        });
    let panel: KaelPanel | null = null;
    try {
      panel = await this.request<KaelPanel>({
        method: "POST",
        path: `${KAEL_API_ROOT}/panel-sessions`,
        body: {
          conversation_id: conversation.id,
          surface,
          profile: manifest.profile,
          client_instance_id: manifest.resourceSessionId,
          approval_mode: approvalMode
        }
      });
      let contextVersion = 0;
      const contextData = this.contextWithResponseLanguage(previous?.context || manifest.context);
      if (previous || manifest.context || this.responseLanguage) {
        const context = await this.request<KaelContext>({
          method: "PUT",
          path: sessionPath(panel.id, "context"),
          body: {
            base_version: 0,
            domain: manifest.profile,
            surface,
            sensitivity: "restricted",
            data: contextData
          }
        });
        contextVersion = Math.max(0, Math.floor(Number(context.version) || 1));
      }
      const registry = await this.request<KaelRegistry>({
        method: "PUT",
        path: sessionPath(panel.id, "registrations"),
        body: {
          base_registry_revision: 0,
          registrations: manifest.tools.map((tool) => ({
            client_key: tool.name,
            name: tool.name,
            description: tool.description || tool.title || "",
            input_schema: tool.inputSchema,
            ...(tool.outputSchema ? { output_schema: tool.outputSchema } : {}),
            definition_version: String(manifest.revision),
            annotations: tool.annotations || {},
            _meta: tool._meta || {}
          }))
        }
      });
      const heartbeat = setInterval(() => {
        void this.request({ method: "POST", path: sessionPath(panel!.id, "heartbeat") }).catch((error) => {
          if (!(error instanceof Error) || !isExpiredAgentPanel(error) || !this.bindings.has(panel!.id)) return;
          clearInterval(heartbeat);
          options.onExpired?.(error);
        });
      }, 60_000);
      this.bindings.set(panel.id, {
        resourceSessionId: manifest.resourceSessionId,
        conversationId: conversation.id,
        panelId: panel.id,
        activeRunId: "",
        surface,
        profile: manifest.profile,
        contextVersion,
        context: contextData,
        heartbeat
      });
      const registrationIds = Object.fromEntries(
        (registry.registrations || []).flatMap((registration) => {
          const clientKey = String(registration.client_key || registration.name || "");
          const registrationId = String(registration.id || "");
          return clientKey && registrationId ? [[clientKey, registrationId]] : [];
        })
      );
      return {
        session_id: panel.id,
        after: 0,
        ...(Object.keys(registrationIds).length ? { registration_ids: registrationIds } : {})
      };
    } catch (error) {
      if (panel?.id) await this.request({ method: "DELETE", path: sessionPath(panel.id) }).catch(() => undefined);
      if (!previous)
        await this.request({ method: "DELETE", path: `${KAEL_API_ROOT}/conversations/${conversation.id}` }).catch(
          () => undefined
        );
      throw error;
    }
  }

  async sendMessage(
    sessionId: string,
    resourceSessionId: string,
    message: AgentMessageRequest
  ): Promise<AgentMessageResponse> {
    const binding = this.binding(sessionId, resourceSessionId);
    const pending = this.submitMessage(binding, message);
    binding.pendingMessage = pending;
    try {
      return await pending;
    } finally {
      if (binding.pendingMessage === pending) binding.pendingMessage = undefined;
    }
  }

  private async submitMessage(binding: AgentBinding, message: AgentMessageRequest): Promise<AgentMessageResponse> {
    const assertEnabled = () => {
      if (binding.disabled) throw new Error("AI assistant is disabled");
    };
    assertEnabled();
    const context = message.metadata?.context;
    if (isRecord(context)) {
      await this.updateContext(binding.panelId, binding.resourceSessionId, { ...binding.context, ...context });
    } else if (this.responseLanguage && binding.context.response_language !== this.responseLanguage) {
      await this.updateContext(binding.panelId, binding.resourceSessionId, binding.context);
    }
    assertEnabled();
    const bootstrap = this.bootstraps.get(binding.resourceSessionId);
    const noApprovalTargetId = bootstrap?.terminal_task_no_approval
      ? terminalTaskNoApprovalTargetId(binding.profile, binding.context, message)
      : undefined;
    const desktopMode = message.metadata?.desktop_approval_mode;
    const desktop = binding.profile === "workspace" && isRecord(binding.context.desktop_target);
    if (desktopMode && (!desktop || !bootstrap?.desktop_approval_modes))
      throw new Error("Desktop approval mode is unavailable for this session");
    const created = await this.request<KaelMessage>({
      method: "POST",
      path: `${KAEL_API_ROOT}/conversations/${binding.conversationId}/messages`,
      body: {
        id: message.message_id,
        idempotency_key: message.idempotency_key,
        role: message.role,
        parts: message.parts
      }
    });
    assertEnabled();
    const run = await this.request<KaelRun>({
      method: "POST",
      path: `${KAEL_API_ROOT}/runs`,
      body: {
        conversation_id: binding.conversationId,
        input_message_id: created.id,
        panel_session_id: binding.panelId,
        execution_mode: "foreground",
        capability_mode: "panel",
        ...(desktopMode ? { desktop_approval_mode: desktopMode } : {}),
        ...(noApprovalTargetId ? { terminal_task_no_approval_target_id: noApprovalTargetId } : {}),
        idempotency_key: `run:${message.idempotency_key}`
      }
    });
    binding.activeRunId = run.id;
    return { message_id: created.id, run_id: run.id, cursor: 0 };
  }

  async updateContext(sessionId: string, resourceSessionId: string, context: Record<string, unknown>) {
    const binding = this.binding(sessionId, resourceSessionId);
    const contextData = this.contextWithResponseLanguage(context);
    const response = await this.request<KaelContext>({
      method: "PUT",
      path: sessionPath(binding.panelId, "context"),
      body: {
        base_version: binding.contextVersion,
        domain: binding.profile,
        surface: binding.surface,
        sensitivity: "restricted",
        data: contextData
      }
    });
    binding.contextVersion = Math.max(binding.contextVersion + 1, Math.floor(Number(response.version) || 0));
    binding.context = contextData;
  }

  async resolveApproval(
    sessionId: string,
    resourceSessionId: string,
    approvalId: string,
    request: AgentApprovalRequest
  ) {
    this.binding(sessionId, resourceSessionId);
    await this.request({
      method: "POST",
      path: `${KAEL_API_ROOT}/approvals/${encodeURIComponent(approvalId)}/decisions`,
      body: {
        decision: request.decision,
        ...(request.run_id ? { run_id: request.run_id } : {}),
        ...(request.digest ? { arguments_digest: request.digest } : {}),
        ...(request.remember ? { remember: true } : {})
      }
    });
  }

  async getApproval(approvalId: string) {
    return this.request<{ state: string; reason?: string }>({
      method: "GET",
      path: `${KAEL_API_ROOT}/approvals/${encodeURIComponent(approvalId)}`
    });
  }

  async setApprovalMode(sessionId: string, resourceSessionId: string, request: AgentApprovalModeRequest) {
    this.binding(sessionId, resourceSessionId);
    await this.request({
      method: "PATCH",
      path: sessionPath(sessionId, "approval-mode"),
      body: request
    });
  }

  async sendToolResult(
    sessionId: string,
    resourceSessionId: string,
    toolCallId: string,
    result: AgentToolResultRequest
  ) {
    const binding = this.binding(sessionId, resourceSessionId);
    await this.request({
      method: "POST",
      path: `${KAEL_API_ROOT}/tool-calls/${encodeURIComponent(toolCallId)}/results`,
      body: {
        run_id: result.run_id,
        panel_session_id: binding.panelId,
        seq: result.seq,
        done: result.done,
        status: result.status,
        ...(result.result !== undefined ? { result: result.result } : {}),
        ...(result.error !== undefined ? { error: result.error } : {})
      }
    });
  }

  async history(sessionId: string, resourceSessionId: string, after = 0): Promise<AgentHistoryResponse> {
    this.binding(sessionId, resourceSessionId);
    const response = await this.request<KaelDeliveryPage>({
      method: "GET",
      path: `${sessionPath(sessionId, "events")}?after=${Math.max(0, Math.floor(after))}&once=true&limit=256`
    });
    const events = (response.events || []).flatMap((event) => {
      const normalized = normalizeAgentEvent(event);
      return normalized ? [normalized] : [];
    });
    return {
      events,
      next_cursor: Number(response.next_cursor) || after,
      has_more: Boolean(response.has_more)
    };
  }

  async cancel(sessionId: string, resourceSessionId: string, runId = "", reason = "user") {
    const binding = this.binding(sessionId, resourceSessionId);
    if (reason === "ai_disabled") {
      binding.disabled = true;
      clearInterval(binding.heartbeat);
    }
    // A stop can arrive before the run creation response, including during context upload.
    const pending = runId ? undefined : await binding.pendingMessage?.catch(() => undefined);
    const target = pending?.run_id || runId || binding.activeRunId;
    if (!target) return;
    await this.request({
      method: "POST",
      path: `${KAEL_API_ROOT}/runs/${encodeURIComponent(target)}/cancel`,
      body: { reason }
    });
    if (binding.activeRunId === target) binding.activeRunId = "";
  }

  async deleteSession(sessionId: string, resourceSessionId: string) {
    const normalized = sessionId.trim();
    if (!normalized) return;
    const binding = this.bindings.get(normalized);
    if (binding && binding.resourceSessionId !== resourceSessionId) return;
    if (binding) clearInterval(binding.heartbeat);
    this.bindings.delete(normalized);
    try {
      await this.request({ method: "DELETE", path: sessionPath(normalized) });
    } catch (error) {
      if (error instanceof AgentHttpError && [404, 410].includes(error.status)) return;
      throw error;
    }
  }

  dispose() {
    for (const binding of this.bindings.values()) clearInterval(binding.heartbeat);
    this.bindings.clear();
    this.bootstraps.clear();
    this.instanceByResource.clear();
    this.usersByResource.clear();
  }

  private binding(sessionId: string, resourceSessionId: string) {
    const binding = this.bindings.get(sessionId);
    if (!binding || binding.resourceSessionId !== resourceSessionId) {
      throw new Error("Kael panel session binding is unavailable");
    }
    return binding;
  }
}

export const agentClient = new AgentClient();
