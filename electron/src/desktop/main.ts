import type { WebProxyPageErrorSummary } from "@jumpserver/web-proxy/page-errors";
import type { MenuItemConstructorOptions, WebContents } from "electron";
import type { ShortcutOverrides } from "../../../ui/shared/shortcuts";
import type { ClientLoginPolicy, ClientLoginSession, ClientPolicyNotice } from "../../../ui/types/index";
import type { ClientSessionBinding } from "../auth/service";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, constants as fsConstants } from "node:fs";
import { access, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createWebProxyManager } from "@jumpserver/web-proxy/manager";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  shell,
  Tray
} from "electron";
import * as pty from "node-pty";
import { normalizeLanguageCode } from "../../../i18n/language";
import enMessages from "../../../i18n/locales/en.json";
import esMessages from "../../../i18n/locales/es.json";
import frMessages from "../../../i18n/locales/fr.json";
import jaMessages from "../../../i18n/locales/ja.json";
import koMessages from "../../../i18n/locales/ko.json";
import ptBrMessages from "../../../i18n/locales/pt_br.json";
import ruMessages from "../../../i18n/locales/ru.json";
import trMessages from "../../../i18n/locales/tr.json";
import viMessages from "../../../i18n/locales/vi.json";
import zhMessages from "../../../i18n/locales/zh.json";
import zhHantMessages from "../../../i18n/locales/zh_hant.json";
import { isLocalAiSettingsCommand, LocalAiError, withLocalAiErrors } from "../../../ui/shared/codex/errorProtocol";
import {
  matchesShortcut,
  normalizeShortcutOverrides,
  shortcutAccelerator,
  shortcutBindings,
  shortcutDefinitions
} from "../../../ui/shared/shortcuts";
import { clientLoginExpiryMessage } from "../../../ui/utils/clientLoginPolicy";
import runtimePackage from "../../package.json";
import { ApplicationConfigService } from "../apps/application-config";
import { LocalApplicationLauncher } from "../apps/local-app-launcher";
import { listSystemFonts } from "../apps/system-fonts";
import { discoverProfile, installedHelperAvailable, installProfile, uninstallProfile } from "../auth/enroll";
import { verifiedBundle } from "../auth/enrollment-bundle";
import { isOAuthCallbackUrl } from "../auth/oauth-callback";
import { installedProfile, PrivateAccess } from "../auth/private-access";
import { loadPrivateOptions, preferencesFile, savePrivateOption } from "../auth/private-preferences";
import { DesktopAuthService } from "../auth/service";
import { CodexInstallation } from "../codex/installation";
import { LocalCodexService } from "../codex/service";
import { FaceEngineManager } from "../face/manager";
import { isFaceLiveWebSocket } from "../face/socket-policy";
import { FfmpegPluginManager } from "../replay/ffmpeg-plugin";
import { OfflineRecordingStore } from "../replay/offline-recordings";
import { ReplayTranscoder } from "../replay/transcoder";
import { WebVideoRecording } from "../replay/web-recording";
import { readableToWebBody } from "../shared/bytes";
import {
  decodeClientProtocolPayload,
  findClientProtocolUrl,
  isOpenClientUrl,
  isWebAssetClientProtocolPayload,
  normalizeClientProtocolUrl,
  openClientSite
} from "../shared/client-protocol";
import {
  activateDebugLogService,
  DebugLogService,
  electronLog,
  parsePersistedDebugLogEnabled
} from "../shared/debug-log";
import { editCopyAccelerator, menuCommandTargetLabel } from "../shared/menu-command";
import { productNameAllowsDevTools } from "../shared/product-name";
import { certificateSiteOrigin, SiteCertificateService } from "../shared/site-certificates";
import { parseUrl, toFetchUrl } from "../shared/url";
import { chenExportTarget, saveChenDownload } from "./chen-export";
import { ClientPolicyNoticeLayers } from "./client-policy-notices";
import { ClipboardHistoryService } from "./clipboard-history";
import { resolveExecutablePath } from "./executable-path";
import { statBatch } from "./file-metadata";
import { extractZipArchive } from "./zip-extract";

const electronDir = __dirname;
const appRoot = app.getAppPath();
const rendererUrl = process.env.JMS_ELECTRON_RENDERER_URL || "http://localhost:3000/luna/";
const isDevelopment = process.env.JMS_ELECTRON_DEV === "1" || !app.isPackaged;
const projectRoot = isDevelopment ? path.resolve(appRoot, "..") : process.resourcesPath;
const macDockIconSize = 512;
const macDockIconInset = 48;
const trayIconSize = process.platform === "darwin" ? 20 : 16;
const defaultProductName = "JumpServer";
const productName = app.getName();
const allowDevTools = isDevelopment || productNameAllowsDevTools(productName, String(runtimePackage.version || ""));
if (isDevelopment) console.info(`[electron] ${app.getName()} ${app.getVersion()}`);
const windows = new Map();
const clickableNotifications = new Set<Notification>();
const attentionCounts = new Map<string, number>();

// ponytail: app.setBadgeCount shows on the macOS Dock and Linux Unity launchers; Windows has no app badge.
function setAttentionCount(label: string, count: number) {
  if (count > 0) attentionCounts.set(label, count);
  else attentionCounts.delete(label);
  app.setBadgeCount([...attentionCounts.values()].reduce((total, value) => total + value, 0));
}
const windowSessionBindings = new WeakMap<WebContents, ReturnType<DesktopAuthService["captureSessionBinding"]>>();
const lockedWindowCommands = new Set([
  "plugin:event|listen",
  "plugin:event|unlisten",
  "plugin:store|load",
  "plugin:store|get",
  "close_window",
  "minimize_window",
  "toggle_maximize_window",
  "plugin:app|version",
  "plugin:app|name",
  "plugin:os|locale",
  "set_api_org",
  "get_config",
  "site_certificate_policy",
  "site_certificate_info",
  "get_ffmpeg_plugin_status",
  "list_system_fonts",
  "api_stream_cancel",
  "resize_local_shell",
  "close_local_shell",
  "face_engine_status",
  "face_engine_process_frame",
  "face_engine_stop_session",
  "set_web_proxy_view_active",
  "set_web_proxy_view_bounds",
  "set_web_proxy_view_color_scheme",
  "close_web_proxy_view",
  "cancel_transcode"
]);
const codexHosts = new Map<ClientSessionBinding, LocalCodexService>();
const codexInstallation = new CodexInstallation(
  path.join(app.getPath("userData"), "codex-runtime"),
  (url, init) => net.fetch(url, init),
  (status) => emitDesktopEvent("local-codex-runtime", status)
);
function requireCodexKeyStorage() {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
  )
    throw new LocalAiError(
      "LOCAL_AI_CREDENTIAL_STORAGE_UNAVAILABLE",
      "OS encrypted credential storage is unavailable; use your existing Codex configuration"
    );
}
const subscriptions = new Map();
const stores = new Map();
let shortcutOverrides: ShortcutOverrides = {};
const shortcutRecorders = new WeakSet();
const shortcutEnvironment = { mac: process.platform === "darwin", desktop: true };
const localShellSessions = new Map();
const clipboardHistory = new ClipboardHistoryService(() => clipboard.readText());
const apiStreams = new Map();
let authService;
let debugLogService: DebugLogService;
const webProxyManager = createWebProxyManager({
  emit: emitDesktopEvent,
  labelForWindow,
  log: electronLog,
  language: () => authService?.currentLanguage || app.getLocale(),
  startRecording: (options) => WebVideoRecording.start(options, path.join(electronDir, "web-recording-preload.js"))
});
function logWebProxyPageErrors(label: string, errors: WebProxyPageErrorSummary[]) {
  debugLogService.record("error", ["web proxy page errors", label, errors]);
}

function setDebugLogEnabled(enabled: boolean) {
  // Detaching observers flushes pending errors while the previous log is still open.
  webProxyManager.setPageErrorLogger(enabled ? logWebProxyPageErrors : undefined);
  debugLogService.setEnabled(enabled);
}

const clientNoticeLayers = new ClientPolicyNoticeLayers({
  url: () => rendererTarget("/luna/auth/client-notices"),
  preload: path.join(electronDir, "preload.js"),
  serveApp: serveAppRequest,
  dismiss: (host, id) => emitDesktopEvent("client-policy-notice-dismiss", id, labelForWindow(host))
});
const allowedChenOrigins = new Set<string>();
const allowedKokoOrigins = new Set();
const configuredConnectorSessions = new WeakSet();
const allowedPaths = new Set([
  os.homedir(),
  app.getPath("userData"),
  process.resourcesPath,
  path.join(projectRoot, "plugins")
]);
const clientPolicyNotices = new Map<string, ClientPolicyNotice[]>();
let nextSubscriptionId = 1;
let nextStoreId = 1;
let tray;
let idleLockTimer: ReturnType<typeof setInterval> | undefined;
let trayRecentConnections = [];
let trayQuickConnectEnabled = false;
let applicationConfig;
let siteCertificates: SiteCertificateService;
let localApplicationLauncher;
let offlineRecordings;
let replayTranscoder;
let ffmpegPlugin;
let faceEngine;
let appIcon;
let allowCloseDuringTranscode = false;
let closeConfirmationPending = false;

protocol.registerSchemesAsPrivileged([
  {
    scheme: "jms-app",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  },
  {
    scheme: "jms-asset",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
]);

function isAllowedSender(frame) {
  if (!frame?.url) return false;
  try {
    const url = parseUrl(frame.url);
    if (url.protocol === "jms-app:") return true;
    return isDevelopment && ["localhost", "127.0.0.1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function normalizedHttpOrigin(value, label) {
  const url = parseUrl(value);
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error(`${label} must be an HTTP/HTTPS origin without credentials`);
  }
  return url.origin;
}

function resolveConnectorEndpoint(
  smartEndpoint: string,
  component: "chen" | "koko",
  binding: ReturnType<DesktopAuthService["captureSessionBinding"]>
) {
  const origin = normalizedHttpOrigin(
    smartEndpoint || authService.getRequestSession(binding).origin,
    `${component} endpoint`
  );
  (component === "chen" ? allowedChenOrigins : allowedKokoOrigins).add(origin);
  electronLog.info(`${component} endpoint ${origin}`);
  return origin;
}

function installConnectorSessionHooks(targetSession) {
  if (configuredConnectorSessions.has(targetSession)) return;
  configuredConnectorSessions.add(targetSession);
  const socketPatterns = ["ws", "wss"].map((scheme) => `${scheme}://*/*`);
  targetSession.webRequest.onBeforeSendHeaders({ urls: socketPatterns }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    void (async () => {
      let isFaceSocket = false;
      let isConnectorSocket = false;
      try {
        const target = parseUrl(details.url);
        const httpOrigin = `${target.protocol === "wss:" ? "https:" : "http:"}//${target.host}`;
        // Lion is hosted by Koko and needs the same desktop WebSocket origin handling.
        const isChenSocket = allowedChenOrigins.has(httpOrigin);
        const isKokoSocket =
          (target.pathname.startsWith("/koko/ws/") || target.pathname.startsWith("/koko/lion/ws/")) &&
          allowedKokoOrigins.has(httpOrigin);
        isFaceSocket = isFaceLiveWebSocket(details.url, httpOrigin);
        isConnectorSocket = isKokoSocket || isFaceSocket || isChenSocket;
        if (isConnectorSocket) {
          const originHeader = Object.keys(requestHeaders).find((name) => name.toLowerCase() === "origin") || "Origin";
          requestHeaders[originHeader] = httpOrigin;

          // Connector HTTP uses an isolated site session. Supply its cookies to
          // renderer WebSockets without copying them into the shared default session.
          const cookies = await siteCertificates.cookiesForUrl(`${httpOrigin}${target.pathname}`);
          const cookieHeader = Object.keys(requestHeaders).find((name) => name.toLowerCase() === "cookie") || "Cookie";
          delete requestHeaders[cookieHeader];
          if (cookies.length) {
            requestHeaders[cookieHeader] = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
          }
          if (isFaceSocket) {
            const source = [...windows.values()].find(
              (win) => !win.isDestroyed() && win.webContents.id === details.webContentsId
            );
            const binding = source ? (windowSessionBindings.get(source.webContents) ?? null) : null;
            const sourceSession = authService.getRequestSession(binding);
            if (normalizedHttpOrigin(sourceSession.origin, "JumpServer site") !== httpOrigin)
              throw new Error("FaceLive endpoint does not match this window's login");
            const bearer = await authService.freshToken(
              sourceSession.origin,
              sourceSession.sessionKey,
              sourceSession.bearerToken
            );
            if (authService.getRequestSession(binding) !== sourceSession)
              throw new Error("Client login changed during websocket request");
            const authorization =
              Object.keys(requestHeaders).find((name) => name.toLowerCase() === "authorization") || "Authorization";
            requestHeaders[authorization] = `Bearer ${bearer}`;
          }
        }
      } catch {
        if (isConnectorSocket) {
          callback({ cancel: true });
          return;
        }
        // Leave headers untouched when the connector URL is malformed.
      }
      callback({ requestHeaders });
    })();
  });
}

function rendererDevOrigin() {
  if (!isDevelopment) return "";
  try {
    return new URL(rendererUrl).origin;
  } catch {
    // leave empty when the renderer URL is not absolute
    return "";
  }
}

async function proxyChenRequest(request, url) {
  const origin = request.headers.get("origin");
  const devOrigin = rendererDevOrigin();
  if (origin && origin !== "jms-app://app" && origin !== devOrigin) {
    return new Response("Forbidden renderer origin", { status: 403 });
  }
  const corsHeaders = new Headers();
  if (origin && origin === devOrigin) {
    corsHeaders.set("access-control-allow-origin", devOrigin);
    corsHeaders.set("access-control-allow-credentials", "true");
    corsHeaders.set("access-control-allow-methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    corsHeaders.set(
      "access-control-allow-headers",
      request.headers.get("access-control-request-headers") || "content-type"
    );
    corsHeaders.set("vary", "Origin");
  }
  const endpoint = url.searchParams.get("__jms_chen_endpoint") || "";
  url.searchParams.delete("__jms_chen_endpoint");
  if (!allowedChenOrigins.has(endpoint)) return new Response("Forbidden Chen endpoint", { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  const target = parseUrl(`${url.pathname}${url.search}`, endpoint);
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name === "origin" || name === "referer" || name === "host" || name.startsWith("sec-fetch-")) {
      headers.delete(name);
    }
  }
  const method = request.method.toUpperCase();
  const proxied = new Request(target, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : request.body,
    duplex: request.body ? "half" : undefined,
    credentials: "include",
    redirect: "manual"
  });
  const response = await siteCertificates.fetch(proxied);
  const responseHeaders = new Headers(response.headers);
  corsHeaders.forEach((value, name) => responseHeaders.set(name, value));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders
  });
}

