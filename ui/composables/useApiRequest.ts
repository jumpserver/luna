import type { SnippetValue, SnippetVariableType } from "~/utils/snippetVariables";
import type {
  AssetDetail,
  AssetTreeKind,
  AssetTreeOrder,
  AssetTreeSearchTarget,
  AssetTreeSearchView,
  ConnectionTokenReuseResponse,
  PermedAccount,
  PermedProtocol,
  PermissionOrgs,
  PersonalAssetCredential,
  RdpGraphics,
  SettingResponse,
  TokenResponse,
  UserProfile
} from "~/types";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { compactApiErrorBody } from "~/utils/apiError";
import { ROOT_ORGANIZATION_ID } from "~/utils/organization";
import { pageLocation } from "~/utils/runtime";
import { isWebSessionLoggingOut } from "~/utils/webSessionLock";

export interface ApiRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
  path: string;
  service?: "core" | "kael";
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  orgId?: string;
  responseType?: "text";
  timeoutMs?: number;
  keepalive?: boolean;
}

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public data: any,
    contentType = ""
  ) {
    if (typeof data === "string") data = compactApiErrorBody(data, contentType);
    const fieldError =
      data && typeof data === "object"
        ? Object.values(data)
            .flat()
            .find((value) => typeof value === "string" && value.trim())
        : "";
    super(typeof data === "string" ? data : data?.detail || data?.code || fieldError || `HTTP ${status}`);
    this.data = data;
    this.name = "ApiRequestError";
  }
}

export interface AssetRenameResponse {
  asset?: string;
  asset_id?: string;
  id?: string;
  name?: string;
}

export interface AssetTreeParams {
  parent_key?: string;
  include_nodes?: boolean;
  include_assets?: boolean;
  node_page_size?: number;
  leaf_asset_page_size?: number;
  node_cursor?: string;
  asset_page_size?: number;
  asset_offset?: number;
  asset_order_by?: AssetTreeOrder;
  key?: string;
  n?: string;
  lv?: number;
  type?: string;
  category?: string;
  search?: string;
}

export interface UserAssetTreeMetricResource {
  type: "node" | "asset";
  id: string;
}

export interface UserAssetTreeMetricResult extends UserAssetTreeMetricResource {
  count: number;
}

export interface FavoriteFolderPayload {
  name: string;
  parent?: string | null;
}

export interface SmartEndpointParams {
  protocol: string;
  assetId?: string;
  sessionId?: string;
  token?: string;
}

export interface SqlSnippetPayload {
  name: string;
  args: string;
  module: string;
  scope?: "private" | "public";
}

export interface SqlSnippetListParams extends Record<string, unknown> {
  module?: string;
  limit: number;
  offset: number;
  name?: string;
  only_mine?: boolean;
  is_legacy?: boolean;
}

export interface CommandSnippetPayload extends SqlSnippetPayload {
  comment?: string;
  variable?: CommandSnippetVariablePayload[];
}

export interface CommandSnippetVariablePayload {
  id?: string;
  name: string;
  var_name: string;
  type: SnippetVariableType;
  required: boolean;
  tips?: string;
  extra_args?: string;
  group?: string;
  rules?: Record<string, unknown>;
  default_value?: SnippetValue;
  secret_default?: string;
  clear_secret_default?: boolean;
}

export interface PublicSettings {
  TOOL_USER_ENABLED?: boolean;
  ANNOUNCEMENT_ENABLED?: boolean;
  ANNOUNCEMENT?: { SUBJECT?: string; CONTENT?: string; DATE_START?: string; DATE_END?: string };
  CHAT_AI_ENABLED?: boolean;
  XPACK_LICENSE_IS_VALID?: boolean;
  TICKETS_ENABLED?: boolean;
  TERMINAL_RAZOR_ENABLED?: boolean;
  CONNECTION_TOKEN_REUSABLE?: boolean;
  XPACK_LICENSE_EDITION_ULTIMATE?: boolean;
  INTERFACE?: {
    login_title?: string;
    logo_logout?: string;
    version?: string;
  };
  XPACK_LICENSE_INFO?: {
    corporation?: unknown;
  };
  SECURITY_COMMAND_EXECUTION?: boolean;
  SECURITY_WATERMARK_ENABLED?: boolean;
  SECURITY_WATERMARK_CONSOLE_CONTENT?: string;
  SECURITY_WATERMARK_SESSION_CONTENT?: string;
  SECURITY_WATERMARK_WIDTH?: number;
  SECURITY_WATERMARK_HEIGHT?: number;
  SECURITY_WATERMARK_FONT_SIZE?: number;
  SECURITY_WATERMARK_COLOR?: string;
  SECURITY_WATERMARK_ROTATE?: number;
  VIEW_ASSET_ONLINE_SESSION_INFO?: boolean;
}

