import type { DiagramOptions } from "./catalogDiagram";
import type { OverviewOptions } from "./overview";
import type { ChenExecutionPlan } from "~/chen/types/plan";
import type { ChenSqlDialect } from "~/chen/utils/sqlDialect";
import { buildHeaders, chenPath } from "~/chen/api/client";
import { parseDiagram } from "./catalogDiagram";
import { parseOverview } from "./overview";
import { newChenRequestId } from "./requestId";

export interface GoSession {
  id: string;
  dialect: ChenSqlDialect;
  data_model?: "relational";
  asset: string;
  account: string;
  permissions: { can_copy: boolean; can_paste: boolean; can_upload: boolean; can_download: boolean };
  expires_at: string;
  state: string;
  state_reason?: string;
  can_cancel?: boolean;
  exclusive_execution?: boolean;
  cancellation_mode?: "connection" | "statement_reconnect";
}
export interface GoDocumentSession extends Omit<GoSession, "data_model" | "dialect" | "cancellation_mode"> {
  data_model: "document";
  dialect: "mongodb";
  cancellation_mode?: "request";
  document_operations?: string[];
}
export type GoWorkspaceSession = GoSession | GoDocumentSession;

export interface GoTransaction {
  supported: boolean;
  manual: boolean;
  state: "idle" | "active" | "unknown";
  revision: number;
  idle_timeout_seconds?: number;
  notice?: {
    id: string;
    reason: "idle_timeout";
    outcome: "rolled_back" | "unknown";
    timeout_seconds: number;
    at: string;
    audit_status: "recorded" | "failed";
  };
}
export interface GoTransactionRequest {
  action?: "manual" | "auto" | "commit" | "rollback";
  onPending?: "commit" | "rollback";
  revision?: number;
  confirmImplicit?: boolean;
}
export interface GoConsole {
  purpose?: "browse";
  idle_release_checked?: boolean;
  transaction?: GoTransaction;
  id: string;
  database: string;
  schema: string;
  state: string;
}
export interface GoPlanIdentity {
  request_id: string;
  mode: "ESTIMATED";
  dialect: string;
  database: string;
  schema: string;
  generated_sql?: string;
}
export interface GoPlan extends ChenExecutionPlan {
  executionId: string;
  consoleId: string;
  context: GoPlanIdentity;
  limits: { maxBytes: number; maxNodes: number; maxDepth: number };
}
export interface GoProgramArgument {
  actual_type?: { schema: string; name: string };
  mode: "value" | "null" | "default";
  value?: string;
}
export interface GoProgramRequest extends GoProgramIntent {
  comment?: string;
  confirm_trigger_reorder?: boolean;
  result_columns?: { name: string; type: { schema: string; name: string } }[];
  arguments?: GoProgramArgument[];
  definition?: string;
  state?: string;
  new_name?: string;
}
export interface GoProgramPlan {
  transaction_state?: "idle" | "active" | "failed" | "unknown";
  invoke_effect?: "verified_calculation" | "unknown";
  execution_user?: string;
  plan_id: string;
  action: GoProgramAction;
  ref: GoProgramRef;
  sql: string;
  steps: { sql: string }[];
  recovery?: { definition: string; environment?: Record<string, string> } | null;
  expires_at: string;
  transaction_revision: number;
  requires_implicit_commit?: boolean;
  manual: boolean;
}
export interface GoExecution {
  object_plan?: {
    plan_id: string;
    action: GoProgramAction;
    ref: GoProgramRef;
    steps: { status: string; result_role?: string; durability?: string }[];
    side_effects_possible?: boolean;
    outcome: string;
    results_truncated?: boolean;
    draft_position?: number;
  };
  request_id?: string;
  transaction?: GoTransaction & {
    action?: GoTransactionRequest["action"];
    outcome?: "committed" | "rolled_back" | "implicit_commit" | "unknown";
    prior_committed?: boolean;
  };
  query_count?: { source_result_id: string; scope_id: string; total: string };
  browse_count?: { source_result_id: string; total: string };
  plan?: GoPlanIdentity;
  id: string;
  export_id?: string;
  sql?: string;
  edit?: {
    plan_id: string;
    changes_applied: boolean;
    database_committed: boolean;
    outcome: "pending" | "committed" | "staged" | "rolled_back" | "unknown";
    affected_rows: number;
    refresh_required: boolean;
  };
  console_id: string;
  status:
    | "queued"
    | "waiting_review"
    | "running"
    | "cancel_requested"
    | "succeeded"
    | "failed"
    | "canceled"
    | "unknown";
  revision?: number;
  confirmation?: {
    id: string;
    kind: "review" | "warning";
    sql: string;
    expires_at: string;
  };
  review?: {
    sql?: string;
    state: "pending" | "approved" | "rejected" | "canceled" | "timed_out" | "failed";
    ticket_url?: string;
    reviewers?: string[];
    processor?: string;
    expires_at?: string;
    error_code?: string;
  };
  result_ids: string[];
  statement_results: { result_role?: string; result_id?: string; source_sql?: string; rows_affected?: string }[];
  error?: { code: string; message: string };
  audit_status: "pending" | "recorded" | "failed";
  started_at?: string;
  finished_at?: string;
}
export type GoExportFormat = "csv" | "xlsx";
export interface GoExport {
  id: string;
  filename?: string;
  execution_id?: string;
  console_id?: string;
  format: GoExportFormat;
  mode: "query" | "cached";
  status: GoExecution["status"] | "expired";
  rows: number;
  bytes: number;
  ready: boolean;
  truncated: boolean;
  error?: { code: string; message: string };
  expires_at?: string;
  limits: { max_rows: number; max_bytes: number; max_cell_chars: number; max_duration_seconds?: number };
}
export interface GoDownloadTicket {
  download_url: string;
  method: "POST";
  fields: { ticket: string };
  expires_at: string;
}
export interface GoBrowseOrder {
  column: string;
  desc: boolean;
}
export interface GoBrowseFilter {
  op: string;
  column?: string;
  values?: string[];
  children?: GoBrowseFilter[];
}
export interface GoBrowseRequest {
  confirm_reexecution?: boolean;
  schema?: string;
  table?: string;
  source_result_id?: string;
  action?: "page" | "refresh" | "append" | "count" | "export";
  where?: string;
  filter?: GoBrowseFilter;
  sort?: GoBrowseOrder[];
  offset?: number;
  page_size?: number;
  format?: GoExportFormat;
}
export interface GoBrowsePage {
  requires_reexecution_confirmation?: boolean;
  max_loaded_rows?: number;
  limit_reached?: "rows" | "bytes";
  supported: boolean;
  reason?: string;
  database: string;
  schema: string;
  table: string;
  where: string;
  filter?: GoBrowseFilter;
  sort: GoBrowseOrder[];
  offset: number;
  page_size: number;
  max_page_size: number;
  max_offset: number;
  stable: boolean;
  has_more: boolean | null;
  full_sql: string;
}
export interface GoBrowseDraft {
  where: string;
  filter?: GoBrowseFilter;
  sort: GoBrowseOrder[];
  page_size: number;
}
export interface GoQueryPageRequest {
  confirm_reexecution?: boolean;
  source_result_id: string;
  action: "page" | "count" | "export" | "refresh";
  offset?: number;
  page_size?: number;
  format?: GoExportFormat;
}
export interface GoQueryPage {
  requires_reexecution_confirmation?: boolean;
  supported: boolean;
  reason?: string;
  mode: "cache" | "database";
  scope_id?: string;
  ordered: boolean;
  offset: number;
  page_size: number;
  max_page_size: number;
  max_offset: number;
  has_more: boolean | null;
  read_only_reason?: string;
}
export interface GoRows {
  cursor_source?: GoProgramIdentity & { cells: { row: number; column: number }[] };
  source_sql?: string;
  query_page?: GoQueryPage;
  browse?: GoBrowsePage;
  id: string;
  columns: { name: string; data_type: string }[];
  rows: unknown[][];
  offset: number;
  total_rows: number;
  truncated: boolean;
  next_offset?: number;
}
export interface GoCopySelection {
  rows: number[];
  columns: number[];
}
export interface GoCopiedSQL {
  sql: string;
  row_count: number;
  notes: string[];
}
export interface GoEditColumn {
  index: number;
  name: string;
  data_type: string;
  editable: boolean;
  insertable: boolean;
  nullable: boolean;
  primary_key: boolean;
  generated: boolean;
  has_default?: boolean;
  default?: string;
  default_value?: string;
  reason?: string;
}
export interface GoEditMetadata {
  supported: boolean;
  reason?: string;
  mode: "query" | "table";
  schema: string;
  table: string;
  columns: GoEditColumn[];
  row_refs: string[];
  offset?: number;
  version: string | number;
}
export interface GoEditChange {
  op: "update" | "insert" | "delete";
  row_ref?: string;
  values?: Record<string, string | null>;
}
export interface GoEditPlan {
  plan_id: string;
  sql: string;
  change_count: number;
  update_count: number;
  insert_count: number;
  delete_count: number;
  expires_at: string;
}
export interface GoCompletion {
  document_version: number;
  from: number;
  to: number;
  items: {
    label: string;
    insert_text: string;
    kind: string;
    detail?: string;
    documentation?: string;
    filter_text?: string;
    sort_text?: string;
  }[];
}
export interface GoAnalysis {
  document_version: number;
  statements: {
    from: number;
    to: number;
    kind: string;
    may_write?: boolean;
    returns_rows?: boolean;
    implicit_commit?: boolean;
    transaction_control?: boolean;
  }[];
}
export interface GoRelation {
  schema: string;
  name: string;
  kind: string;
}
export interface GoCatalogRelation {
  can_create_trigger?: boolean;
  object_type?: string;
  database: string;
  schema: string;
  name: string;
  kind: "table" | "view";
  comment?: string;
}
export type GoProgramKind = "procedure" | "function" | "trigger" | "event";
export type GoProgramAction =
  | "create"
  | "edit"
  | "drop"
  | "invoke"
  | "setState"
  | "rename"
  | "readDefinition"
  | "fetchCursor";