function pathWithin(candidate, roots: Iterable<string>) {
  const resolved = path.resolve(String(candidate));
  const allowed = [...roots].some(
    (root) => resolved === root || resolved.startsWith(`${path.resolve(root)}${path.sep}`)
  );
  if (!allowed) throw new Error(`Path is outside the desktop file scope: ${resolved}`);
  return resolved;
}

function normalizePath(candidate) {
  return pathWithin(candidate, allowedPaths);
}

// jms-asset serves only app-owned media: offline recordings and plugin icons. Remote frames share the
// default session, so it must never expose the wider renderer file scope (home directory, userData secrets).
function assetRoots() {
  return [
    path.join(app.getPath("userData"), "offline-recordings"),
    process.resourcesPath,
    path.join(projectRoot, "plugins"),
    applicationConfig?.userPluginsDir
  ].filter(Boolean);
}

function windowForEvent(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) throw new Error("Desktop window is no longer available");
  return win;
}

function labelForWindow(win) {
  for (const [label, candidate] of windows) {
    if (candidate === win) return label;
  }
  return "main";
}

function sendCallback(webContents, callbackId, payload) {
  if (!webContents.isDestroyed()) webContents.send("jms:callback", callbackId, payload);
}

function assetWindows() {
  return [...windows].filter(([label, win]) => label.startsWith("asset-") && !win.isDestroyed());
}

function closeAssetWindows() {
  // The user has confirmed leaving. beforeunload cannot retain an old account's connection.
  for (const [, win] of assetWindows()) win.destroy();
}

function disposeWindowSessions(webContentsId: number) {
  for (const host of codexHosts.values()) host.closeOwner(webContentsId);
  for (const [sessionId, session] of localShellSessions) {
    if (session.webContentsId !== webContentsId) continue;
    localShellSessions.delete(sessionId);
    session.process.kill();
  }
  for (const [streamId, stream] of apiStreams) {
    if (stream.webContentsId !== webContentsId) continue;
    apiStreams.delete(streamId);
    stream.controller.abort();
  }
  webProxyManager.disposeHost(webContentsId);
  faceEngine?.stopOwner(webContentsId);
}

function closeExpiredSessionWindows(sessionId: string) {
  if (!sessionId) return;
  for (const [label, win] of windows) {
    if (win.isDestroyed()) continue;
    const binding = windowSessionBindings.get(win.webContents);
    // Keep other accounts and a newer login of the same account untouched.
    if (binding?.sessionKey !== sessionId || authService.boundToken(binding)) continue;
    for (const host of codexHosts.values()) host.closeOwner(win.webContents.id);
    webProxyManager.disposeHost(win.webContents.id);
    // Expiry is mandatory; a page's beforeunload guard cannot keep an asset usable.
    if (label.startsWith("asset-")) win.destroy();
  }
}

function emitDesktopEvent(name: string, payload: unknown, targetLabel?: string) {
  if (name === "auth-session-expired") {
    closeExpiredSessionWindows((payload as { sessionId?: string })?.sessionId || "");
    refreshTrayMenu();
  }
  if (name === "client-policy-notices" && !targetLabel) {
    const { sessionId, notices } = payload as { sessionId: string; notices: ClientPolicyNotice[] };
    if (notices.length) clientPolicyNotices.set(sessionId, notices);
    else clientPolicyNotices.delete(sessionId);
    for (const [label, win] of windows) {
      const binding = windowSessionBindings.get(win.webContents);
      if (binding?.sessionKey === sessionId) emitDesktopEvent(name, notices, label);
    }
    return;
  }
  if (name === "client-lock-changed") {
    for (const win of windows.values()) syncWindowLock(win);
    return;
  }
  for (const [id, subscription] of subscriptions) {
    if (subscription.name !== name) continue;
    if (targetLabel && subscription.label && subscription.label !== targetLabel) continue;
    sendCallback(subscription.webContents, subscription.callbackId, { event: name, id, payload });
  }
  if (name === "auth-session-expired") notifyClientLoginExpired(payload as { reason?: string });
}

function syncWindowLock(win) {
  if (win.isDestroyed()) return;
  const binding = windowSessionBindings.get(win.webContents) ?? null;
  const bound = authService.lockState(binding);
  const main = labelForWindow(win) === "main";
  const canUnlock = main || Boolean(authService.boundToken(binding));
  const state = {
    ...bound,
    locked: bound.locked && (!main || !bound.expired),
    canUnlock,
    ...(main ? { accountLocks: authService.listAccountLockStates() } : {})
  };
  if (state.locked) for (const host of codexHosts.values()) host.closeOwner(win.webContents.id);
  webProxyManager.setHostLocked(win.webContents.id, state.locked);
  emitDesktopEvent("client-lock-state", state, labelForWindow(win));
  return state;
}

function activateApiSession(args, lockedSwitchSource?: ReturnType<DesktopAuthService["captureSessionBinding"]>) {
  const beforeSwitch = () => {
    // Cleanup and activation are synchronous: no new asset window can interleave with the switch.
    closeAssetWindows();
    const main = windows.get("main");
    if (main && !main.isDestroyed()) disposeWindowSessions(main.webContents.id);
    // Bind the new login below before publishing its lock state to the surviving windows.
    for (const target of windows.values()) windowSessionBindings.delete(target.webContents);
  };
  const result = lockedSwitchSource
    ? authService.setLockedAccountSession(args, lockedSwitchSource, beforeSwitch)
    : authService.setSession(args, beforeSwitch);
  if (result.status === "success") {
    const binding = authService.captureSessionBinding();
    refreshTrayMenu();
    for (const [label, target] of windows) {
      const previous = windowSessionBindings.get(target.webContents);
      // Existing asset windows belong to this same login; a real account change closes them above.
      if (!label.startsWith("asset-") || previous === binding) {
        windowSessionBindings.set(target.webContents, binding);
        syncWindowLock(target);
        emitDesktopEvent("client-policy-notices", clientPolicyNotices.get(binding?.sessionKey || "") || [], label);
      }
    }
    void authService.checkSessions(true);
    checkIdleLocks();
  }
  return result;
}

function checkIdleLocks() {
  const idleSeconds = powerMonitor.getSystemIdleTime();
  authService.lockIdleSessions(idleSeconds);
  authService.updatePolicyNotices(idleSeconds);
}

function desktopMessages(language = normalizeLanguageCode(authService?.currentLanguage || app.getLocale())) {
  return {
    en: enMessages,
    es: esMessages,
    fr: frMessages,
    ja: jaMessages,
    ko: koMessages,
    pt_br: ptBrMessages,
    ru: ruMessages,
    tr: trMessages,
    vi: viMessages,
    zh: zhMessages,
    zh_hant: zhHantMessages
  }[language];
}