let lastAuthFailureAt = 0;
let webAuthFailurePromise: Promise<void> | null = null;
let lockSignOutUntil = 0;
let webSessionScope: string | undefined;
let webSessionLoggingOut = false;

export function setWebSessionAuthState(state: { session: { scope: string } | null; loggingOut: boolean }) {
  webSessionScope = state.session?.scope;
  webSessionLoggingOut = state.loggingOut;
}

const isWebLogoutPending = () => webSessionLoggingOut || isWebSessionLoggingOut(webSessionScope);

export function deferAuthFailureUntil(at: number) {
  if (Number.isFinite(at)) lockSignOutUntil = Math.max(lockSignOutUntil, Math.min(at, Date.now() + 5000));
}

interface WebSessionProfile {
  id: string;
  name?: string;
  username?: string;
  display_name?: string;
  org_id?: string;
  org_name?: string;
  org?: { id?: string; name?: string };
  system_roles?: UserProfile["system_roles"];
}

const PERSONAL_CREDENTIAL_CACHE_TTL_MS = 15_000;
const PERSONAL_CREDENTIAL_CACHE_MAX_ENTRIES = 128;

interface PersonalCredentialCacheScope {
  accountId: string;
  assetId: string;
  orgId: string;
  protocol: string;
  site: string;
}

interface PersonalCredentialCacheEntry {
  credentials: PersonalAssetCredential[];
  expiresAt: number;
  scope: PersonalCredentialCacheScope;
}

interface PersonalCredentialRequestEntry {
  promise: Promise<PersonalAssetCredential[]>;
  requestId: symbol;
  scope: PersonalCredentialCacheScope;
}

export interface PersonalCredentialCacheFilter {
  assetId?: string;
  orgId?: string;
  protocol?: string;
}

const personalCredentialCache = new Map<string, PersonalCredentialCacheEntry>();
const personalCredentialRequests = new Map<string, PersonalCredentialRequestEntry>();

const cachePersonalCredentials = (
  cacheKey: string,
  scope: PersonalCredentialCacheScope,
  credentials: PersonalAssetCredential[]
) => {
  const now = Date.now();
  for (const [key, entry] of personalCredentialCache) {
    if (entry.expiresAt <= now) personalCredentialCache.delete(key);
  }
  while (
    !personalCredentialCache.has(cacheKey) &&
    personalCredentialCache.size >= PERSONAL_CREDENTIAL_CACHE_MAX_ENTRIES
  ) {
    const oldestKey = personalCredentialCache.keys().next().value;
    if (oldestKey === undefined) break;
    personalCredentialCache.delete(oldestKey);
  }
  personalCredentialCache.set(cacheKey, {
    credentials,
    expiresAt: now + PERSONAL_CREDENTIAL_CACHE_TTL_MS,
    scope
  });
};

const getPersonalCredentialCacheScope = (
  assetId: string,
  protocol: string,
  orgId?: string
): PersonalCredentialCacheScope => {
  const userInfoStore = useUserInfoStore();
  return {
    accountId: userInfoStore.currentAccountId || "",
    assetId,
    orgId: orgId || userInfoStore.currentUser?.org?.id || "",
    protocol: protocol.trim().toLowerCase(),
    site: userInfoStore.currentSite || ""
  };
};

const getPersonalCredentialCacheKey = (scope: PersonalCredentialCacheScope) =>
  [scope.site, scope.accountId, scope.orgId, scope.assetId, scope.protocol].join("\u0000");

const matchesPersonalCredentialCacheFilter = (
  scope: PersonalCredentialCacheScope,
  filter: PersonalCredentialCacheFilter
) =>
  (!filter.assetId || scope.assetId === filter.assetId) &&
  (!filter.orgId || scope.orgId === filter.orgId) &&
  (!filter.protocol || scope.protocol === filter.protocol.trim().toLowerCase());