export interface GoProgramRef {
  database: string;
  schema: string;
  name: string;
  kind: GoProgramKind;
  input_types?: { schema: string; name: string }[];
  table?: string;
}
export interface GoProgramIdentity {
  ref: GoProgramRef;
  oid?: number;
}
export interface GoProgramSummary extends GoProgramIdentity {
  label: string;
  signature?: string;
}
export interface GoProgramIntent extends GoProgramIdentity {
  baseline?: string;
  consoleId?: string;
  cursor?: { result_id: string; row: number; column: number; limit: number };
  action: GoProgramAction;
}
export interface GoProgramDraft {
  comment?: string;
  intent: GoProgramIntent;
  consoleId: string;
  definition: string;
  original?: GoProgramDefinition;
  stepCommands?: string[];
  requiresRecovery?: boolean;
  recoveryExecutionId?: string;
  environment?: Record<string, string>;
  currentStatus?: "visible" | "absent_or_hidden";
}
export type GoCatalogEntry = GoCatalogRelation | GoProgramSummary;
export interface GoCatalogCapabilities {
  version: number;
  collections: Record<string, { kinds: string[]; actions: string[] }>;
}
export interface GoProgramParameter {
  character_set?: string;
  collation?: string;
  position: number;
  name?: string;
  mode: string;
  type?: { schema: string; name: string };
  data_type: string;
  has_default?: boolean;
  default?: string;
  type_kind?: string;
}
export function programParameterType(parameter: GoProgramParameter) {
  const type = [parameter.data_type];
  if (parameter.character_set) type.push("CHARACTER SET", parameter.character_set);
  if (parameter.collation) type.push("COLLATE", parameter.collation);
  return type.join(" ");
}
export interface GoProgramDetail extends GoProgramIdentity {
  properties: Record<string, string | number | boolean | string[] | { schema: string; name: string } | null>;
  parameters?: GoProgramParameter[];
  related?: { ref: GoProgramRef | GoCatalogRelation; oid?: number; label: string; signature?: string }[];
  actions: string[];
}
export interface GoProgramDefinition extends GoProgramIdentity {
  status: "complete" | "restricted" | "truncated" | "unsupported";
  source: string;
  default_positions?: number[];
  next_offset?: number;
  environment?: Record<string, string>;
  version?: string;
  text?: string;
}