function notifyClientLoginExpired(payload: {
  reason?: string;
  policy?: ClientLoginPolicy;
  session?: ClientLoginSession;
}) {
  if (payload?.reason === "lock_logout") return;
  const win = windows.get("main");
  if (!win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  const language = normalizeLanguageCode(authService?.currentLanguage || app.getLocale());
  const messages = desktopMessages(language).Login;
  const message = clientLoginExpiryMessage(payload?.reason, payload?.policy, payload?.session, language);
  if (!message) return;
  const key = message.key.slice("Login.".length) as keyof typeof messages;
  const body = messages[key].replace(/\{(\w+)\}/g, (placeholder, name) => message.params[name] ?? placeholder);
  const notification = new Notification({ title: messages.SessionExpired, body });
  notification.on("click", () => {
    const mainWindow = createWindow("main");
    if (mainWindow.isMinimized()) mainWindow.restore();
  });
  notification.show();
}

function clearDesktopEventSubscriptions(webContents) {
  for (const [id, subscription] of subscriptions) {
    if (subscription.webContents === webContents) subscriptions.delete(id);
  }
}

function startApiStream(event, win, args, binding: ReturnType<DesktopAuthService["captureSessionBinding"]>) {
  const streamId = String(args.streamId || "").trim();
  if (!streamId) throw new Error("api stream id is required");
  if (apiStreams.has(streamId)) throw new Error("api stream already exists");

  const controller = new AbortController();
  const owner = { controller, webContentsId: event.sender.id };
  apiStreams.set(streamId, owner);
  const label = labelForWindow(win);
  void authService
    .apiStreamRequest(
      args.request,
      {
        signal: controller.signal,
        onChunk: (chunk) => emitDesktopEvent("api-stream", { streamId, type: "chunk", chunk }, label)
      },
      binding
    )
    .then(() => emitDesktopEvent("api-stream", { streamId, type: "done" }, label))
    .catch((error) => {
      if (controller.signal.aborted) return;
      emitDesktopEvent(
        "api-stream",
        { streamId, type: "error", error: error instanceof Error ? error.message : String(error) },
        label
      );
    })
    .finally(() => {
      if (apiStreams.get(streamId) === owner) apiStreams.delete(streamId);
    });
  return null;
}

function cancelApiStream(event, args) {
  const streamId = String(args.streamId || "").trim();
  const stream = apiStreams.get(streamId);
  if (!stream || stream.webContentsId !== event.sender.id) return false;
  apiStreams.delete(streamId);
  stream.controller.abort();
  return true;
}

function shellCommand() {
  if (process.platform === "win32") {
    const shell = process.env.ComSpec || "powershell.exe";
    return { shell, args: /powershell|pwsh/i.test(shell) ? ["-NoLogo"] : [] };
  }

  const shell = process.env.SHELL || "/bin/bash";
  const name = path.basename(shell).toLowerCase();
  return { shell, args: ["bash", "zsh", "fish", "ksh"].includes(name) ? ["-l"] : [] };
}

function localShellSession(event, sessionId) {
  const session = localShellSessions.get(sessionId);
  if (!session || session.webContentsId !== event.sender.id) throw new Error("local shell session not found");
  return session;
}

function startLocalShell(event, win, args) {
  const sessionId = String(args.sessionId || "").trim();
  if (!sessionId) throw new Error("local shell session id is required");
  if (localShellSessions.has(sessionId)) throw new Error("local shell session already exists");

  const command = shellCommand();
  const env = Object.fromEntries(Object.entries(process.env).filter((entry) => typeof entry[1] === "string"));
  const processHandle = pty.spawn(command.shell, command.args, {
    name: "xterm-256color",
    cols: Math.max(1, Number(args.cols) || 80),
    rows: Math.max(1, Number(args.rows) || 24),
    cwd: os.homedir(),
    env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" }
  });
  const session = {
    process: processHandle,
    label: labelForWindow(win),
    webContentsId: event.sender.id
  };
  localShellSessions.set(sessionId, session);
  electronLog.info(`local shell start ${sessionId} ${command.shell}`);
  processHandle.onData((data) => {
    emitDesktopEvent("local-shell-output", { sessionId, data: [...Buffer.from(data, "utf8")] }, session.label);
  });
  processHandle.onExit(() => {
    if (localShellSessions.get(sessionId)?.process === processHandle) localShellSessions.delete(sessionId);
    electronLog.info(`local shell exit ${sessionId}`);
    emitDesktopEvent("local-shell-exit", { sessionId }, session.label);
  });
  return { shell: command.shell };
}

function closeLocalShell(event, sessionId) {
  const session = localShellSession(event, sessionId);
  localShellSessions.delete(sessionId);
  session.process.kill();
  electronLog.info(`local shell close ${sessionId}`);
}

function rendererTarget(target = "/luna/") {
  if (isDevelopment) return parseUrl(target, rendererUrl).toString();
  const desktopTarget = target === "/luna" ? "/" : target.replace(/^\/luna\//, "/");
  const normalized = desktopTarget.startsWith("/") ? desktopTarget : `/${desktopTarget}`;
  return `jms-app://app${normalized}`;
}

function createInsetIcon(iconPath, size, inset) {
  const source = nativeImage.createFromPath(iconPath);
  if (source.isEmpty()) return undefined;

  const contentSize = size - inset * 2;
  const content = source.resize({ width: contentSize, height: contentSize, quality: "best" });
  const contentBitmap = content.toBitmap();
  const canvasBitmap = Buffer.alloc(size * size * 4);
  for (let row = 0; row < contentSize; row += 1) {
    const sourceStart = row * contentSize * 4;
    const targetStart = ((row + inset) * size + inset) * 4;
    contentBitmap.copy(canvasBitmap, targetStart, sourceStart, sourceStart + contentSize * 4);
  }
  return nativeImage.createFromBitmap(canvasBitmap, { width: size, height: size });
}

function loadAppIcon() {
  const iconName =
    process.platform === "win32" ? "icon.ico" : process.platform === "darwin" ? "icon-mac.png" : "icon.png";
  const iconPath = isDevelopment
    ? path.join(projectRoot, "electron/assets/icons", iconName)
    : path.join(process.resourcesPath, "icons", iconName);
  appIcon ??=
    process.platform === "darwin"
      ? createInsetIcon(iconPath, macDockIconSize, macDockIconInset)
      : nativeImage.createFromPath(iconPath);
  if (appIcon.isEmpty()) appIcon = undefined;
  return appIcon;
}

function installNavigationGuard(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, target) => {
    const current = parseUrl(win.webContents.getURL());
    const next = parseUrl(target);
    if (current.origin === next.origin || (current.protocol === "jms-app:" && next.protocol === "jms-app:")) return;
    event.preventDefault();
    if (["http:", "https:"].includes(next.protocol)) void shell.openExternal(next.toString());
  });
}

function safeExternalUrl(rawUrl) {
  const url = parseUrl(rawUrl);
  if (!["http:", "https:", "mailto:"].includes(url.protocol)) {
    throw new Error(`External URL scheme is not allowed: ${url.protocol}`);
  }
  return url.toString();
}

// Tauri BaseDirectory ids used by ui/shared/desktop/bridge.ts. Each resolved directory joins the renderer
// file scope, so only the ones the UI asks for are resolvable.
function resolveBaseDirectory(directory) {
  const paths = {
    7: app.getPath("downloads"),
    18: app.getPath("desktop"),
    21: os.homedir()
  };
  const resolved = paths[directory];
  if (!resolved) throw new Error(`Unsupported desktop base directory: ${directory}`);
  allowedPaths.add(resolved);
  return resolved;
}

interface CreateWindowOptions {
  title?: string;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  url?: string;
}

function createWindow(
  label = "main",
  options: CreateWindowOptions = {},
  sessionBinding = authService?.captureSessionBinding() ?? null
) {
  const existing = windows.get(label);
  if (existing && !existing.isDestroyed()) {
    syncWindowLock(existing);
    existing.show();
    existing.focus();
    electronLog.info(`window focus ${label}`);
    return existing;
  }
  electronLog.info(`window open ${label}`);

  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    title: options.title || "JumpServer",
    icon: loadAppIcon(),
    width: options.width || 1300,
    height: options.height || 780,
    minWidth: options.minWidth || 800,
    minHeight: options.minHeight || 480,
    show: false,
    frame: isMac,
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    trafficLightPosition: isMac ? { x: 10, y: 13 } : undefined,
    vibrancy: isMac ? "fullscreen-ui" : undefined,
    visualEffectState: isMac ? "active" : undefined,
    backgroundMaterial: process.platform === "win32" ? "mica" : undefined,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(electronDir, "preload.js"),
      additionalArguments: [`--jms-window-label=${label}`],
      devTools: allowDevTools,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  });
  installConnectorSessionHooks(win.webContents.session);
  const windowWebContents = win.webContents;
  const windowWebContentsId = windowWebContents.id;
  windowSessionBindings.set(windowWebContents, sessionBinding);

  windowWebContents.on("before-input-event", (event, input) => {
    // Let the renderer resolve scope/focus before consuming application shortcuts.
    // Native menus still show the configured accelerators and retain their click actions.
    const key = {
      code: input.code,
      ctrlKey: input.control,
      metaKey: input.meta,
      altKey: input.alt,
      shiftKey: input.shift
    };
    if (
      input.type === "keyDown" &&
      !shortcutRecorders.has(windowWebContents) &&
      shortcutBindings("lockClient", shortcutOverrides, shortcutEnvironment).some((binding) =>
        matchesShortcut(key, binding, shortcutEnvironment.mac)
      )
    ) {
      event.preventDefault();
      authService.lockAllSessions();
      return;
    }
    const applicationShortcut = shortcutDefinitions.some(({ id }) =>
      shortcutBindings(id, shortcutOverrides, shortcutEnvironment).some((binding) =>
        matchesShortcut(key, binding, shortcutEnvironment.mac)
      )
    );
    windowWebContents.setIgnoreMenuShortcuts(shortcutRecorders.has(windowWebContents) || applicationShortcut);
  });

  if (allowDevTools) {
    windowWebContents.on("context-menu", () => {
      Menu.buildFromTemplate([
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => windowWebContents.reload() },
        {
          label: "Force Reload",
          accelerator: "CmdOrCtrl+Shift+R",
          click: () => windowWebContents.reloadIgnoringCache()
        },
        { type: "separator" },
        { label: "Toggle Developer Tools", click: () => windowWebContents.toggleDevTools() }
      ]).popup({ window: win });
    });
  }

  windows.set(label, win);
  authService.scheduleSessionCheck();
  syncWindowLock(win);
  installNavigationGuard(win);
  win.once("ready-to-show", () => {
    syncWindowLock(win);
    win.show();
    if (allowDevTools && app.isPackaged) windowWebContents.openDevTools({ mode: "detach" });
  });
  win.on("resize", () => {
    const [width, height] = win.getContentSize();
    emitDesktopEvent("desktop://resize", { width, height }, label);
  });
  win.on("enter-full-screen", () => emitDesktopEvent("desktop://fullscreen", true, label));
  win.on("leave-full-screen", () => emitDesktopEvent("desktop://fullscreen", false, label));
  win.on("close", (event) => {
    if (label === "main") preventCloseDuringTranscode(event, win, false);
  });
  windowWebContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) clearDesktopEventSubscriptions(windowWebContents);
  });
  windowWebContents.on("did-finish-load", () => syncWindowLock(win));
  windowWebContents.on("render-process-gone", () => clearDesktopEventSubscriptions(windowWebContents));
  win.on("closed", () => {
    electronLog.info(`window closed ${label}`);
    windows.delete(label);
    setAttentionCount(label, 0);
    authService.scheduleSessionCheck();
    disposeWindowSessions(windowWebContentsId);
    clearDesktopEventSubscriptions(windowWebContents);
  });
  void win.loadURL(rendererTarget(options.url || "/luna/"));
  return win;
}

function prefersZh() {
  return (app.getLocale() || process.env.LANG || "").toLowerCase().startsWith("zh");
}

function preventCloseDuringTranscode(event, win, quit) {
  if (!replayTranscoder?.isTranscoding || allowCloseDuringTranscode) return;
  event.preventDefault();
  confirmCloseDuringTranscode(win, quit);
}

function confirmCloseDuringTranscode(win, quit) {
  if (closeConfirmationPending) return;
  closeConfirmationPending = true;
  const zh = prefersZh();
  const options = {
    type: "warning" as const,
    title: zh ? "转码未完成" : "Transcoding in progress",
    message: zh
      ? "关闭窗口会中断正在进行的转码。确定关闭？"
      : "Closing the window will interrupt active transcoding. Close anyway?",
    buttons: zh ? ["取消", "关闭窗口"] : ["Cancel", "Close Window"],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  const parent = win && !win.isDestroyed() ? win : undefined;
  const confirmation = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  void confirmation
    .then(({ response }) => {
      if (response !== 1) return;
      replayTranscoder.cancel();
      allowCloseDuringTranscode = true;
      if (quit) app.quit();
      else {
        parent?.close();
        if (process.platform === "darwin") allowCloseDuringTranscode = false;
      }
    })
    .finally(() => {
      closeConfirmationPending = false;
    });
}

function menuLabels() {
  const appName = productName;
  if (prefersZh()) {
    return {
      about: `关于 ${appName}`,
      settings: "设置…",
      tools: "我的工具",
      file: "文件",
      edit: "编辑",
      view: "视图",
      window: "窗口",
      help: "帮助",
      undo: "撤销",
      redo: "重做",
      cut: "剪切",
      copy: "复制",
      paste: "粘贴",
      selectAll: "全选",
      newLocalShell: "新建本地终端",
      newSession: "新建连接…",
      focusMode: "纯净模式",
      leftPanel: "左侧面板",
      rightPanel: "右侧面板",
      statusBar: "底部状态栏",
      batchCommand: "批量命令",
      close: "关闭窗口",
      closeTab: "关闭当前标签页",
      reopenClosedTab: "重新打开关闭的标签页",
      minimize: "最小化窗口",
      zoom: "缩放",
      fullscreen: "进入全屏幕",
      hide: `隐藏 ${appName}`,
      hideOthers: "隐藏其他窗口",
      showAll: "显示所有窗口",
      showMain: "显示主窗口",
      searchConnect: "搜索并连接…",
      recentConnections: "最近连接",
      noRecentConnections: "暂无最近连接",
      quit: "退出"
    };
  }

  return {
    about: `About ${appName}`,
    settings: "Settings…",
    tools: "My tools",
    file: "File",
    edit: "Edit",
    view: "View",
    window: "Window",
    help: "Help",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    newLocalShell: "New Local Shell",
    newSession: "New Connection…",
    focusMode: "Focus Mode",
    leftPanel: "Left Panel",
    rightPanel: "Right Panel",
    statusBar: "Bottom Status Bar",
    batchCommand: "Batch Command",
    close: "Close Window",
    closeTab: "Close Current Tab",
    reopenClosedTab: "Reopen Closed Tab",
    minimize: "Minimize Window",
    zoom: "Zoom",
    fullscreen: "Enter Full Screen",
    hide: `Hide ${appName}`,
    hideOthers: "Hide Others",
    showAll: "Show All",
    showMain: "Show Main Window",
    searchConnect: "Search and Connect…",
    recentConnections: "Recent Connections",
    noRecentConnections: "No Recent Connections",
    quit: "Quit"
  };
}

function showMainWindow() {
  const win = createWindow("main");
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function openSettingsWindow() {
  const existing = windows.get("main");
  const win = showMainWindow();
  const navigate = () => emitDesktopEvent("settings-navigate", "/setting/appearance", "main");
  if (!existing || existing.isDestroyed() || win.webContents.isLoadingMainFrame()) {
    win.webContents.once("did-finish-load", navigate);
  } else {
    navigate();
  }
}

function openAboutWindow() {
  const label = "about-window";
  const existing = windows.get(label);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return existing;
  }

  const appName = productName;
  const query = new URLSearchParams({
    name: appName,
    version: app.getVersion(),
    custom: appName === defaultProductName ? "0" : "1"
  });
  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    title: prefersZh() ? `关于 ${appName}` : `About ${appName}`,
    width: 320,
    height: 300,
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    titleBarStyle: isMac ? "hiddenInset" : "default",
    trafficLightPosition: isMac ? { x: 12, y: 12 } : undefined,
    backgroundColor: "#2c2c2c",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  windows.set(label, win);
  installNavigationGuard(win);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => windows.delete(label));
  void win.loadURL(rendererTarget(`/luna/about.html?${query}`));
  return win;
}