export function invalidatePersonalAssetCredentialCache(filter: PersonalCredentialCacheFilter = {}) {
  for (const [key, entry] of personalCredentialCache) {
    if (matchesPersonalCredentialCacheFilter(entry.scope, filter)) personalCredentialCache.delete(key);
  }
  for (const [key, entry] of personalCredentialRequests) {
    if (matchesPersonalCredentialCacheFilter(entry.scope, filter)) personalCredentialRequests.delete(key);
  }
  if (filter.assetId && filter.orgId) useEventBus().emit("personalCredentialsChanged", filter.orgId);
}

const isAuthFailure = (error: unknown) => {
  if (error instanceof ApiRequestError) return error.status === 401;
  const message = error instanceof Error ? error.message : String(error || "");
  return ["HTTP 401", "missing current api session", "status=401"].some((needle) => message.includes(needle));
};

const handleApiAuthFailure = () => {
  if (import.meta.server) return;
  if (isWebLogoutPending()) return;
  if (lockSignOutUntil > Date.now()) return;

  const userInfoStore = useUserInfoStore();
  if (!userInfoStore.loggedIn) return;

  const now = Date.now();
  if (now - lastAuthFailureAt < 1500) return;
  lastAuthFailureAt = now;

  userInfoStore.setUserLoggedIn(false);
  useEventBus().emit("clearAssets", undefined);
  redirectToWebLogin();
};

const handleWebApiAuthFailure = () => {
  if (import.meta.server) return;
  if (isWebLogoutPending()) return;
  const userInfoStore = useUserInfoStore();
  if (!userInfoStore.loggedIn) return;
  if (webAuthFailurePromise) return webAuthFailurePromise;

  const accountId = userInfoStore.currentAccountId;
  const userId = userInfoStore.currentUser?.userId;
  webAuthFailurePromise = (async () => {
    const profile = await getWebSessionProfile().catch(() => null);
    if (
      isWebLogoutPending() ||
      !userInfoStore.loggedIn ||
      userInfoStore.currentAccountId !== accountId ||
      userInfoStore.currentUser?.userId !== userId
    )
      return;

    // A late 401 can belong to the session replaced by login in another tab.
    if (profile && profile.id === userId) return;
    if (profile) {
      // Reinitialize the workspace if the shared Cookie now belongs to another user.
      userInfoStore.setUserLoggedIn(false);
      useEventBus().emit("clearAssets", undefined);
      pageLocation().reload();
      return;
    }
    handleApiAuthFailure();
  })().finally(() => {
    webAuthFailurePromise = null;
  });
  return webAuthFailurePromise;
};

const buildWebQuery = (request: ApiRequest) => {
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") {
      query.set(key, String(value));
    }
  }

  return query.toString();
};

// Session lifecycle requests need a form body so sendBeacon can pass the existing CSRF check.
export function notifyWebSessionClose(close: { scope?: string; page_id: string }) {
  if (import.meta.server || isDesktopRuntime()) return;
  const path = "/api/v1/authentication/user-session/";
  const csrf = new Headers(getWebApiMutationHeaders()).get("X-CSRFToken") || "";
  const body = new URLSearchParams({ ...close, csrfmiddlewaretoken: csrf });
  try {
    if (navigator.sendBeacon?.(withWebSitePrefix(path), body)) return;
  } catch {
    /* Fall back when the browser cannot queue a beacon. */
  }
  void apiRequest({ method: "POST", path, body: close, keepalive: true }).catch(() => {});
}

export async function webApiRequest<T>(
  request: ApiRequest,
  options: Pick<RequestInit, "cache" | "headers" | "signal"> = {}
): Promise<T> {
  const query = buildWebQuery(request);
  const url = [withWebSitePrefix(request.path), query].filter(Boolean).join("?");
  const hasBody = request.body !== undefined;
  const mutating = !["GET", "OPTIONS"].includes(request.method);
  const response = await fetch(url, {
    ...options,
    method: request.method,
    credentials: "include",
    ...(request.keepalive ? { keepalive: true } : {}),
    ...(request.timeoutMs !== undefined && !options.signal ? { signal: AbortSignal.timeout(request.timeoutMs) } : {}),
    headers: options.headers ?? {
      Accept: "application/json",
      ...(mutating ? getWebApiMutationHeaders(request.orgId) : getWebApiHeaders(request.orgId)),
      ...request.headers,
      ...(hasBody ? { "Content-Type": "application/json" } : {})
    },
    body: hasBody ? JSON.stringify(request.body) : undefined
  });

  const text = await response.text();
  if (response.ok && request.responseType === "text") return text as T;
  let data: any = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    if (response.status === 423 && data?.code === "web_session_locked") {
      globalThis.dispatchEvent?.(new Event("jms:web-session-locked"));
    }
    throw new ApiRequestError(response.status, data, response.headers.get("content-type") || "");
  }

  if (!text) {
    return null as T;
  }

  return data as T;
}