export interface GoCatalogColumn {
  name: string;
  data_type: string;
  nullable: boolean;
  comment?: string;
}
export interface GoCatalogSection {
  supported: boolean;
  deferred?: boolean;
  truncated?: boolean;
  items?: Record<string, string | number | boolean>[];
  text?: string;
  source?: string;
  error?: string | { code?: string; message?: string };
}
export interface GoCatalogInspect {
  column_ordinals?: Record<string, number>;
  columns_restricted?: boolean;
  database: string;
  schema: string;
  table: string;
  columns: GoCatalogColumn[];
  sections: Record<"primary_key" | "foreign_keys" | "indexes" | "defaults" | "ddl", GoCatalogSection> & {
    constraints?: GoCatalogSection;
  };
  truncated: boolean;
}
export interface GoCatalogPage<T> {
  database?: string;
  schema?: string;
  items: T[];
  next_cursor?: string;
  has_more: boolean;
}
export interface GoEvent {
  sequence: number;
  type: string;
  data: unknown;
}
export interface GoCapabilities {
  mode: "single" | "managed";
}

export class ChenGoError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly conflictRef?: GoProgramRef,
    public readonly field?: string
  ) {
    super(message);
  }
}

export function createChenGoApi(
  endpointUrl: string,
  fetchImpl: typeof fetch = fetch,
  options: { mode?: "single" | "managed" } = {}
) {
  // Chen authenticates with an explicit token kept in the workspace closure.
  let token = "";
  const authenticationRequestId = newChenRequestId();
  const single = options.mode === "single";
  function headers(mutation = false): HeadersInit {
    if (single) return token ? { token } : {};
    return buildHeaders(token, mutation ? getWebApiMutationHeaders() : {});
  }
  async function check(response: Response) {
    if (response.ok) return;
    let payload: { error?: { code?: string; message?: string; field?: string }; conflict_ref?: GoProgramRef } = {};
    try {
      payload = (await response.json()) || {};
    } catch {
      /* Do not expose upstream HTML or secrets. */
    }
    throw new ChenGoError(
      payload.error?.code || "http_error",
      payload.error?.message || `Chen request failed (${response.status})`,
      response.status,
      payload.conflict_ref,
      payload.error?.field
    );
  }
  async function fetchChen(path: string, init: RequestInit) {
    const url = chenPath(`/api/v1${path}`, endpointUrl);
    // Only same-origin web endpoints use site-relative paths. Their gateways may require cookies.
    const credentials = !single && url.startsWith("/") ? "same-origin" : "omit";
    const response = await fetchImpl(url, { ...init, credentials });
    await check(response);
    return response;
  }
  function send(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
    extraHeaders: HeadersInit = {},
    keepalive = false
  ) {
    return fetchChen(path, {
      method,
      ...(keepalive ? { keepalive } : {}),
      signal,
      headers: {
        ...headers(method !== "GET"),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...extraHeaders
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
  }
  async function request<T>(...args: Parameters<typeof send>): Promise<T> {
    const response = await send(...args);
    if (response.status === 204) return undefined as T;
    return response.json();
  }
  // Negotiate only in the URL. Older servers and recovery use the same idempotent body.
  async function submitExecution(
    path: string,
    body: { request_id: string; [key: string]: unknown },
    firstPage?: number,
    signal?: AbortSignal
  ) {
    const inline = firstPage && Number.isInteger(firstPage) && firstPage > 0 && firstPage <= 1000 &&
      !body.submit_review && !body.confirm_warnings;
    const params = inline ? `?first_page=${firstPage}&wait_ms=150` : "";
    const response = await send(path + params, "POST", body, signal);
    const receipt: GoExecution & { first_page?: GoRows } = await response.json();
    if (!inline || response.status !== 200 || receipt.request_id !== body.request_id) delete receipt.first_page;
    return receipt;
  }
  const id = encodeURIComponent;
  function catalogQuery(values: Record<string, string | number | undefined>) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value !== undefined) query.set(key, String(value));
    return query.toString();
  }
  return {
    async authenticate(connectToken: string) {
      if (single)
        throw new ChenGoError("mode_mismatch", "Direct connection mode does not accept a Core connection token", 400);
      const response = await request<{ token: string; session: GoWorkspaceSession }>(
        "/sessions",
        "POST",
        { connect_token: connectToken, request_id: authenticationRequestId },
        undefined,
        { "Idempotency-Key": authenticationRequestId }
      );
      token = response.token;
      return response.session;
    },
    async authenticateSelector(selector: string) {
      if (!single) throw new ChenGoError("mode_mismatch", "Managed mode requires a Core connection token", 400);
      const capabilities = await request<GoCapabilities>("/capabilities");
      if (capabilities.mode !== "single")
        throw new ChenGoError("mode_mismatch", "Direct database selection is unavailable on this service", 409);
      const response = await request<{ token: string; session: GoWorkspaceSession }>("/sessions", "POST", {
        selector,
        request_id: authenticationRequestId
      });
      token = response.token;
      return response.session;
    },
    mongoOperation: <T>(
      sessionId: string,
      operation: import("./mongo/mongoSource").MongoOperation,
      body: object,
      signal?: AbortSignal
    ) => request<T>(`/sessions/${id(sessionId)}/mongo/${id(operation)}`, "POST", body, signal),
    getSession: (sessionId: string) => request<GoWorkspaceSession>(`/sessions/${id(sessionId)}`),
    closeSession: (sessionId: string, keepalive = false) =>
      request<void>(`/sessions/${id(sessionId)}`, "DELETE", undefined, undefined, {}, keepalive),
    aiManifest: (sessionId: string, signal?: AbortSignal) =>
      request<unknown>(`/sessions/${id(sessionId)}/ai/manifest`, "GET", undefined, signal),
    aiMessage: (sessionId: string, frame: unknown, signal?: AbortSignal) =>
      request<void>(`/sessions/${id(sessionId)}/ai/messages`, "POST", frame, signal),
    openConsole: (
      sessionId: string,
      context: { database?: string; schema?: string } = {},
      purpose?: GoConsole["purpose"]
    ) => request<GoConsole>(`/sessions/${id(sessionId)}/consoles${purpose === "browse" ? "?purpose=browse" : ""}`, "POST", context),
    closeConsole: (consoleId: string, transactionRevision?: number) =>
      request<void>(`/consoles/${id(consoleId)}${transactionRevision === undefined ? "" : `?transaction_revision=${transactionRevision}`}`, "DELETE"),
    rollbackReceipt: (consoleId: string, requestId: string, revision: number, signal: AbortSignal) =>
      request<{ execution?: GoExecution; not_received?: boolean }>(
        `/consoles/${id(consoleId)}/rollback-receipt?${catalogQuery({ request_id: requestId, transaction_revision: String(revision) })}`,
        "GET",
        undefined,
        signal
      ),
    transactionState: (consoleId: string) =>
      request<{ state: "idle" | "active" | "failed" | "unknown" }>(
        `/consoles/${id(consoleId)}/transaction-state`,
        "GET",
        undefined,
        AbortSignal.timeout(4000)
      ),
    execute: (
      consoleId: string,
      sql: string,
      documentVersion: number,
      requestId: string,
      submitReview = false,
      confirmWarnings = false,
      estimatedPlan = false,
      transaction?: GoTransactionRequest,
      consoleMode = false,
      exclusive = false,
      signal?: AbortSignal,
      firstPage?: number
    ) =>
      submitExecution(`/consoles/${id(consoleId)}/executions`, {
        ...(transaction?.action
          ? { transaction_action: transaction.action, transaction_on_pending: transaction.onPending }
          : { sql }),
        ...(transaction?.revision ? { transaction_revision: transaction.revision } : {}),
        ...(transaction?.confirmImplicit ? { confirm_implicit_commit: true } : {}),
        ...(estimatedPlan ? { plan_mode: "ESTIMATED" } : {}),
        ...(consoleMode ? { console_mode: true } : {}),
        ...(exclusive ? { exclusive: true } : {}),
        document_version: documentVersion,
        request_id: requestId,
        ...(submitReview ? { submit_review: true } : {}),
        ...(confirmWarnings ? { confirm_warnings: true } : {})
      }, consoleMode || estimatedPlan || transaction ? undefined : firstPage, signal),
    queryPage: (
      consoleId: string,
      scope: GoQueryPageRequest,
      requestId: string,
      submitReview = false,
      confirmWarnings = false
    ) =>
      request<GoExecution>(`/consoles/${id(consoleId)}/query-page`, "POST", {
        ...scope,
        request_id: requestId,
        ...(submitReview ? { submit_review: true } : {}),
        ...(confirmWarnings ? { confirm_warnings: true } : {})
      }),
    browse: (
      consoleId: string,
      schema: string,
      table: string,
      requestId: string,
      submitReview = false,
      confirmWarnings = false,
      scope?: GoBrowseRequest,
      firstPage?: number
    ) =>
      submitExecution(`/consoles/${id(consoleId)}/browse`, {
        ...(scope || { schema, table }),
        request_id: requestId,
        ...(submitReview ? { submit_review: true } : {}),
        ...(confirmWarnings ? { confirm_warnings: true } : {})
      }, scope && (!scope.action || scope.action === "page") && !scope.offset && !scope.source_result_id &&
        !scope.where && !scope.filter && !scope.sort?.length && !scope.format ? firstPage : undefined),
    editMetadata: (consoleId: string, resultId: string, offset = 0, limit = 200, signal?: AbortSignal) =>
      request<GoEditMetadata>(
        `/consoles/${id(consoleId)}/results/${id(resultId)}/edit?offset=${offset}&limit=${limit}`,
        "GET",
        undefined,
        signal
      ),
    copySQL: (
      consoleId: string,
      resultId: string,
      operation: "insert" | "update",
      selection: GoCopySelection,
      signal?: AbortSignal
    ) =>
      request<GoCopiedSQL>(
        `/consoles/${id(consoleId)}/results/${id(resultId)}/copy-sql`,
        "POST",
        { operation, ...selection },
        signal
      ),
    previewEdits: (consoleId: string, resultId: string, changes: GoEditChange[], source: "grid" | "csv" = "grid") =>
      request<GoEditPlan>(`/consoles/${id(consoleId)}/results/${id(resultId)}/edits/preview`, "POST", {
        changes,
        source
      }),
    consoleObjectDetail: (consoleId: string, { ref, oid }: GoProgramIdentity, signal?: AbortSignal) =>
      request<GoProgramDetail>(`/consoles/${id(consoleId)}/object-detail`, "POST", { ref, oid }, signal),
    consoleObjectDefinition: (
      consoleId: string,
      { ref, oid }: GoProgramIdentity,
      signal?: AbortSignal,
      page?: { offset: number; version: string }
    ) =>
      request<GoProgramDefinition>(
        `/consoles/${id(consoleId)}/object-definition`,
        "POST",
        { ref, oid, ...page },
        signal
      ),
    previewProgram: (consoleId: string, body: GoProgramRequest, signal?: AbortSignal) =>
      request<GoProgramPlan>(`/consoles/${id(consoleId)}/object-plans/preview`, "POST", body, signal),
    applyProgram: (
      consoleId: string,
      planId: string,
      requestId: string,
      submitReview = false,
      confirmWarnings = false,
      transaction?: GoTransactionRequest,
      exclusive = false
    ) =>
      request<GoExecution>(`/consoles/${id(consoleId)}/object-plans/${id(planId)}/apply`, "POST", {
        request_id: requestId,
        submit_review: submitReview,
        confirm_warnings: confirmWarnings,
        ...(exclusive ? { exclusive: true } : {}),
        ...(transaction?.confirmImplicit
          ? { confirm_implicit_commit: true, transaction_revision: transaction.revision }
          : {})
      }),
    applyEdits: (consoleId: string, planId: string, requestId: string, submitReview = false, confirmWarnings = false) =>
      request<GoExecution>(`/consoles/${id(consoleId)}/edits/${id(planId)}/apply`, "POST", {
        request_id: requestId,
        ...(submitReview ? { submit_review: true } : {}),
        ...(confirmWarnings ? { confirm_warnings: true } : {})
      }),
    confirmExecution: (executionId: string, confirmationId: string, accepted: boolean) =>
      request<GoExecution>(`/executions/${id(executionId)}/confirm`, "POST", {
        confirmation_id: confirmationId,
        accepted
      }),
    plan: (executionId: string) => request<GoPlan>(`/executions/${id(executionId)}/plan`),
    explain: (consoleId: string, sql: string) =>
      request<{ sql: string }>(`/consoles/${id(consoleId)}/explain`, "POST", { sql }),
    exportQuery: (
      consoleId: string,
      sql: string,
      documentVersion: number,
      requestId: string,
      format: GoExportFormat,
      submitReview = false,
      confirmWarnings = false
    ) =>
      request<GoExecution>(`/consoles/${id(consoleId)}/exports`, "POST", {
        sql,
        document_version: documentVersion,
        request_id: requestId,
        format,
        ...(submitReview ? { submit_review: true } : {}),
        ...(confirmWarnings ? { confirm_warnings: true } : {})
      }),
    exportCached: (resultId: string, format: GoExportFormat, requestId: string, rows?: number) =>
      request<GoExport>(`/results/${id(resultId)}/exports`, "POST", {
        format,
        request_id: requestId,
        ...(rows !== undefined ? { rows } : {})
      }),
    getExport: (exportId: string) => request<GoExport>(`/exports/${id(exportId)}`),
    cancelExport: (exportId: string) => request<GoExport>(`/exports/${id(exportId)}/cancel`, "POST"),
    deleteExport: (exportId: string) => request<void>(`/exports/${id(exportId)}`, "DELETE"),
    async exportDownloadTicket(exportId: string) {
      const value = await request<GoDownloadTicket>(`/exports/${id(exportId)}/download-ticket`, "POST");
      // Only the connector's fixed download route may receive this one-use credential.
      if (value.method !== "POST" || value.download_url !== "/koko/chen/api/v1/downloads" || !value.fields?.ticket)
        throw new ChenGoError("invalid_download_ticket", "Invalid export download response", 502);
      return { ...value, download_url: chenPath("/api/v1/downloads", endpointUrl) };
    },
    objectRecovery: (consoleId: string, executionId: string) =>
      request<{
        ref: GoProgramRef;
        definition: string;
        environment?: Record<string, string>;
        current_status: "visible" | "absent_or_hidden";
      }>(`/consoles/${id(consoleId)}/executions/${id(executionId)}/object-recovery`, "POST"),
    execution: (executionId: string, signal?: AbortSignal) => request<GoExecution>(`/executions/${id(executionId)}`, "GET", undefined, signal),
    cancel: (executionId: string) => request<GoExecution>(`/executions/${id(executionId)}/cancel`, "POST"),
    releaseResult: (resultId: string) => request<void>(`/results/${id(resultId)}`, "DELETE"),
    rows: (resultId: string, offset = 0, limit = 50, signal?: AbortSignal) =>
      request<GoRows>(`/results/${id(resultId)}/rows?offset=${offset}&limit=${limit}`, "GET", undefined, signal),
    consoleContexts: (consoleId: string, after?: string, signal?: AbortSignal) =>
      request<GoCatalogPage<string>>(
        `/consoles/${id(consoleId)}/contexts?${catalogQuery({ after })}`,
        "GET",
        undefined,
        signal
      ),
    relations: (consoleId: string, prefix = "") =>
      request<{ items: GoRelation[] }>(`/consoles/${id(consoleId)}/relations?prefix=${id(prefix)}`),
    catalogDiagram: async (sessionId: string, options: DiagramOptions, signal?: AbortSignal) =>
      parseDiagram(
        await request<unknown>(
          `/sessions/${id(sessionId)}/catalog/diagram?${catalogQuery({ ...options })}`,
          "GET",
          undefined,
          signal
        ),
        options
      ),
    catalogOverview: async (sessionId: string, options: OverviewOptions, signal?: AbortSignal) =>
      parseOverview(
        await request<unknown>(
          `/sessions/${id(sessionId)}/catalog/overview?${catalogQuery({ ...options })}`,
          "GET",
          undefined,
          signal
        )
      ),
    catalogDdl: (sessionId: string, schema: string, table: string, signal?: AbortSignal, database?: string) =>
      request<GoCatalogSection>(
        `/sessions/${id(sessionId)}/catalog/ddl?${catalogQuery({ database, schema, table })}`,
        "GET",
        undefined,
        signal
      ),
    catalogInspect: (sessionId: string, schema: string, table: string, signal?: AbortSignal, database?: string) =>
      request<GoCatalogInspect>(
        `/sessions/${id(sessionId)}/catalog/inspect?${catalogQuery({ database, schema, table })}`,
        "GET",
        undefined,
        signal
      ),
    catalogDatabases: (sessionId: string, cursor?: string, signal?: AbortSignal) =>
      request<GoCatalogPage<{ name: string }>>(
        `/sessions/${id(sessionId)}/catalog/databases?${catalogQuery({ cursor, limit: 100 })}`,
        "GET",
        undefined,
        signal
      ),
    catalogSchemas: (sessionId: string, cursor?: string, signal?: AbortSignal, database?: string) =>
      request<GoCatalogPage<{ name: string }>>(
        `/sessions/${id(sessionId)}/catalog/schemas?${catalogQuery({ database, cursor, limit: 100 })}`,
        "GET",
        undefined,
        signal
      ),
    catalogCapabilities: (sessionId: string, database: string, signal?: AbortSignal) =>
      request<GoCatalogCapabilities>(
        `/sessions/${id(sessionId)}/catalog/capabilities?${catalogQuery({ database })}`,
        "GET",
        undefined,
        signal
      ),
    catalogSearch: async (
      sessionId: string,
      options: { database: string; q: string; cursor?: string },
      signal?: AbortSignal
    ) => {
      const page = await request<
        GoCatalogPage<{
          ref: GoProgramRef | GoCatalogRelation;
          label: string;
          signature?: string;
          oid?: number;
          object_type?: string;
        }>
      >(
        `/sessions/${id(sessionId)}/catalog/objects?${catalogQuery({ ...options, collection: "all", limit: 100 })}`,
        "GET",
        undefined,
        signal
      );
      const items: GoCatalogEntry[] = page.items.map((item) => {
        const ref = item.ref;
        if (ref.kind === "table" || ref.kind === "view") return { ...ref, object_type: item.object_type };
        return { ...item, ref: { ...ref, kind: ref.kind } };
      });
      return { ...page, items };
    },
    catalogPrograms: (
      sessionId: string,
      options: {
        database: string;
        schema?: string;
        collection: string;
        kind?: GoProgramKind;
        q?: string;
        cursor?: string;
        table?: string;
        function_oid?: number;
      },
      signal?: AbortSignal
    ) =>
      request<GoCatalogPage<GoProgramSummary>>(
        `/sessions/${id(sessionId)}/catalog/objects?${catalogQuery({ ...options, limit: 100 })}`,
        "GET",
        undefined,
        signal
      ),
    catalogObjectDetail: (sessionId: string, { ref, oid }: GoProgramIdentity, signal?: AbortSignal) =>
      request<GoProgramDetail>(`/sessions/${id(sessionId)}/catalog/object-detail`, "POST", { ref, oid }, signal),
    catalogObjectDefinition: (
      sessionId: string,
      { ref, oid }: GoProgramIdentity,
      signal?: AbortSignal,
      page?: { offset: number; version: string }
    ) =>
      request<GoProgramDefinition>(
        `/sessions/${id(sessionId)}/catalog/object-definition`,
        "POST",
        { ref, oid, ...page },
        signal
      ),
    catalogRelations: (
      sessionId: string,
      options: {
        database?: string;
        schema?: string;
        kind?: GoCatalogRelation["kind"];
        q?: string;
        cursor?: string;
      } = {},
      signal?: AbortSignal
    ) =>
      request<GoCatalogPage<GoCatalogRelation>>(
        // The original objects route is the relation collection on every supported Koko version.
        `/sessions/${id(sessionId)}/catalog/objects?${catalogQuery({ ...options, limit: 100 })}`,
        "GET",
        undefined,
        signal
      ),
    catalogColumns: (
      sessionId: string,
      schema: string,
      table: string,
      cursor?: string,
      signal?: AbortSignal,
      database?: string
    ) =>
      request<GoCatalogPage<GoCatalogColumn>>(
        `/sessions/${id(sessionId)}/catalog/columns?${catalogQuery({ database, schema, table, cursor, limit: 100 })}`,
        "GET",
        undefined,
        signal
      ),
    complete: (consoleId: string, document: string, position: number, version: number, signal?: AbortSignal) =>
      request<GoCompletion>(
        `/consoles/${id(consoleId)}/completion`,
        "POST",
        { document, position_utf16: position, document_version: version },
        signal
      ),
    analyze: (consoleId: string, document: string, version: number, signal?: AbortSignal) =>
      request<GoAnalysis>(
        `/consoles/${id(consoleId)}/analysis`,
        "POST",
        { document, document_version: version },
        signal
      ),
    async events(sessionId: string, after: number, signal: AbortSignal) {
      const response = await fetchChen(`/sessions/${id(sessionId)}/events`, {
        signal,
        headers: { ...headers(), Accept: "text/event-stream", ...(after ? { "Last-Event-ID": String(after) } : {}) }
      });
      if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body) {
        throw new ChenGoError("invalid_stream", "Chen event stream is unavailable", response.status);
      }
      return response.body;
    }
  };
}