function sendMenuCommand(command) {
  if (command !== "toggle-fullscreen-mode" && command !== "close-current-tab") {
    sendMainWindowEvent("desktop-menu-command", command);
    return;
  }
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed() && syncWindowLock(focused)?.locked) return;
  const label = menuCommandTargetLabel(focused && !focused.isDestroyed() ? labelForWindow(focused) : "");
  emitDesktopEvent("desktop-menu-command", command, label);
}

function sendMainWindowEvent(name, payload) {
  const win = showMainWindow();
  const emit = () => {
    if (!syncWindowLock(win)?.locked) emitDesktopEvent(name, payload, "main");
  };
  if (win.webContents.isLoadingMainFrame()) {
    win.webContents.once("did-finish-load", () => setTimeout(emit, 0));
    return;
  }
  emit();
}

async function privateAccessBundleAvailable(): Promise<boolean> {
  if (process.platform !== "darwin" || !app.isPackaged) return false;
  try {
    await verifiedBundle();
    return true;
  } catch {
    return false;
  }
}

let pendingLoginSite: string | undefined;
let managingPrivateAccess = false;
let signedPrivateBundle = false;
let pendingPrivateLogin: { gateway: PrivateAccess; deadline: number } | undefined;

function requestPrivateLogin(gateway: PrivateAccess) {
  if (!authService.canSuggestLoginSite() || authService.gateway !== gateway) return false;
  pendingLoginSite = undefined;
  pendingPrivateLogin = { gateway, deadline: performance.now() + 30000 };
  sendMainWindowEvent("login-site-ready", null);
  return true;
}

function checkPrivateAccess(win: BrowserWindow, binding: ClientSessionBinding | null) {
  if (
    process.platform !== "darwin" ||
    !authService.canShowPrivateAccess() ||
    !win ||
    win !== windows.get("main") ||
    win.isDestroyed() ||
    (windowSessionBindings.get(win.webContents) ?? null) !== binding ||
    authService.lockState(binding).locked
  )
    throw new Error("Private access requires an unlocked main window");
  const site = authService.currentPrivateSite();
  if (site && (!binding || authService.getRequestSession(binding).sessionKey !== site.owner))
    throw new Error("Private login changed");
  return site;
}

async function managePrivateAccess(
  win: BrowserWindow,
  binding: ClientSessionBinding | null,
  command: string,
  args: Record<string, unknown>
) {
  const site = checkPrivateAccess(win, binding);
  const gateway = authService.gateway;
  if (!gateway) return;
  const stillCurrent = () => checkPrivateAccess(win, binding)?.id === site?.id && authService.gateway === gateway;
  const idle = () => !gateway.busy && authService.canSuggestLoginSite();
  const p = gateway.profile;
  if (command === "private_access_status") {
    const state = await gateway.snapshot();
    if (!state || !stillCurrent()) return;
    return { ...state, available: idle() || Boolean(site), managed: signedPrivateBundle };
  }
  if (command === "private_access_diagnose") {
    const [reachable, helper, latency] = await Promise.all([
      gateway.checkIssuer(),
      installedHelperAvailable(p),
      site ? authService.privateLatency(site.owner) : undefined
    ]);
    if (stillCurrent()) return { public: reachable, helper, latency: latency?.milliseconds ?? null };
    return;
  }
  if (managingPrivateAccess) return false;
  managingPrivateAccess = true;
  const { PrivateAccess: labels, Common: common } = desktopMessages();
  const confirm = async (message: string, detail: string, accept: string) => {
    const choice = await dialog.showMessageBox(win, {
      type: "question",
      message,
      detail,
      buttons: [accept, common.Cancel],
      defaultId: 1,
      cancelId: 1
    });
    return choice.response === 0 && stillCurrent();
  };
  const file = preferencesFile(app.getPath("userData"));
  try {
    if (command === "private_access_option") {
      if (!site && !idle()) return false;
      if (args.name !== "auto" && args.name !== "retry" && args.name !== "direct") return false;
      if (typeof args.enabled !== "boolean") return false;
      if (
        args.name === "direct" &&
        args.enabled !== gateway.options.direct &&
        !(await confirm(labels.Direct, args.enabled ? labels.DirectNote : labels.SystemRoute, common.Confirm))
      )
        return false;
      if (
        args.name === "auto" &&
        args.enabled &&
        !(await confirm(labels.Auto, `${labels.AutoNote}\n${p.auth_origin}`, common.Confirm))
      )
        return false;
      if (!stillCurrent()) return false;
      await savePrivateOption(file, gateway, args.name, args.enabled);
      return true;
    }
    if (command !== "private_access_action") return false;
    switch (args.action) {
      case "chrome":
        if (!site) return false;
        await new Promise<void>((resolve, reject) => {
          import("node:child_process")
            .then(({ execFile }) =>
              execFile("/usr/bin/open", ["-a", "Google Chrome", `${p.service_origin}/ui/`], (error) =>
                error ? reject(error) : resolve()
              )
            )
            .catch(reject);
        });
        return true;
      case "connect":
        return idle() && requestPrivateLogin(gateway);
      case "disconnect":
      case "reauth": {
        const restart = args.action === "reauth";
        if (
          !site ||
          !(await confirm(
            restart ? labels.Reauth : labels.Disconnect,
            restart ? labels.ReauthNote : labels.DisconnectNote,
            restart ? labels.Reauth : labels.SignOut
          ))
        )
          return false;
        if (!(await authService.disconnectPrivateSite(site.id))) return false;
        return !restart || requestPrivateLogin(gateway);
      }
      case "repair":
        if (!idle()) return false;
        if (!signedPrivateBundle) {
          // Preview builds cannot install privileged code. Use the station's managed package.
          await shell.openExternal(`${p.auth_origin}/`);
          return true;
        }
        if (!(await confirm(labels.Repair, labels.RepairNote, labels.Repair)) || !idle()) return false;
        await authService.reinstallPrivateProfile(() =>
          installProfile(p, !!p.direct_udp, () => authService.gateway === gateway && !gateway.busy)
        );
        return true;
      case "remove":
        if (!idle() || !(await confirm(labels.Remove, labels.RemoveNote, labels.Remove)) || !idle()) return false;
        await authService.removePrivateProfile(uninstallProfile);
        await rm(file, { force: true }).catch(() => {});
        await dialog.showMessageBox({
          message: labels.Removed,
          detail: labels.Reinstall,
          buttons: [menuLabels().quit]
        });
        app.quit();
        return true;
      default:
        return false;
    }
  } catch (error) {
    const cancelled = error instanceof Error && error.message.includes("(-128)");
    if (!cancelled) throw new Error("Private access operation failed");
    return false;
  } finally {
    managingPrivateAccess = false;
  }
}