export async function getWebSessionProfile(connectionToken?: string): Promise<WebSessionProfile> {
  const signal = AbortSignal.timeout(5000);
  const paths = [
    connectionToken
      ? `/api/v1/users/profile/?fields_size=mini&token=${encodeURIComponent(connectionToken)}`
      : "/api/v1/users/profile/?fields_size=mini",
    "/api/v1/users/profile/",
    "/api/v1/profile/"
  ];
  let failure: unknown;
  for (const path of paths) {
    try {
      // Bypass apiRequest's 401 handler and organization scoping when checking identity.
      const profile = await webApiRequest<WebSessionProfile>(
        { method: "GET", path },
        { cache: "no-store", headers: { Accept: "application/json" }, signal }
      );
      if (typeof profile?.id !== "string" || !profile.id.trim()) throw new Error("Invalid web session profile");
      return { ...profile, id: profile.id.trim() };
    } catch (error) {
      if (signal.aborted || (error instanceof ApiRequestError && [401, 403].includes(error.status))) throw error;
      failure = error;
    }
  }
  throw failure;
}

async function desktopApiRequest<T>(request: ApiRequest): Promise<T> {
  const userInfoStore = useUserInfoStore();
  const scopedRequest = request.orgId || !userInfoStore.orgId ? request : { ...request, orgId: userInfoStore.orgId };

  try {
    // Electron IPC cannot clone Vue reactive proxies (ACL review stores body on a reactive item).
    return await desktopInvoke<T>("api_request", { request: JSON.parse(JSON.stringify(scopedRequest)) });
  } catch (error) {
    if (error && typeof error === "object" && !(error instanceof Error)) {
      const payload = error as { status?: unknown; data?: unknown; body?: unknown; message?: unknown };
      const status = Number(payload.status);
      if (Number.isFinite(status)) {
        throw new ApiRequestError(status, parseErrorData(payload.data ?? payload.body));
      }
    }

    const message =
      error instanceof Error
        ? error.message
        : error && typeof error === "object" && "message" in error
          ? String(error.message || "")
          : String(error || "");
    const match = message.match(/api request failed: status=(\d+), body=([\s\S]*)/);
    if (!match) {
      const payload = parseErrorData(message);
      if (payload && typeof payload === "object") {
        const status = Number((payload as { status?: unknown }).status);
        const data =
          (payload as { data?: unknown; body?: unknown; error?: unknown }).data ??
          (payload as { body?: unknown }).body ??
          (payload as { error?: unknown }).error;
        if (Number.isFinite(status)) throw new ApiRequestError(status, parseErrorData(data));
      }
      throw error;
    }
    throw new ApiRequestError(Number(match[1]), parseErrorData(match[2]));
  }
}

function parseErrorData(data: unknown) {
  let parsed = data;
  for (let depth = 0; depth < 2 && typeof parsed === "string"; depth++) {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      break;
    }
  }
  return parsed;
}

export async function apiRequest<T>(request: ApiRequest): Promise<T> {
  try {
    if (isDesktopRuntime()) {
      return await desktopApiRequest<T>(request);
    }

    return await webApiRequest<T>(request);
  } catch (error) {
    if (
      error instanceof ApiRequestError &&
      error.status === 401 &&
      (error.data?.code === "authentication_required" ||
        (request.path === "/api/v1/authentication/web-session/status/" && error.data?.code === "not_authenticated"))
    ) {
      throw error;
    }
    // Desktop auth failures are scoped by the main process's auth-session-expired
    // event. A late response from a previous account must not sign out its replacement.
    if (!isDesktopRuntime() && isAuthFailure(error)) await handleWebApiAuthFailure();
    throw error;
  }
}