export type ChenGoApi = ReturnType<typeof createChenGoApi>;
export function executionActive(execution: GoExecution | null | undefined) {
  return !!execution && ["queued", "waiting_review", "running", "cancel_requested"].includes(execution.status);
}

export function executionCanCancel(execution: GoExecution | null | undefined, capability?: boolean) {
  if (execution?.transaction?.action && execution.status !== "queued" && execution.status !== "waiting_review")
    return false;
  return (
    (capability !== false || execution?.status === "waiting_review") &&
    executionActive(execution) &&
    execution?.status !== "cancel_requested"
  );
}

// An earlier HTTP response may arrive after a terminal SSE event.
export function reconcileExecution(current: GoExecution | null, next: GoExecution) {
  if (!current || current.id !== next.id) return next;
  if (!executionActive(current) && executionActive(next)) return current;
  if (current.revision !== undefined && next.revision !== undefined && next.revision < current.revision) return current;
  if (current.audit_status === "failed" && next.audit_status !== "failed") return current;
  if (current.audit_status === "recorded" && next.audit_status === "pending") return current;
  if (current.revision !== undefined && next.revision !== undefined) return next;
  if (current.status === "cancel_requested" && executionActive(next)) return current;
  if (current.status === "running" && next.status === "queued") return current;
  if (current.status === "waiting_review" && next.status === "queued") return current;
  return next;
}