function buildMenu() {
  const labels = menuLabels();
  const appSubmenu: MenuItemConstructorOptions[] = [
    { label: labels.about, click: openAboutWindow },
    { type: "separator" },
    {
      label: prefersZh() ? "锁定客户端" : "Lock Client",
      accelerator: shortcutAccelerator("lockClient", shortcutOverrides, shortcutEnvironment),
      click: () => authService.lockAllSessions()
    },
    { label: labels.settings, accelerator: "CmdOrCtrl+,", click: openSettingsWindow },
    { label: labels.tools, accelerator: "CmdOrCtrl+Shift+,", click: () => sendMenuCommand("open-tools") },
    { label: labels.close, accelerator: "CmdOrCtrl+Shift+W", role: "close" },
    { label: labels.minimize, accelerator: "CmdOrCtrl+M", role: "minimize" }
  ];
  if (process.platform === "darwin") {
    appSubmenu.push(
      { type: "separator" },
      { label: labels.hide, accelerator: "CmdOrCtrl+H", role: "hide" },
      { label: labels.hideOthers, accelerator: "CmdOrCtrl+Alt+H", role: "hideOthers" },
      { label: labels.showAll, role: "unhide" }
    );
  }
  appSubmenu.push({ type: "separator" }, { label: labels.quit, accelerator: "CmdOrCtrl+Q", role: "quit" });

  const template: MenuItemConstructorOptions[] = [
    { label: productName, submenu: appSubmenu },
    {
      label: labels.file,
      submenu: [
        {
          label: labels.newSession,
          accelerator: shortcutAccelerator("newSession", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("open-new-session")
        },
        {
          label: labels.newLocalShell,
          click: () => sendMenuCommand("open-local-shell")
        },
        { type: "separator" },
        {
          label: labels.closeTab,
          accelerator: shortcutAccelerator("closeTab", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("close-current-tab")
        },
        {
          label: labels.reopenClosedTab,
          accelerator: shortcutAccelerator("reopenClosedTab", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("reopen-closed-tab")
        }
      ]
    },
    {
      label: labels.edit,
      submenu: [
        { label: labels.undo, role: "undo" },
        { label: labels.redo, role: "redo" },
        { type: "separator" },
        { label: labels.cut, role: "cut" },
        { label: labels.copy, role: "copy", accelerator: editCopyAccelerator() },
        { label: labels.paste, role: "paste" },
        { label: labels.selectAll, role: "selectAll" }
      ]
    },
    {
      label: labels.view,
      submenu: [
        {
          label: labels.focusMode,
          accelerator: shortcutAccelerator("focus", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("toggle-focus-mode")
        },
        { label: labels.leftPanel, click: () => sendMenuCommand("toggle-left-panel") },
        {
          label: labels.rightPanel,
          accelerator: shortcutAccelerator("rightPanel", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("toggle-right-panel")
        },
        { label: labels.batchCommand, click: () => sendMenuCommand("toggle-batch-command") },
        { label: labels.statusBar, click: () => sendMenuCommand("toggle-status-bar") },
        { type: "separator" },
        {
          label: labels.fullscreen,
          accelerator: shortcutAccelerator("fullscreen", shortcutOverrides, shortcutEnvironment),
          click: () => sendMenuCommand("toggle-fullscreen-mode")
        }
      ]
    },
    {
      label: labels.window,
      submenu: [
        { label: labels.minimize, role: "minimize" },
        { label: labels.zoom, role: "zoom" },
        { type: "separator" },
        { label: labels.close, accelerator: "CmdOrCtrl+Shift+W", role: "close" }
      ]
    },
    { label: labels.help, submenu: [] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function trayConnectionLabel(item) {
  const detail = item.address || item.platform || "";
  return detail ? `${item.name} — ${detail}` : item.name;
}

function sanitizeTrayRecentConnections(items) {
  if (!Array.isArray(items)) return [];

  return items.slice(0, 10).flatMap((item) => {
    const id = String(item?.id || "").trim();
    if (!id) return [];
    return [
      {
        id: id.slice(0, 256),
        name: String(item?.name || id)
          .trim()
          .slice(0, 80),
        address: String(item?.address || "")
          .trim()
          .slice(0, 120),
        org_id: String(item?.org_id || "")
          .trim()
          .slice(0, 256),
        platform: String(item?.platform || "")
          .trim()
          .slice(0, 80),
        category: String(item?.category || "")
          .trim()
          .slice(0, 80),
        type: String(item?.type || "")
          .trim()
          .slice(0, 80)
      }
    ];
  });
}

function refreshTrayMenu() {
  if (!tray) return;
  const labels = menuLabels();
  const recentItems = trayRecentConnections.length
    ? trayRecentConnections.map((item) => ({
        label: trayConnectionLabel(item),
        enabled: trayQuickConnectEnabled,
        click: () => sendMainWindowEvent("desktop-tray-connect-asset", item)
      }))
    : [{ label: labels.noRecentConnections, enabled: false }];
  const trayMenu = Menu.buildFromTemplate([
    { label: labels.showMain, click: showMainWindow },
    {
      label: labels.searchConnect,
      enabled: trayQuickConnectEnabled,
      click: () => sendMenuCommand("search-connect")
    },
    { label: labels.recentConnections, submenu: recentItems },
    ...(process.platform === "darwin" && authService.canShowPrivateAccess()
      ? [
          {
            label: `${desktopMessages().PrivateAccess.Name}…`,
            click: () => {
              if (authService.canShowPrivateAccess()) sendMainWindowEvent("settings-navigate", "/setting/network");
            }
          }
        ]
      : []),
    { type: "separator" },
    { label: labels.settings, click: openSettingsWindow },
    { label: labels.about, click: openAboutWindow },
    { type: "separator" },
    { label: labels.quit, click: () => app.quit() }
  ]);
  tray.setContextMenu(trayMenu);
}

function setupTray() {
  const iconName =
    process.platform === "darwin" ? "tray-mac.png" : process.platform === "win32" ? "icon.ico" : "32x32.png";
  const iconPath = isDevelopment
    ? path.join(projectRoot, "electron/assets/icons", iconName)
    : path.join(process.resourcesPath, "icons", iconName);
  const icon = nativeImage.createFromPath(iconPath).resize({ height: trayIconSize, quality: "best" });
  if (icon.isEmpty()) return;
  if (process.platform === "darwin") icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(productName);
  refreshTrayMenu();
  if (process.platform !== "darwin") tray.on("click", () => tray.popUpContextMenu());
}

async function statPayload(filePath) {
  const info = await stat(filePath);
  return {
    isFile: info.isFile(),
    isDirectory: info.isDirectory(),
    isSymlink: info.isSymbolicLink(),
    size: info.size,
    mtime: info.mtime,
    atime: info.atime,
    birthtime: info.birthtime,
    readonly: false,
    fileAttributes: null,
    nlink: info.nlink
  };
}

// Renderer stores live in userData beside main-process state (certificates, OAuth tokens); only these are writable.
const rendererBroadcastEvents = new Set(["theme-changed", "primary-color-changed", "font-changed"]);
const rendererStoreNames = new Set(["user-setting.json", "terminal-command-history.json"]);

async function handleStore(command, args) {
  if (command === "plugin:store|load") {
    const name = path.basename(String(args.path || ""));
    if (!rendererStoreNames.has(name)) throw new Error(`Unsupported desktop store: ${name}`);
    const storePath = path.join(app.getPath("userData"), name);
    // One in-memory copy per file: windows share it, so a later load cannot drop another window's unsaved sets.
    for (const [rid, loaded] of stores) if (loaded.path === storePath) return rid;
    let data = { ...(args.options?.defaults || {}) };
    try {
      data = { ...data, ...JSON.parse(await readFile(storePath, "utf8")) };
    } catch {
      // Missing or invalid stores start from their configured defaults.
    }
    const rid = nextStoreId++;
    stores.set(rid, { path: storePath, data });
    return rid;
  }
  const store = stores.get(args.rid);
  if (!store) throw new Error("Desktop store is not loaded");
  if (command === "plugin:store|set") {
    store.data[args.key] = args.value;
    emitDesktopEvent("store://change", { resourceId: args.rid, key: args.key, value: args.value, exists: true });
    if (path.basename(store.path) === "user-setting.json" && args.key === "state") {
      shortcutOverrides = normalizeShortcutOverrides(args.value?.shortcutOverrides);
      buildMenu();
    }
    return null;
  }
  if (command === "plugin:store|get") return [store.data[args.key], Object.hasOwn(store.data, args.key)];
  if (command === "plugin:store|save") {
    await mkdir(path.dirname(store.path), { recursive: true });
    await writeFile(store.path, `${JSON.stringify(store.data, null, 2)}\n`);
    return null;
  }
  throw new Error(`Unsupported Electron store command: ${command}`);
}

async function withIpcErrorLog(command, work) {
  try {
    return await work();
  } catch (error) {
    electronLog.error(`${command} failed:`, error);
    throw error;
  }
}

async function confirmHttpConnection(site: string, win: BrowserWindow, riskAccepted?: unknown) {
  const origin = certificateSiteOrigin(site);
  if (!siteCertificates.needsHttpConfirmation(origin)) return true;
  if (riskAccepted !== true) return false;
  if (windows.get("main") !== win) throw new Error("HTTP risk acceptance requires the main window");
  await siteCertificates.acknowledgeHttp(origin);
  return true;
}

async function handleInvoke(event, request) {
  if (!isAllowedSender(event.senderFrame)) {
    electronLog.warn("rejected desktop IPC sender");
    throw new Error("Rejected desktop IPC sender");
  }
  const { command, args = {}, options = {} } = request || {};
  const win = windowForEvent(event);
  const binding = windowSessionBindings.get(event.sender) ?? null;
  if (command === "get_asset_window_count" || command === "close_asset_windows") {
    const mainWindow = labelForWindow(win) === "main";
    if (command === "get_asset_window_count") return mainWindow ? assetWindows().length : 0;
    if (mainWindow) closeAssetWindows();
    return;
  }
  if (command === "client_lock_state") return syncWindowLock(win);
  if (command === "client_policy_notices") return clientPolicyNotices.get(binding?.sessionKey || "") || [];
  if (command === "client_policy_notice_overlay") {
    const notices = clientPolicyNotices.get(binding?.sessionKey || "") || [];
    const nativeWebsite = [...webProxyManager.views.values()].some(
      (view) => view.hostWebContentsId === win.webContents.id && view.active
    );
    if (!nativeWebsite || !Array.isArray(args.ids) || !args.ids.length) {
      clientNoticeLayers.hide(win);
      return false;
    }
    return clientNoticeLayers.update(
      win,
      {
        notices: notices.filter((notice) => args.ids.includes(notice.id)),
        locale: normalizeLanguageCode(args.locale),
        appearance: args.appearance
      },
      args.width,
      args.height,
      args.bottom
    );
  }
  if (command === "client_lock_show_main") return void showMainWindow();
  if (["client_lock_switch_prepare", "client_lock_switch_activate"].includes(command)) {
    if (windows.get("main") !== win) throw new Error("Account switching requires the main window");
    authService.requireLockedCurrentSession(binding);
    if (command === "client_lock_switch_prepare") return authService.prepareLockedAccountSwitch(args, binding);
    return activateApiSession(args, binding);
  }
  if (
    [
      "client_lock_info",
      "client_unlock",
      "client_lock_logout",
      "client_lock_settings",
      "client_lock_copy_settings"
    ].includes(command)
  ) {
    if (command === "client_lock_info") return authService.lockInfo(binding);
    if (command === "client_unlock") return authService.unlockSession(binding, args);
    if (command === "client_lock_settings" || command === "client_lock_copy_settings") {
      const info = await authService.lockInfo(binding);
      if (command === "client_lock_copy_settings") return clipboard.writeText(info.settingsUrl);
      return shell.openExternal(info.settingsUrl);
    }
    if (!authService.boundToken(binding) && windows.get("main") !== win)
      throw new Error("Expired account logout requires the main window");
    const result = authService.logoutLockedSession(binding);
    closeExpiredSessionWindows(binding?.sessionKey || "");
    return result;
  }
  if (
    authService.lockState(binding).locked &&
    (!authService.lockState(binding).expired || labelForWindow(win) !== "main") &&
    !lockedWindowCommands.has(command) &&
    !command.startsWith("plugin:window|") &&
    !command.startsWith("plugin:path|")
  ) {
    throw new Error("client_locked");
  }

  if (command === "private_access_available")
    return windows.get("main") === win && process.platform === "darwin" && authService.canShowPrivateAccess();
  if (command === "private_access_login_site") {
    if (windows.get("main") !== win || !authService.canShowPrivateAccess()) return;
    const p = authService.gateway?.profile;
    return p && { issuer: p.auth_origin, origin: p.service_origin };
  }
  if (command === "take_private_login") {
    if (win !== windows.get("main")) return;
    const pending = pendingPrivateLogin;
    pendingPrivateLogin = undefined;
    if (
      pending &&
      !pendingLoginSite &&
      pending.gateway === authService.gateway &&
      performance.now() < pending.deadline &&
      authService.canSuggestLoginSite()
    )
      return pending.gateway.profile.auth_origin;
    return;
  }
  if (
    ["private_access_status", "private_access_action", "private_access_option", "private_access_diagnose"].includes(
      command
    )
  )
    return managePrivateAccess(win, binding, command, args);
  if (command === "private_access_latency") {
    if (
      windows.get("main") !== win ||
      !binding ||
      !authService.canShowPrivateAccess() ||
      binding.sessionKey !== authService.currentPrivateSite()?.owner
    )
      return;
    return authService.privateLatency(authService.getRequestSession(binding).sessionKey);
  }
  if (command === "client_lock") {
    authService.getBoundSession(binding);
    return authService.lockAllSessions();
  }

  if (["client_account_lock_info", "client_account_unlock", "client_account_lock_settings"].includes(command)) {
    if (windows.get("main") !== win) throw new Error("Account switching requires the main window");
    const target = authService.pendingAccountBinding(args, binding);
    const validateAccess = () => {
      if (authService.pendingAccountBinding(args, binding) !== target)
        throw new Error("Client account preflight changed");
    };
    if (command === "client_account_unlock") {
      const result = await authService.unlockSession(target, args, validateAccess);
      validateAccess();
      return result;
    }
    const info = await authService.lockInfo(target, validateAccess);
    validateAccess();
    if (command === "client_account_lock_settings") return shell.openExternal(info.settingsUrl);
    return info;
  }

  if (command.startsWith("local_codex_")) {
    const label = labelForWindow(win);
    if (label !== "main" && !label.startsWith("asset-") && !label.startsWith("settings"))
      throw new Error("Local AI is unavailable in this window");
    if (!binding) throw new Error("Local AI requires a current login");
    const authenticated = authService.getBoundSession(binding);
    if (windowSessionBindings.get(event.sender) !== binding) throw new Error("Local AI login changed");
    if (command === "local_codex_runtime_status") return codexInstallation.status();
    if (command === "local_codex_install") {
      if (label !== "main" && !label.startsWith("settings"))
        throw new Error("Install the AI engine from the settings window");
      return codexInstallation.install();
    }
    let host = codexHosts.get(binding);
    if (!host) {
      const scope = createHash("sha256").update(`${binding.origin}\0${binding.sessionKey}`).digest("hex");
      host = new LocalCodexService({
        directory: path.join(app.getPath("userData"), "local-codex", scope),
        runtime: codexInstallation,
        fetch: (url, init) => net.fetch(url, init),
        async assertEnabled() {
          const settings = await authService.apiRequest(
            { method: "GET", path: "/api/v1/settings/public/", timeoutMs: 15_000 },
            binding
          );
          if (settings?.CHAT_AI_ENABLED !== true)
            throw new LocalAiError("LOCAL_AI_DISABLED", "AI Assistant is disabled in enterprise settings");
        },
        secrets: {
          encrypt(value) {
            requireCodexKeyStorage();
            return safeStorage.encryptString(value).toString("base64");
          },
          decrypt(value) {
            requireCodexKeyStorage();
            return safeStorage.decryptString(Buffer.from(value, "base64"));
          }
        },
        assertOwner(ownerId, organizationId) {
          const target = [...windows.values()].find(
            (candidate) => candidate.webContents.id === ownerId && !candidate.isDestroyed()
          );
          if (
            !target ||
            windowSessionBindings.get(target.webContents) !== binding ||
            (authService.getRequestSession(binding).orgId || "") !== organizationId
          )
            throw new Error("Local AI window, login or organization changed");
        },
        emit(ownerId, value) {
          for (const [targetLabel, target] of windows) {
            if (
              !target.isDestroyed() &&
              target.webContents.id === ownerId &&
              windowSessionBindings.get(target.webContents) === binding
            )
              emitDesktopEvent("local-codex-event", value, targetLabel);
          }
        }
      });
      codexHosts.set(binding, host);
    }
    if (command === "local_codex_settings") return host.configuration();
    if (command === "local_codex_configure") {
      authService.getRequestSession(binding);
      const settings = await host.configure(args.settings);
      if (windowSessionBindings.get(event.sender) !== binding || !authService.boundToken(binding))
        throw new Error("Local AI login changed");
      for (const [targetLabel, target] of windows)
        if (windowSessionBindings.get(target.webContents) === binding)
          emitDesktopEvent("local-codex-settings", settings, targetLabel);
      return settings;
    }
    if (command === "local_codex_probe") return host.probe(args.settings);
    const organizationId = authenticated.orgId || "";
    if (command === "local_codex_models") return host.models(event.sender.id, organizationId, args.settings);
    if (command === "local_codex_test") {
      authService.getRequestSession(binding);
      return host.testConnection(event.sender.id, organizationId, args.settings);
    }
    if (command === "local_codex_create") {
      if (label !== "main" && !label.startsWith("asset-")) throw new Error("AI sessions require a workspace window");
      return host.create(event.sender.id, organizationId, args.input);
    }
    const methods = {
      local_codex_send: "send",
      local_codex_context: "context",
      local_codex_history: "history",
      local_codex_approve: "approve",
      local_codex_mode: "mode",
      local_codex_result: "result",
      local_codex_cancel: "cancel",
      local_codex_delete: "delete"
    } as const;
    const method = methods[command as keyof typeof methods];
    if (!method) throw new Error("Unknown local Codex action");
    return host[method](event.sender.id, organizationId, args);
  }

  if (command === "site_certificate_policy") return siteCertificates.policy(args.site);
  if (command === "site_certificate_info") return siteCertificates.certificateInfo(args.site);
  if (command === "set_site_certificate_policy") {
    if (windows.get("main") !== win) throw new Error("Certificate settings require the main window");
    if (typeof args.verifyCertificate !== "boolean") throw new Error("Invalid certificate verification setting");
    const policy = siteCertificates.policy(args.site);
    if (!policy.origin.startsWith("https://")) throw new Error("Certificate verification applies to HTTPS sites only");
    if (!args.verifyCertificate && args.riskAccepted !== true)
      throw new Error("Disabling certificate verification requires risk acceptance");
    const updated = await siteCertificates.setVerification(policy.origin, args.verifyCertificate);
    emitDesktopEvent("site-certificate-policy-changed", updated);
    return updated;
  }

  if (command.startsWith("plugin:store|")) return handleStore(command, args);
  if (command === "plugin:event|listen") {
    const id = nextSubscriptionId++;
    subscriptions.set(id, {
      name: args.event,
      callbackId: args.handler,
      webContents: event.sender,
      label: labelForWindow(win)
    });
    return id;
  }
  if (command === "plugin:event|unlisten") return subscriptions.delete(args.eventId);
  if (command === "plugin:event|emit") {
    // Renderers may only broadcast appearance sync; every other event is owned by the main process.
    if (!rendererBroadcastEvents.has(args.event)) throw new Error("This event is owned by the main process");
    emitDesktopEvent(args.event, args.payload);
    return null;
  }

  if (command === "set_shortcut_recording") {
    if (args.enabled === true) shortcutRecorders.add(event.sender);
    else shortcutRecorders.delete(event.sender);
    event.sender.setIgnoreMenuShortcuts(args.enabled === true);
    return null;
  }

  if (command === "open_new_session") {
    sendMenuCommand("open-new-session");
    return null;
  }

  if (command === "set_tray_recent_connections") {
    trayQuickConnectEnabled = Boolean(args.enabled);
    trayRecentConnections = sanitizeTrayRecentConnections(args.items);
    refreshTrayMenu();
    return null;
  }

  if (command === "close_window") return void win.close();
  if (command === "minimize_window") return void win.minimize();
  if (command === "toggle_maximize_window") return void (win.isMaximized() ? win.unmaximize() : win.maximize());
  if (command === "plugin:window|is_maximized") return win.isMaximized();
  if (command === "plugin:window|is_fullscreen") return win.isFullScreen();
  if (command === "plugin:window|set_fullscreen") return void win.setFullScreen(Boolean(args.fullscreen));
  if (command === "plugin:window|set_title") return void win.setTitle(String(args.title || ""));
  if (command === "plugin:window|start_dragging") return null;
  if (command === "plugin:window|theme") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  if (command === "plugin:webview|create_webview_window") {
    createWindow(
      args.options.label,
      args.options,
      String(args.options.label).startsWith("asset-") ? (windowSessionBindings.get(event.sender) ?? null) : undefined
    );
    return null;
  }

  if (command === "plugin:app|version") return app.getVersion();
  if (command === "plugin:app|name") return productName;
  if (command === "plugin:os|locale") return app.getLocale();
  if (command === "plugin:path|resolve_directory") return resolveBaseDirectory(args.directory);
  if (command === "plugin:path|join") return path.join(...args.paths);
  if (command === "plugin:path|dirname") return path.dirname(args.path);
  if (command === "plugin:clipboard-manager|write_text") {
    await clipboard.writeText(args.text || "");
    await clipboardHistory.capture();
    return;
  }
  if (command === "plugin:clipboard-manager|read_text") return clipboard.readText();
  if (command === "desktop_clipboard_history") return clipboardHistory.read();
  if (command === "desktop_clipboard_history_status") return clipboardHistory.status();
  if (command === "desktop_clipboard_history_remove") {
    if (typeof args.id !== "string") throw new Error("Invalid clipboard history item ID");
    return clipboardHistory.remove(args.id);
  }
  if (command === "desktop_clipboard_history_clear") return clipboardHistory.clear();
  if (command === "desktop_clipboard_history_set_enabled") {
    if (typeof args.enabled !== "boolean") throw new Error("Invalid clipboard history state");
    return clipboardHistory.setEnabled(args.enabled);
  }
  if (command === "desktop_clipboard_write_image") {
    const image = nativeImage.createFromBitmap(Buffer.from(args.rgba), {
      width: Number(args.width),
      height: Number(args.height),
      scaleFactor: 1
    });
    if (image.isEmpty()) throw new Error("Unable to create Electron clipboard image");
    const png = new Uint8Array(image.toPNG());
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
    return null;
  }
  if (command === "plugin:opener|open_url") return shell.openExternal(safeExternalUrl(args.url));
  if (command === "plugin:opener|open_path") return shell.openPath(normalizePath(args.path));
  if (command === "plugin:opener|reveal_item_in_dir") return void shell.showItemInFolder(normalizePath(args.paths[0]));

  if (command === "plugin:dialog|open") {
    const result = await dialog.showOpenDialog(win, {
      title: args.options?.title,
      defaultPath: args.options?.defaultPath,
      filters: args.options?.filters,
      properties: [
        args.options?.directory ? ("openDirectory" as const) : ("openFile" as const),
        ...(args.options?.multiple ? (["multiSelections"] as const) : [])
      ]
    });
    if (result.canceled) return null;
    result.filePaths.forEach((filePath) => allowedPaths.add(filePath));
    return args.options?.multiple ? result.filePaths : result.filePaths[0];
  }
  if (command === "plugin:dialog|save") {
    const result = await dialog.showSaveDialog(win, {
      title: args.options?.title,
      defaultPath: args.options?.defaultPath,
      filters: args.options?.filters
    });
    if (result.canceled || !result.filePath) return null;
    allowedPaths.add(result.filePath);
    return result.filePath;
  }
  if (command === "set_attention_count") {
    const count = Number(args?.count);
    setAttentionCount(labelForWindow(win), Number.isInteger(count) ? Math.min(Math.max(count, 0), 99) : 0);
    return null;
  }
  if (command === "plugin:notification|notify") {
    const options = args?.options ?? args;
    if (Notification.isSupported()) {
      const notification = new Notification({ title: String(options?.title ?? ""), body: String(options?.body ?? "") });
      const id = typeof options?.id === "string" ? options.id : "";
      if (id) {
        // Keep the notification referenced so its click handler survives garbage collection.
        clickableNotifications.add(notification);
        const oldest = clickableNotifications.values().next().value;
        if (oldest && clickableNotifications.size > 20) clickableNotifications.delete(oldest);
        const release = () => clickableNotifications.delete(notification);
        notification.on("close", release);
        notification.on("click", () => {
          release();
          if (win.isDestroyed()) return;
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          emitDesktopEvent("notification-click", id, labelForWindow(win));
        });
      }
      notification.show();
    }
    return null;
  }

  if (command === "plugin:fs|exists") {
    try {
      await access(normalizePath(args.path), fsConstants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
  if (
    command === "plugin:fs|start_accessing_security_scoped_resource" ||
    command === "plugin:fs|stop_accessing_security_scoped_resource"
  ) {
    return null;
  }
  if (command === "plugin:fs|read_file") {
    const filePath = normalizePath(args.path);
    if (Number.isInteger(args.offset) && Number.isInteger(args.length) && args.offset >= 0 && args.length >= 0) {
      const handle = await open(filePath, "r");
      try {
        // The renderer picks the length; never allocate past the end of the file.
        const length = Math.min(args.length, Math.max(0, (await handle.stat()).size - args.offset));
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, args.offset);
        return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
      } finally {
        await handle.close();
      }
    }
    return new Uint8Array(await readFile(filePath));
  }
  if (command === "plugin:fs|write_file") {
    const filePath = normalizePath(decodeURIComponent(options.headers?.path || ""));
    const bytes = new Uint8Array(args);
    const offset = Number(options.headers?.offset);
    if (Number.isInteger(offset)) {
      const handle = await open(filePath, "r+");
      try {
        await handle.write(bytes, 0, bytes.length, offset);
      } finally {
        await handle.close();
      }
      return null;
    }
    await writeFile(filePath, bytes);
    return null;
  }
  if (command === "plugin:fs|mkdir")
    return mkdir(normalizePath(args.path), { recursive: Boolean(args.options?.recursive) });
  if (command === "plugin:fs|remove")
    return rm(normalizePath(args.path), { recursive: Boolean(args.options?.recursive), force: false });
  if (command === "plugin:fs|rename") return rename(normalizePath(args.oldPath), normalizePath(args.newPath));
  if (command === "plugin:fs|stat") return statPayload(normalizePath(args.path));
  if (command === "plugin:fs|stat_batch") return statBatch(normalizePath(args.path), args.names, statPayload);
  if (command === "plugin:fs|extract_zip")
    return extractZipArchive(normalizePath(args.archivePath), normalizePath(args.destination));
  if (command === "plugin:fs|read_dir") {
    const directory = normalizePath(args.path);
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymlink: entry.isSymbolicLink()
    }));
  }

  if (command === "set_api_session") {
    if (
      labelForWindow(win) !== "main" &&
      (args.sessionKey !== binding?.sessionKey || args.origin !== binding?.origin || !authService.boundToken(binding))
    )
      throw new Error("Account switching requires the main window");
    pendingLoginSite = undefined;
    pendingPrivateLogin = undefined;
    return activateApiSession(args);
  }
  if (command === "set_api_org") {
    if (binding && authService.getBoundSession(binding).orgId !== (args.orgId || "")) codexHosts.get(binding)?.close();
    return authService.setCurrentOrg(args.orgId, binding);
  }
  if (command === "sync_backend_language") return authService.syncBackendLanguage(args, binding);
  if (command === "init_http_callback_server") return authService.startCallbackServer();
  if (command === "auth_login") {
    pendingLoginSite = undefined;
    pendingPrivateLogin = undefined;
    if (!(await confirmHttpConnection(args.site, win, args.httpRiskAccepted)))
      return { status: "http-confirmation-required", origin: certificateSiteOrigin(args.site) };
    return withIpcErrorLog("auth_login", () => authService.authLogin(args));
  }
  if (command === "auth_cancel") return authService.cancelAuth();
  if (command === "list_authenticated_accounts") return authService.listAuthenticatedAccounts();
  if (command === "bootstrap_auth_session") {
    if (!(await confirmHttpConnection(args.site, win, args.httpRiskAccepted)))
      return { status: "http-confirmation-required", origin: certificateSiteOrigin(args.site) };
    return withIpcErrorLog("bootstrap_auth_session", () => authService.bootstrapAuthSession(args));
  }
  if (command === "api_request") {
    const publicSettings = args.request?.service !== "kael" && args.request?.path === "/api/v1/settings/public/";
    try {
      const result = await authService.apiRequest(args.request, binding);
      if (binding && publicSettings && result?.CHAT_AI_ENABLED !== true) codexHosts.get(binding)?.close();
      return result;
    } catch (error) {
      if (binding && publicSettings) codexHosts.get(binding)?.close();
      throw error;
    }
  }
  if (command === "api_stream_start") return startApiStream(event, win, args, binding);
  if (command === "api_stream_cancel") return cancelApiStream(event, args);
  if (command === "face_engine_status") return faceEngine.status();
  if (command === "face_engine_initialize") return faceEngine.initialize();
  if (command === "face_engine_configure") return faceEngine.configure(args.config || {});
  if (command === "face_engine_list_people") return faceEngine.listPeople();
  if (command === "face_engine_remove_person") return faceEngine.removePerson(args.personId);
  if (command === "face_engine_start_session") {
    return faceEngine.startSession({ id: event.sender.id, label: labelForWindow(win) }, args);
  }
  if (command === "face_engine_process_frame") return faceEngine.processFrame(event.sender.id, args);
  if (command === "face_engine_stop_session") return faceEngine.stopSession(event.sender.id, args.sessionId);
  if (command === "download_chen_export") {
    const target = chenExportTarget(String(args.url || ""), allowedChenOrigins);
    const ticket = String(args.ticket || "");
    if (!ticket || ticket.length > 1024) throw new Error("Invalid export download ticket");
    if (!args.filePath) throw new Error("Export destination is required");
    const filePath = normalizePath(args.filePath);
    const response = await siteCertificates.fetch(target, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ticket }).toString()
    });
    await saveChenDownload(response, filePath);
    return "saved";
  }
  if (command === "resolve_chen_endpoint") return resolveConnectorEndpoint(args.endpointUrl, "chen", binding);
  if (command === "resolve_koko_endpoint") return resolveConnectorEndpoint(args.endpointUrl, "koko", binding);
  if (command === "create_koko_connect_ticket") return authService.createKokoConnectTicket(args, binding);
  if (command === "import_offline_recording") return offlineRecordings.importRecording(normalizePath(args.filePath));
  if (command === "remove_offline_recording") return offlineRecordings.removeRecording(args.recordingId);
  if (command === "get_offline_entry_url") {
    const entry = await offlineRecordings.resolveEntryDescriptor(args.recordingId, args.entryId);
    return `jms-asset://localhost/${encodeURIComponent(entry.path)}?mediaType=${entry.mediaType}`;
  }
  if (command === "start_local_shell") return startLocalShell(event, win, args);
  if (command === "write_local_shell") {
    localShellSession(event, args.sessionId).process.write(Buffer.from(args.data || []).toString("utf8"));
    return null;
  }
  if (command === "resize_local_shell") {
    localShellSession(event, args.sessionId).process.resize(
      Math.max(1, Number(args.cols) || 1),
      Math.max(1, Number(args.rows) || 1)
    );
    return null;
  }
  if (command === "close_local_shell") return closeLocalShell(event, args.sessionId);
  if (command.includes("web_proxy")) {
    if (
      command === "start_web_proxy_recording" ||
      (command === "create_web_proxy_view" && (args.successSelector || args.interactiveSelector))
    ) {
      const settings = await authService.apiRequest({ method: "GET", path: "/api/v1/settings/public/" }, binding);
      if (settings?.XPACK_LICENSE_IS_VALID !== true) throw new Error("WebProxy.EnterpriseLicenseRequired");
    }
    return withIpcErrorLog(command, async () => {
      const result = await webProxyManager.invoke(command, event, win, args, () => {
        if (
          (windowSessionBindings.get(event.sender) ?? null) !== binding ||
          (binding && (!authService.boundToken(binding) || authService.lockState(binding).locked))
        )
          throw new Error("Client login is no longer available");
      });
      if (["create_web_proxy_view", "set_web_proxy_view_active", "close_web_proxy_view"].includes(command)) {
        clientNoticeLayers.raise(win);
        emitDesktopEvent("client-policy-notice-layer", null, labelForWindow(win));
      }
      return result;
    });
  }
  if (command === "logout")
    return withIpcErrorLog("logout", () => {
      const result = authService.logout(args);
      refreshTrayMenu();
      closeExpiredSessionWindows(args.sessionId);
      const main = windows.get("main");
      if (main) syncWindowLock(main);
      return result;
    });
  if (command === "get_config") return applicationConfig.getConfig();
  if (command === "list_plugins") return applicationConfig.listPlugins();
  if (command === "update_config_selection") {
    return applicationConfig.updateSelection({
      ...args,
      ...(args.path ? { path: resolveExecutablePath(args.path) } : {})
    });
  }
  if (command === "install_plugin")
    return withIpcErrorLog("install_plugin", () => applicationConfig.installPlugin({ path: normalizePath(args.path) }));
  if (command === "uninstall_plugin")
    return withIpcErrorLog("uninstall_plugin", () => applicationConfig.uninstallPlugin(args));
  if (command === "debug_log_set_enabled") {
    const enabled = Boolean(args.enabled);
    if (enabled) {
      setDebugLogEnabled(true);
      electronLog.info(`debug log enabled: ${debugLogService?.filePath || ""}`);
    } else {
      electronLog.info("debug log disabled");
      setDebugLogEnabled(false);
    }
    return null;
  }
  if (command === "debug_log_read") {
    webProxyManager.flushPageErrors();
    return debugLogService?.read() || "";
  }
  if (command === "debug_log_clear") {
    webProxyManager.flushPageErrors();
    await debugLogService?.clear();
    return null;
  }
  if (command === "get_ffmpeg_plugin_status") return ffmpegPlugin.status();
  if (command === "install_ffmpeg_plugin")
    return withIpcErrorLog("install_ffmpeg_plugin", () => ffmpegPlugin.install(labelForWindow(win)));
  if (command === "uninstall_ffmpeg_plugin")
    return withIpcErrorLog("uninstall_ffmpeg_plugin", () => ffmpegPlugin.uninstall());
  if (command === "create_custom_terminal") {
    return applicationConfig.createCustomTerminal({ ...args, path: resolveExecutablePath(args.path) });
  }
  if (command === "update_custom_terminal") {
    return applicationConfig.updateCustomTerminal({ ...args, path: resolveExecutablePath(args.path) });
  }
  if (command === "pull_up")
    return withIpcErrorLog("pull_up", () =>
      localApplicationLauncher.launch(authService.localClientUrl(args.url, binding))
    );
  if (command === "take_login_site") {
    if (win !== windows.get("main")) return;
    const site = pendingLoginSite;
    pendingLoginSite = undefined;
    return authService.canSuggestLoginSite() ? site : undefined;
  }
  if (command === "take_web_protocol_payloads") return takePendingWebProtocolPayloads();
  if (command === "list_system_fonts") return listSystemFonts();
  if (command === "cancel_transcode") return replayTranscoder.cancelCurrent(labelForWindow(win));
  if (command === "transcode_replays") {
    const tarPaths = (args.tarPaths || []).map((candidate) => normalizePath(candidate));
    let outputDir: string;
    try {
      outputDir = normalizePath(args.outputDir);
      // Windows ACLs can deny file creation even when access(W_OK) succeeds.
      const probe = path.join(outputDir, `.jumpserver-${randomUUID()}.tmp`);
      await writeFile(probe, "", { flag: "wx" });
      await rm(probe);
    } catch (error) {
      electronLog.warn("Transcode output directory unavailable", error);
      return { error: "outputDirUnavailable" };
    }
    const request = {
      tarPaths,
      outputDir,
      filenameStyle: args.filenameStyle,
      outputResolution: args.outputResolution,
      transcodePower: args.transcodePower
    };
    return withIpcErrorLog("transcode_replays", () => replayTranscoder.transcode(request, labelForWindow(win)));
  }

  electronLog.warn(`unmigrated desktop command ${command}`);
  throw new Error(`Electron bridge has not migrated command: ${command}`);
}

async function serveAppRequest(request) {
  const url = parseUrl(request.url);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  if (relative.startsWith("koko/chen/api/v1/")) return proxyChenRequest(request, url);
  const root = path.join(projectRoot, "dist");
  let candidate = path.resolve(root, relative || "index.html");
  if (!candidate.startsWith(`${root}${path.sep}`) && candidate !== root)
    return new Response("Forbidden", { status: 403 });
  try {
    const info = await stat(candidate);
    if (info.isDirectory()) candidate = path.join(candidate, "index.html");
  } catch {
    if (/^(?:api|chen|core|koko|lion|media|static|ws)(?:\/|$)/.test(relative)) {
      return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    candidate = path.join(root, "index.html");
  }
  return net.fetch(pathToFileURL(candidate).toString());
}

async function registerProtocols() {
  protocol.handle("jms-app", serveAppRequest);
  protocol.handle("jms-asset", async (request) => {
    // No-cors loads (<img>, <video>) send no Origin and cannot read the bytes; CORS reads are app-only.
    const origin = request.headers.get("origin");
    if (origin && origin !== "jms-app://app" && origin !== rendererDevOrigin()) {
      return new Response("Forbidden origin", { status: 403 });
    }
    const cors = origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-allow-headers": "Range"
        }
      });
    }
    if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
    try {
      const url = parseUrl(request.url);
      const decodedPath = decodeURIComponent(url.pathname);
      const filePath = pathWithin(
        process.platform === "win32" ? decodedPath.replace(/^\/+/, "") : decodedPath,
        assetRoots()
      );
      const fileInfo = await stat(filePath);
      if (!fileInfo.isFile()) return new Response("Not found", { status: 404 });
      const fileLength = fileInfo.size;
      const range = request.headers.get("range");
      let start = 0;
      let end = Math.max(0, fileLength - 1);
      let statusCode = 200;
      if (range) {
        const match = range.match(/^bytes=(\d*)-(\d*)$/);
        if (!match || fileLength === 0) {
          return new Response("Invalid byte range", {
            status: 416,
            headers: { ...cors, "content-range": `bytes */${fileLength}` }
          });
        }
        if (match[1]) {
          start = Number(match[1]);
          end = match[2] ? Math.min(Number(match[2]), fileLength - 1) : fileLength - 1;
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= fileLength) {
            return new Response("Invalid byte range", {
              status: 416,
              headers: { ...cors, "content-range": `bytes */${fileLength}` }
            });
          }
        } else {
          const suffixLength = Number(match[2]);
          if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
            return new Response("Invalid byte range", { status: 416, headers: cors });
          }
          start = Math.max(0, fileLength - suffixLength);
        }
        statusCode = 206;
      }
      const mediaType = url.searchParams.get("mediaType");
      const contentType =
        mediaType === "mp4" || path.extname(filePath).toLowerCase() === ".mp4"
          ? "video/mp4"
          : mediaType && ["cast", "gua", "part"].includes(mediaType)
            ? "text/plain; charset=utf-8"
            : "application/octet-stream";
      const responseLength = fileLength === 0 ? 0 : end - start + 1;
      const headers = {
        ...cors,
        "access-control-expose-headers": "Content-Range, Accept-Ranges",
        "accept-ranges": "bytes",
        "content-length": String(responseLength),
        "content-type": contentType
      };
      if (statusCode === 206) headers["content-range"] = `bytes ${start}-${end}/${fileLength}`;
      const body =
        request.method === "HEAD" || fileLength === 0
          ? null
          : readableToWebBody(createReadStream(filePath, { start, end }));
      return new Response(body, { status: statusCode, headers });
    } catch {
      return new Response("Not found", { status: 404, headers: cors });
    }
  });
}