export function getAssetTree(kind: AssetTreeKind, params: AssetTreeParams, orgId?: string): Promise<unknown> {
  const paths: Record<AssetTreeKind, string> = {
    authorization: "/api/v1/perms/users/self/nodes/children-with-assets/tree/",
    type: "/api/v1/perms/users/self/nodes/children-with-assets/category/tree/",
    search: "/api/v1/perms/users/self/assets/tree/"
  };

  return apiRequest<unknown>({
    method: "GET",
    path: paths[kind],
    query: params as Record<string, unknown>,
    orgId
  });
}

export function getUserAssetTreeMetrics(
  resources: UserAssetTreeMetricResource[],
  orgId?: string,
  tree: "authorization" | "favorite" = "authorization"
): Promise<{ results: UserAssetTreeMetricResult[] }> {
  return apiRequest({
    method: "POST",
    path: "/api/v1/perms/users/self/tree-metrics/",
    body: {
      tree,
      resources
    },
    orgId
  });
}

export function searchGrantedTree(
  view: AssetTreeSearchView,
  target: AssetTreeSearchTarget,
  keyword: string,
  order: AssetTreeOrder,
  limit: number
): Promise<{ results: unknown[]; truncated: boolean }> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/perms/users/self/assets/",
    query: {
      tree_view: view,
      tree_target: target,
      ...(target === "asset" ? { tree_flat: true } : {}),
      tree_search: keyword,
      tree_order: order,
      tree_limit: limit,
      tree_counts: false
    }
  });
}

interface FavoriteTreeResult {
  results: Array<{
    id: string;
    pId?: string;
    name: string;
    isParent?: boolean;
    assets_amount?: number;
    meta: { type: string; data: { id?: string; is_root?: boolean } };
  }>;
  asset_pagination?: { has_more: boolean; next_offset: number | null };
  current_folder_id?: string | null;
}

// Normal favorites span organizations. Search follows the active organization.
export function getFavoriteTreeChildren(folderId?: string, offset = 0, search = false): Promise<FavoriteTreeResult> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/perms/users/self/favorite-tree/",
    orgId: search ? undefined : ROOT_ORGANIZATION_ID,
    query: {
      ...(folderId ? { parent_id: folderId } : {}),
      include_assets: true,
      asset_page_size: 100,
      ...(offset ? { asset_offset: offset } : !search ? { include_asset_count: true } : {})
    }
  });
}

export function reconcileFavoriteAssets(): Promise<{ removed: number; restored: number; deleted: number }> {
  return apiRequest({
    method: "POST",
    path: "/api/v1/assets/favorite-assets/reconcile/",
    orgId: ROOT_ORGANIZATION_ID
  });
}

export function getFavoriteFolderChoices(assetId?: string): Promise<FavoriteTreeResult> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/perms/users/self/favorite-tree/",
    orgId: ROOT_ORGANIZATION_ID,
    query: {
      recursive: true,
      include_assets: false,
      include_asset_count: true,
      ...(assetId ? { asset_id: assetId } : {})
    }
  });
}

export function getAuthorizedAssets(
  params: {
    search?: string;
    protocols?: string;
    limit: number;
    offset: number;
    fields?: string;
    order?: AssetTreeOrder;
  },
  orgId?: string
): Promise<{ count: number; next: string | null; results: Record<string, unknown>[] }> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/perms/users/self/assets/",
    // Request only display fields; fields also makes the backend count the filtered assets exactly.
    query: { fields: "id,name,address,org_id,is_active", order: "name", ...params },
    orgId
  });
}

export function getFavoriteFolders(): Promise<unknown> {
  return apiRequest<unknown>({
    method: "GET",
    path: "/api/v1/assets/favorite-folders/"
  });
}

export function createFavoriteFolder(payload: FavoriteFolderPayload): Promise<unknown> {
  return apiRequest<unknown>({
    method: "POST",
    path: "/api/v1/assets/favorite-folders/",
    body: payload
  });
}

export function getFavoriteAssets(): Promise<unknown> {
  return apiRequest<unknown>({
    method: "GET",
    path: "/api/v1/assets/favorite-assets/",
    query: { compact: 1 }
  });
}

export function updateFavoriteFolder(id: string, payload: FavoriteFolderPayload): Promise<unknown> {
  return apiRequest<unknown>({
    method: "PATCH",
    path: `/api/v1/assets/favorite-folders/${id}/`,
    body: payload
  });
}

export function deleteFavoriteFolder(id: string): Promise<unknown> {
  return apiRequest<unknown>({
    method: "DELETE",
    path: `/api/v1/assets/favorite-folders/${id}/`
  });
}

export function favoriteAssetToFolder(assetId: string, folderId: string | null): Promise<unknown> {
  return apiRequest<unknown>({
    method: "POST",
    path: "/api/v1/assets/favorite-assets/",
    body: {
      asset: assetId,
      folder: folderId
    }
  });
}

export function favoriteAssetsToFolder(assetIds: string[], folderId: string | null): Promise<unknown> {
  return apiRequest<unknown>({
    method: "POST",
    path: "/api/v1/assets/favorite-assets/batch/",
    body: { assets: assetIds, folder: folderId }
  });
}

export function unfavoriteAssets(assetIds: string[]): Promise<unknown> {
  return apiRequest({
    method: "DELETE",
    path: "/api/v1/assets/favorite-assets/batch/",
    body: { assets: assetIds }
  });
}

export function getConnectMethods(assetId = ""): Promise<Record<string, unknown>> {
  return apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/v1/terminal/components/connect-methods/",
    query: assetId ? { asset_id: assetId } : undefined
  });
}

export function getPublicSettings(): Promise<PublicSettings> {
  return apiRequest<PublicSettings>({
    method: "GET",
    path: "/api/v1/settings/public/"
  });
}

interface LunaPreferences {
  graphics?: RdpGraphics;
  command_line?: Partial<SettingResponse["command_line"]>;
}

export function getLunaPreferences(): Promise<LunaPreferences> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/users/preference/",
    query: { category: "luna" }
  });
}

export function updateLunaPreferences(preferences: LunaPreferences): Promise<LunaPreferences> {
  return apiRequest({
    method: "PATCH",
    path: "/api/v1/users/preference/",
    query: { category: "luna" },
    body: preferences
  });
}

export function getSessionOnlineNum(assetId: string, account: string): Promise<{ count: number }> {
  return apiRequest<{ count: number }>({
    method: "GET",
    path: "/api/v1/terminal/sessions/online-info/",
    query: { asset_id: assetId, account }
  });
}

export function getUserPermissions(orgId?: string): Promise<PermissionOrgs> {
  return apiRequest<PermissionOrgs>({
    method: "GET",
    path: "/api/v1/users/profile/permissions/",
    orgId
  });
}

export function getUserProfile(): Promise<UserProfile> {
  return apiRequest<UserProfile>({
    method: "GET",
    path: "/api/v1/users/profile/",
    query: {
      fields: [
        "id",
        "name",
        "username",
        "email",
        "avatar_url",
        "phone",
        "wechat",
        "source",
        "mfa_level",
        "mfa_enabled",
        "is_active",
        "is_valid",
        "is_expired",
        "date_joined",
        "last_login",
        "date_expired",
        "system_roles",
        "org_roles"
      ].join(",")
    }
  });
}

export function getSmartEndpoint(
  params: SmartEndpointParams,
  orgId?: string
): Promise<{
  value?: string;
  host?: string;
  port?: number;
  http_port?: number;
  https_port?: number;
  web_proxy_port?: number;
  magnus_port?: number;
}> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/terminal/endpoints/smart/",
    query: {
      protocol: params.protocol,
      asset_id: params.assetId,
      session_id: params.sessionId,
      token: params.token
    },
    orgId
  });
}

export function createConnectionToken(
  body: unknown,
  orgId?: string,
  options: { faceMonitorToken?: string; admin?: boolean; aclStepwise?: boolean } = {}
): Promise<TokenResponse> {
  const query: Record<string, unknown> = {};
  if (options.faceMonitorToken) query.face_monitor_token = options.faceMonitorToken;
  if (options.aclStepwise) query.acl_stepwise = true;

  return apiRequest<TokenResponse>({
    method: "POST",
    path: options.admin ? "/api/v1/authentication/admin-connection-token/" : "/api/v1/authentication/connection-token/",
    ...(Object.keys(query).length > 0 ? { query } : {}),
    body,
    orgId
  });
}