interface PendingProtocolUrl {
  url: string;
  quitAfterLaunch: boolean;
}

const pendingProtocolUrls: PendingProtocolUrl[] = [];
const pendingWebProtocolPayloads: Array<{
  url: string;
  payload: ReturnType<typeof decodeClientProtocolPayload>;
}> = [];
let startupFinished = false;

function queueWebProtocolPayload(url: string, payload: ReturnType<typeof decodeClientProtocolPayload>) {
  if (pendingWebProtocolPayloads.some((pending) => pending.url === url)) return;
  pendingWebProtocolPayloads.push({ url, payload });
}

function takePendingWebProtocolPayloads() {
  return pendingWebProtocolPayloads.splice(0).map((pending) => pending.payload);
}

function describeProtocolUrl(rawUrl) {
  const value = String(rawUrl || "");
  if (isOpenClientUrl(value)) return "open-client";
  if (isOAuthCallbackUrl(value)) return "auth-callback";
  if (value.startsWith("jms2://")) return "jms2-launch";
  return "unknown";
}

async function processIncomingProtocolUrl(value: string) {
  if (isOpenClientUrl(value)) {
    // Cold starts deliver the URL before the renderer exists. Keep one
    // suggestion for the login screen, never switch a live session.
    if (authService.canSuggestLoginSite()) {
      pendingPrivateLogin = undefined;
      pendingLoginSite = openClientSite(value);
      if (startupFinished && pendingLoginSite) sendMainWindowEvent("login-site-ready", null);
    }
    return false;
  }
  const binding = authService.captureSessionBinding();
  if (authService.lockState(binding).locked) {
    showMainWindow();
    return false;
  }
  if (authService.handleCallback(value) || authService.isOAuthCallbackUrl(value)) return false;
  const payload = decodeClientProtocolPayload(value);
  if (isWebAssetClientProtocolPayload(payload)) {
    queueWebProtocolPayload(value, payload);
    if (startupFinished) sendMainWindowEvent("web-protocol-url", null);
    return false;
  }
  await localApplicationLauncher.launch(value);
  return true;
}