export function advanceConnectionAcl(
  tokenId: string,
  body: Record<string, unknown>,
  orgId?: string,
  admin?: boolean
): Promise<TokenResponse> {
  return apiRequest<TokenResponse>({
    method: "POST",
    path: `/api/v1/authentication/${admin ? "admin-connection-token" : "connection-token"}/${encodeURIComponent(tokenId)}/acl/`,
    body,
    orgId
  });
}

export function advanceConnectionAclBatch(
  tokenIds: string[],
  body: Record<string, unknown>,
  orgId?: string,
  admin?: boolean
): Promise<TokenResponse[]> {
  return apiRequest<TokenResponse[]>({
    method: "POST",
    path: `/api/v1/authentication/${admin ? "admin-connection-token" : "connection-token"}/acl/batch/`,
    body: { ...body, token_ids: tokenIds },
    orgId
  });
}

export function getFaceVerifyState(
  token: string
): Promise<{ is_finished: boolean; success: boolean; error_message?: string }> {
  return apiRequest({
    method: "GET",
    path: "/api/v1/authentication/face/context/",
    query: { token }
  });
}

export function getLocalClientUrl(tokenId: string, query?: Record<string, unknown>): Promise<{ url: string }> {
  return apiRequest<{ url: string }>({
    method: "GET",
    path: `/api/v1/authentication/connection-token/${encodeURIComponent(tokenId)}/client-url/`,
    query
  });
}

export function getConnectionRdpFile(tokenId: string, query: Record<string, unknown>, orgId?: string): Promise<string> {
  return apiRequest<string>({
    method: "GET",
    path: `/api/v1/authentication/connection-token/${encodeURIComponent(tokenId)}/rdp-file/`,
    query,
    orgId,
    responseType: "text"
  });
}

export function getConnectionSvncFile(tokenId: string, reusable: boolean, orgId?: string): Promise<string> {
  return apiRequest<string>({
    method: "POST",
    path: `/api/v1/authentication/connection-token/${encodeURIComponent(tokenId)}/svnc-file/`,
    body: { reusable },
    orgId,
    responseType: "text"
  });
}

export function exchangeConnectionToken(tokenId: string, aclStepwise = false): Promise<TokenResponse> {
  return apiRequest<TokenResponse>({
    method: "POST",
    path: "/api/v1/authentication/connection-token/exchange/",
    ...(aclStepwise ? { query: { acl_stepwise: true } } : {}),
    body: { id: tokenId }
  });
}

export function setConnectionTokenReusable(
  tokenId: string,
  isReusable: boolean
): Promise<ConnectionTokenReuseResponse> {
  return apiRequest<ConnectionTokenReuseResponse>({
    method: "PATCH",
    path: `/api/v1/authentication/connection-token/${encodeURIComponent(tokenId)}/reuse/`,
    body: { is_reusable: isReusable }
  });
}

export function getCommandSnippets(): Promise<unknown> {
  return apiRequest<unknown>({
    method: "GET",
    path: "/api/v1/ops/scripts/",
    query: { only_mine: true }
  });
}

export function getCommandSnippetVariableForm(scriptId: string): Promise<unknown> {
  return apiRequest<unknown>({
    method: "OPTIONS",
    path: "/api/v1/ops/variables/form-data/",
    query: { script: scriptId, t: Date.now() }
  });
}

export function createCommandSnippet(payload: CommandSnippetPayload): Promise<unknown> {
  return apiRequest<unknown>({
    method: "POST",
    path: "/api/v1/ops/scripts/",
    body: payload
  });
}

export function updateCommandSnippet(id: string, payload: Partial<CommandSnippetPayload>): Promise<unknown> {
  return apiRequest<unknown>({
    method: "PATCH",
    path: `/api/v1/ops/scripts/${encodeURIComponent(id)}/`,
    body: payload
  });
}

export function deleteCommandSnippet(id: string): Promise<unknown> {
  return apiRequest<unknown>({
    method: "DELETE",
    path: `/api/v1/ops/scripts/${encodeURIComponent(id)}/`
  });
}

export const chenFavoritesPath = "/api/v1/ops/chen-favorites/";

// Core's virtual "All organizations" view cannot own a favorite.
export const isChenFavoriteOrg = (orgId?: string): orgId is string =>
  !!orgId && orgId !== "00000000-0000-0000-0000-000000000000";

export function getSqlSnippets(query: SqlSnippetListParams, orgId: string): Promise<unknown> {
  return apiRequest({ method: "GET", path: chenFavoritesPath, query, orgId });
}

function sqlFavoriteBody({ name, args, module, scope = "private" }: SqlSnippetPayload) {
  return { name, content: args, module, scope };
}

export function createSqlSnippet(payload: SqlSnippetPayload, orgId: string): Promise<unknown> {
  return apiRequest({ method: "POST", path: chenFavoritesPath, body: sqlFavoriteBody(payload), orgId });
}

export function updateSqlSnippet(id: string, payload: Required<SqlSnippetPayload>, orgId: string): Promise<unknown> {
  return apiRequest({
    method: "PATCH",
    path: `${chenFavoritesPath}${encodeURIComponent(id)}/`,
    body: sqlFavoriteBody(payload),
    orgId
  });
}

export function deleteSqlSnippet(id: string, orgId: string): Promise<unknown> {
  return apiRequest({ method: "DELETE", path: `${chenFavoritesPath}${encodeURIComponent(id)}/`, orgId });
}

export function getAssetDetailRequest(assetId: string, orgId?: string): Promise<AssetDetail> {
  return apiRequest<AssetDetail>({
    method: "GET",
    path: `/api/v1/perms/users/self/assets/${encodeURIComponent(assetId)}/`,
    orgId
  });
}

export function getConsoleAssetDetail(
  assetId: string,
  orgId?: string
): Promise<AssetDetail & { protocols?: PermedProtocol[] }> {
  return apiRequest({
    method: "GET",
    path: `/api/v1/assets/assets/${encodeURIComponent(assetId)}/`,
    orgId
  });
}

export function getAccountDetail(accountId: string, orgId?: string): Promise<PermedAccount> {
  return apiRequest({
    method: "GET",
    path: `/api/v1/accounts/accounts/${encodeURIComponent(accountId)}/`,
    orgId
  });
}

export function getPersonalAssetCredential(credentialId: string, orgId?: string): Promise<PersonalAssetCredential> {
  return apiRequest({
    method: "GET",
    path: `/api/v1/accounts/personal-asset-credentials/${encodeURIComponent(credentialId)}/`,
    orgId
  });
}

export async function getPersonalAssetCredentials(
  assetId: string,
  protocol: string,
  orgId?: string
): Promise<PersonalAssetCredential[]> {
  const scope = getPersonalCredentialCacheScope(assetId, protocol, orgId);
  const cacheKey = getPersonalCredentialCacheKey(scope);
  const cached = personalCredentialCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.credentials;
  if (cached) personalCredentialCache.delete(cacheKey);

  const pending = personalCredentialRequests.get(cacheKey);
  if (pending) return pending.promise;

  const requestId = Symbol(cacheKey);
  const request = apiRequest<PersonalAssetCredential[] | { results?: PersonalAssetCredential[] }>({
    method: "GET",
    path: "/api/v1/accounts/personal-asset-credentials/",
    query: {
      asset: scope.assetId,
      protocol: scope.protocol,
      is_active: true,
      limit: 1000
    },
    orgId: scope.orgId || undefined
  })
    .then((response) => {
      const credentials = Array.isArray(response) ? response : response.results || [];
      if (personalCredentialRequests.get(cacheKey)?.requestId === requestId) {
        cachePersonalCredentials(cacheKey, scope, credentials);
      }
      return credentials;
    })
    .finally(() => {
      if (personalCredentialRequests.get(cacheKey)?.requestId === requestId) {
        personalCredentialRequests.delete(cacheKey);
      }
    });

  personalCredentialRequests.set(cacheKey, { promise: request, requestId, scope });
  return request;
}

export function renameAsset(assetId: string, name: string, orgId?: string): Promise<AssetRenameResponse | null> {
  return apiRequest<AssetRenameResponse | null>({
    method: "POST",
    path: "/api/v1/assets/my-asset/",
    body: {
      asset: assetId,
      name,
      oid: orgId || undefined
    }
  });
}

export function favoriteAsset(assetId: string): Promise<unknown> {
  return apiRequest<unknown>({
    method: "POST",
    path: "/api/v1/assets/favorite-assets/",
    body: { asset: assetId }
  });
}

export function unfavoriteAsset(assetId: string): Promise<unknown> {
  return apiRequest<unknown>({
    method: "DELETE",
    path: "/api/v1/assets/favorite-assets/",
    query: { asset: assetId }
  });
}