function queueProtocolUrl(url: string, quitAfterLaunch: boolean) {
  if (pendingProtocolUrls.some((pending) => pending.url === url)) return;
  pendingProtocolUrls.push({ url, quitAfterLaunch });
}

function reportProtocolLaunchFailure(error: unknown) {
  electronLog.error("protocol launch failed", error);
  dialog.showErrorBox(productName, error instanceof Error ? error.message : String(error));
}

export function handleIncomingProtocolUrl(rawUrl, quitAfterLaunch = !startupFinished) {
  const value = normalizeClientProtocolUrl(rawUrl) || "";
  const kind = describeProtocolUrl(value);
  if (kind !== "jms2-launch" && startupFinished) showMainWindow();
  if (kind === "unknown") return kind;
  electronLog.info(`protocol ${kind}`);
  if (!startupFinished) {
    queueProtocolUrl(value, quitAfterLaunch);
    return kind;
  }
  void processIncomingProtocolUrl(value).catch(reportProtocolLaunchFailure);
  return kind;
}

async function drainPendingProtocolUrls() {
  let shouldQuit = false;
  while (pendingProtocolUrls.length) {
    const pending = pendingProtocolUrls.shift()!;
    try {
      const didLaunch = await processIncomingProtocolUrl(pending.url);
      shouldQuit ||= didLaunch && pending.quitAfterLaunch;
    } catch (error) {
      reportProtocolLaunchFailure(error);
    }
  }
  return shouldQuit;
}

const initialProtocolUrl = findClientProtocolUrl(process.argv);
if (initialProtocolUrl) queueProtocolUrl(initialProtocolUrl, true);

let authExitFinished = false;
let authExitPending = false;
app.on("before-quit", (event) => {
  if (replayTranscoder?.isTranscoding && !allowCloseDuringTranscode) {
    event.preventDefault();
    confirmCloseDuringTranscode(BrowserWindow.getFocusedWindow() || windows.get("main"), true);
    return;
  }
  // Idle lock and session monitoring stop in will-quit: a beforeunload guard can still cancel this quit.
  if (authExitFinished) return;
  if (authExitPending) {
    event.preventDefault();
    return;
  }
  if (!authService?.hasExitSessions() && !WebVideoRecording.hasActiveRecordings()) return;
  event.preventDefault();
  authExitPending = true;
  void WebVideoRecording.finishAll()
    .then(() => {
      authService?.stopSessionMonitor();
      return authService?.revokeOnExit();
    })
    .finally(() => {
      authExitFinished = true;
      app.quit();
    });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("will-quit", () => {
  authService?.stopSessionMonitor();
  clearInterval(idleLockTimer);
  codexInstallation.cancel();
  for (const host of codexHosts.values()) host.close();
  codexHosts.clear();
  clipboardHistory.stop();
  void faceEngine?.shutdown();
});
app.whenReady().then(async () => {
  debugLogService = new DebugLogService({ logsDir: app.getPath("logs") });
  await debugLogService.initialize();
  const persistedSettings = await readFile(path.join(app.getPath("userData"), "user-setting.json"), "utf8").catch(
    () => ""
  );
  try {
    shortcutOverrides = normalizeShortcutOverrides(JSON.parse(persistedSettings).state?.shortcutOverrides);
  } catch {
    shortcutOverrides = {};
  }
  setDebugLogEnabled(parsePersistedDebugLogEnabled(persistedSettings));
  activateDebugLogService(debugLogService);
  if (debugLogService.isEnabled) {
    electronLog.info(`debug log enabled: ${debugLogService.filePath}`);
  }
  electronLog.info(`${productName} ${app.getVersion()} ready platform=${process.platform} packaged=${app.isPackaged}`);
  await registerProtocols();
  applicationConfig = new ApplicationConfigService(app, projectRoot);
  await applicationConfig.initialize();
  localApplicationLauncher = new LocalApplicationLauncher(app, projectRoot, applicationConfig, shell, !isDevelopment);
  const privateProfile = await installedProfile().catch(() => {
    electronLog.warn("Ignoring an invalid private access profile");
    return undefined;
  });
  siteCertificates = new SiteCertificateService(
    path.join(app.getPath("userData"), "site-certificates.json"),
    (policy) => emitDesktopEvent("site-certificate-policy-changed", policy),
    privateProfile
  );
  await siteCertificates.initialize();
  const fetchFromSite = (url, init) => siteCertificates.fetch(url, init);
  authService = new DesktopAuthService(
    emitDesktopEvent,
    fetchFromSite,
    privateProfile ? new PrivateAccess(privateProfile, fetchFromSite) : undefined
  );
  if (privateProfile && authService.gateway)
    await loadPrivateOptions(preferencesFile(app.getPath("userData")), authService.gateway);
  if (await privateAccessBundleAvailable()) {
    signedPrivateBundle = true;
    authService.enableEnrollment(async (origin, bearer, required, isCurrent) => {
      if (!origin.startsWith("https://") || !siteCertificates.policy(origin).verifyCertificate) {
        if (required) throw new Error("Private access requires verified HTTPS");
        return;
      }
      const profile = await discoverProfile(origin, bearer, fetchFromSite, required);
      if (!profile || !isCurrent()) return;
      const zh = prefersZh();
      const choice = await dialog.showMessageBox({
        type: "question",
        message: zh ? "启用本站点的私网接入？" : "Enable private access for this site?",
        detail: [
          origin,
          profile.endpoint,
          profile.service_origin,
          profile.server_public_key,
          zh
            ? "仅分流此站点。安装网络助手会替换上次的站点配置。"
            : "Only this site will be routed. This replaces the previous helper profile."
        ].join("\n"),
        buttons: zh
          ? ["安装并连接", required ? "取消" : "使用公网登录"]
          : ["Install and connect", required ? "Cancel" : "Use public access"],
        checkboxLabel: zh ? "隧道 UDP 通过物理网卡直连" : "Send tunnel UDP directly via a physical network interface",
        cancelId: 1,
        defaultId: 0
      });
      if (choice.response !== 0 || !isCurrent()) return;
      await installProfile(profile, choice.checkboxChecked, isCurrent);
      await siteCertificates.bindPrivateSite(profile);
      refreshTrayMenu();
      const next = new PrivateAccess({ ...profile, direct_udp: choice.checkboxChecked === true }, fetchFromSite);
      await loadPrivateOptions(preferencesFile(app.getPath("userData")), next);
      return next;
    });
  }
  await authService.initialize();
  // Keep main-process downloads strict. Only our renderer windows can opt into
  // a user-confirmed exception, scoped to the full request origin (including port).
  app.on("certificate-error", (event, webContents, url, error, certificate, callback) => {
    const ownWindow = [...windows.values()].some((win) => !win.isDestroyed() && win.webContents === webContents);
    if (!ownWindow) return;
    siteCertificates.rememberCertificate(url, certificate, error);
    event.preventDefault();
    callback(siteCertificates.rendererCertificateAllowed(url, certificate, error));
  });
  const quitAfterProtocolLaunch = await drainPendingProtocolUrls();
  if (quitAfterProtocolLaunch) {
    app.quit();
    return;
  }
  if (privateProfile && authService.gateway?.options.auto && !pendingLoginSite && authService.canSuggestLoginSite())
    pendingPrivateLogin = { gateway: authService.gateway, deadline: performance.now() + 30000 };
  startupFinished = true;
  offlineRecordings = new OfflineRecordingStore(path.join(app.getPath("userData"), "offline-recordings"));
  await offlineRecordings.initialize();
  ffmpegPlugin = new FfmpegPluginManager(
    path.join(app.getPath("userData"), "plugins"),
    (url, options) => net.fetch(toFetchUrl(url), options),
    (payload, label) => emitDesktopEvent("ffmpeg-plugin-progress", payload, label)
  );
  faceEngine = new FaceEngineManager({
    app,
    projectRoot,
    isDevelopment,
    emit: emitDesktopEvent,
    fetch: (url, options) => net.fetch(url, options)
  });
  replayTranscoder = new ReplayTranscoder(
    path.join(electronDir, "replay-renderer-preload.js"),
    (payload, label) => emitDesktopEvent("transcode-progress", payload, label),
    ffmpegPlugin
  );
  ipcMain.handle("jms:invoke", (event, request) =>
    isLocalAiSettingsCommand(request?.command)
      ? withLocalAiErrors(() => handleInvoke(event, request))
      : handleInvoke(event, request)
  );
  clipboardHistory.start();
  if (process.platform === "darwin") {
    const icon = loadAppIcon();
    if (icon) app.dock.setIcon(icon);
  }
  buildMenu();
  setupTray();
  nativeTheme.on("updated", () => {
    emitDesktopEvent("desktop://theme-changed", nativeTheme.shouldUseDarkColors ? "dark" : "light");
  });
  app.on("activate", () => createWindow("main"));
  createWindow("main");
  authService.startSessionMonitor();
  idleLockTimer = setInterval(checkIdleLocks, 1_000);
  idleLockTimer.unref();
  powerMonitor.on("suspend", () => authService.lockSessions());
  powerMonitor.on("resume", () => {
    checkIdleLocks();
    void authService.checkSessions(true);
  });
});
