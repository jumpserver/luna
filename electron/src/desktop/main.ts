import {
  matchesShortcut,
  normalizeShortcutOverrides,
  shortcutAccelerator,
  shortcutBindings,
  shortcutDefinitions
} from "../../../ui/shared/shortcuts";
import type { ShortcutOverrides } from "../../../ui/shared/shortcuts";
import { clientLoginExpiryMessage } from "../../../ui/utils/clientLoginPolicy";
import type { ClientLoginPolicy, ClientLoginSession, ClientPolicyNotice } from "../../../ui/types/index";
import { normalizeLanguageCode } from "../../../i18n/language";
import enMessages from "../../../i18n/locales/en.json";
import esMessages from "../../../i18n/locales/es.json";
import frMessages from "../../../i18n/locales/fr.json";
import jaMessages from "../../../i18n/locales/ja.json";
import koMessages from "../../../i18n/locales/ko.json";
import ptBrMessages from "../../../i18n/locales/pt_br.json";
import ruMessages from "../../../i18n/locales/ru.json";
import viMessages from "../../../i18n/locales/vi.json";
import zhMessages from "../../../i18n/locales/zh.json";
import zhHantMessages from "../../../i18n/locales/zh_hant.json";
import type { MenuItemConstructorOptions, WebContents } from "electron";
import { createReadStream, constants as fsConstants } from "node:fs";
import { access, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
import runtimePackage from "../../package.json";
import { ApplicationConfigService } from "../apps/application-config";
import { LocalApplicationLauncher } from "../apps/local-app-launcher";
import { listSystemFonts } from "../apps/system-fonts";
import { DesktopAuthService } from "../auth/service";
import { isOAuthCallbackUrl } from "../auth/oauth-callback";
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
  isWebAssetClientProtocolPayload,
  normalizeClientProtocolUrl
} from "../shared/client-protocol";
import {
  activateDebugLogService,
  DebugLogService,
  electronLog,
  parsePersistedDebugLogEnabled
} from "../shared/debug-log";
import { editCopyAccelerator, menuCommandTargetLabel } from "../shared/menu-command";
import { productNameAllowsDevTools } from "../shared/product-name";
import { parseUrl, toFetchUrl } from "../shared/url";
import { certificateSiteOrigin, SiteCertificateService } from "../shared/site-certificates";
import { createWebProxyManager } from "@jumpserver/web-proxy/manager";
import type { WebProxyPageErrorSummary } from "@jumpserver/web-proxy/page-errors";
import { resolveExecutablePath } from "./executable-path";
import { chenExportTarget, saveChenDownload } from "./chen-export";
import { createHash, randomUUID } from "node:crypto";
import { LocalCodexService } from "../codex/service";
import { CodexInstallation } from "../codex/installation";
import { isLocalAiSettingsCommand, LocalAiError, withLocalAiErrors } from "../../../ui/shared/codex/errorProtocol";
import type { ClientSessionBinding } from "../auth/service";
import { ClipboardHistoryService } from "./clipboard-history";
import { ClientPolicyNoticeLayers } from "./client-policy-notices";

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
const windowSessionBindings = new WeakMap<WebContents, ReturnType<DesktopAuthService["captureSessionBinding"]>>();
const lockedWindowCommands = new Set([
  "plugin:event|listen",
  "plugin:event|unlisten",
  "plugin:store|load",
  "plugin:store|get",
  "plugin:store|has",
  "plugin:store|keys",
  "plugin:store|values",
  "plugin:store|entries",
  "plugin:store|length",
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

async function proxyChenRequest(request, url) {
  const origin = request.headers.get("origin");
  let devOrigin = "";
  if (isDevelopment) {
    try {
      devOrigin = new URL(rendererUrl).origin;
    } catch {
      // leave empty when the renderer URL is not absolute
    }
  }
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

function normalizePath(candidate) {
  const resolved = path.resolve(String(candidate));
  const allowed = [...allowedPaths].some(
    (root) => resolved === root || resolved.startsWith(`${path.resolve(root)}${path.sep}`)
  );
  if (!allowed) throw new Error(`Path is outside the desktop file scope: ${resolved}`);
  return resolved;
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

function notifyClientLoginExpired(payload: {
  reason?: string;
  policy?: ClientLoginPolicy;
  session?: ClientLoginSession;
}) {
  if (payload?.reason === "lock_logout") return;
  const win = windows.get("main");
  if (!win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  const language = normalizeLanguageCode(authService?.currentLanguage || app.getLocale());
  const messages = {
    en: enMessages.Login,
    es: esMessages.Login,
    fr: frMessages.Login,
    ja: jaMessages.Login,
    ko: koMessages.Login,
    pt_br: ptBrMessages.Login,
    ru: ruMessages.Login,
    vi: viMessages.Login,
    zh: zhMessages.Login,
    zh_hant: zhHantMessages.Login
  }[language];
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

function resolveBaseDirectory(directory) {
  const home = os.homedir();
  const paths = {
    1: app.getPath("music"),
    2: path.join(app.getPath("userData"), "Cache"),
    3: app.getPath("appData"),
    4: app.getPath("appData"),
    5: app.getPath("userData"),
    6: app.getPath("documents"),
    7: app.getPath("downloads"),
    8: app.getPath("pictures"),
    9: path.join(home, "Public"),
    10: app.getPath("videos"),
    11: process.resourcesPath,
    12: app.getPath("temp"),
    13: app.getPath("userData"),
    14: app.getPath("userData"),
    15: app.getPath("userData"),
    16: path.join(app.getPath("userData"), "Cache"),
    17: app.getPath("logs"),
    18: app.getPath("desktop"),
    19: path.dirname(process.execPath),
    20:
      process.platform === "win32"
        ? path.join(process.env.WINDIR || "C:\\Windows", "Fonts")
        : process.platform === "darwin"
          ? "/Library/Fonts"
          : "/usr/share/fonts",
    21: home,
    22: app.getPath("temp"),
    23: path.join(home, "Templates")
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

async function handleStore(command, args) {
  if (command === "plugin:store|load") {
    const storePath = path.join(app.getPath("userData"), path.basename(args.path));
    let data = { ...(args.options?.defaults || {}) };
    try {
      data = { ...data, ...JSON.parse(await readFile(storePath, "utf8")) };
    } catch {
      // Missing or invalid stores start from their configured defaults.
    }
    const rid = nextStoreId++;
    stores.set(rid, { path: storePath, data, defaults: structuredClone(data) });
    return rid;
  }
  const store = stores.get(args.rid);
  if (!store) throw new Error("Desktop store is not loaded");
  if (command === "plugin:store|set") {
    for (const [rid, loaded] of stores) {
      if (loaded.path !== store.path) continue;
      loaded.data[args.key] = args.value;
      emitDesktopEvent("store://change", { resourceId: rid, key: args.key, value: args.value, exists: true });
    }
    if (path.basename(store.path) === "user-setting.json" && args.key === "state") {
      shortcutOverrides = normalizeShortcutOverrides(args.value?.shortcutOverrides);
      buildMenu();
    }
    return null;
  }
  if (command === "plugin:store|get") return [store.data[args.key], Object.hasOwn(store.data, args.key)];
  if (command === "plugin:store|has") return Object.hasOwn(store.data, args.key);
  if (command === "plugin:store|delete") return delete store.data[args.key];
  if (command === "plugin:store|clear") return void (store.data = {});
  if (command === "plugin:store|reset") return void (store.data = structuredClone(store.defaults));
  if (command === "plugin:store|keys") return Object.keys(store.data);
  if (command === "plugin:store|values") return Object.values(store.data);
  if (command === "plugin:store|entries") return Object.entries(store.data);
  if (command === "plugin:store|length") return Object.keys(store.data).length;
  if (command === "plugin:store|reload") return null;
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
  if (command === "plugin:event|emit" || command === "plugin:event|emit_to") {
    if (
      [
        "local-codex-event",
        "local-codex-settings",
        "local-codex-runtime",
        "client-lock-state",
        "client-lock-changed",
        "client-policy-notices",
        "client-policy-notice-dismiss",
        "client-policy-notice-layer",
        "site-certificate-policy-changed",
        "web-proxy-state",
        "web-proxy-autofill-state",
        "web-proxy-recording-state",
        "web-proxy-interaction"
      ].includes(args.event)
    )
      throw new Error("This event is owned by the main process");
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

  if (["close_window", "plugin:window|close", "plugin:window|destroy"].includes(command)) return void win.close();
  if (["minimize_window", "plugin:window|minimize"].includes(command)) return void win.minimize();
  if (["toggle_maximize_window", "plugin:window|toggle_maximize"].includes(command))
    return void (win.isMaximized() ? win.unmaximize() : win.maximize());
  if (command === "plugin:window|maximize") return void win.maximize();
  if (command === "plugin:window|unmaximize") return void win.unmaximize();
  if (command === "plugin:window|is_maximized") return win.isMaximized();
  if (command === "plugin:window|is_minimized") return win.isMinimized();
  if (command === "plugin:window|is_fullscreen") return win.isFullScreen();
  if (command === "plugin:window|set_fullscreen") return void win.setFullScreen(Boolean(args.fullscreen));
  if (command === "plugin:window|set_title") return void win.setTitle(String(args.title || ""));
  if (command === "plugin:window|set_background_color") return void win.setBackgroundColor(args.color || "#00000000");
  if (command === "plugin:window|start_dragging") return null;
  if (command === "plugin:window|theme") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  if (command === "plugin:window|get_all_windows") return [...windows.keys()];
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
  if (command === "plugin:os|hostname") return os.hostname();
  if (command === "plugin:path|resolve_directory") return resolveBaseDirectory(args.directory);
  if (command === "plugin:path|resolve") return path.resolve(...args.paths);
  if (command === "plugin:path|normalize") return path.normalize(args.path);
  if (command === "plugin:path|join") return path.join(...args.paths);
  if (command === "plugin:path|dirname") return path.dirname(args.path);
  if (command === "plugin:path|extname") return path.extname(args.path);
  if (command === "plugin:path|basename") return path.basename(args.path, args.ext);
  if (command === "plugin:path|is_absolute") return path.isAbsolute(args.path);
  if (command === "plugin:clipboard-manager|write_text") {
    await clipboard.writeText(args.text || "");
    await clipboardHistory.capture();
    return;
  }
  if (command === "plugin:clipboard-manager|read_text") return clipboard.readText();
  if (command === "plugin:clipboard-manager|clear") return void clipboard.clear();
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
  if (command === "plugin:dialog|message") {
    const result = await dialog.showMessageBox(win, {
      title: args.title,
      message: String(args.message),
      type: args.kind || "info",
      buttons: ["OK"]
    });
    return result.response === 0 ? "Ok" : "Cancel";
  }

  if (command === "plugin:notification|is_permission_granted") return Notification.isSupported();
  if (command === "plugin:notification|notify") {
    if (Notification.isSupported()) new Notification(args.options || args).show();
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
        const buf = Buffer.alloc(args.length);
        const { bytesRead } = await handle.read(buf, 0, args.length, args.offset);
        return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
      } finally {
        await handle.close();
      }
    }
    return new Uint8Array(await readFile(filePath));
  }
  if (command === "plugin:fs|read_text_file") return readFile(normalizePath(args.path), "utf8");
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
  if (command === "plugin:fs|stat" || command === "plugin:fs|lstat") return statPayload(normalizePath(args.path));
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
    return activateApiSession(args);
  }
  if (command === "set_api_org") {
    if (binding && authService.getBoundSession(binding).orgId !== (args.orgId || "")) codexHosts.get(binding)?.close();
    return authService.setCurrentOrg(args.orgId, binding);
  }
  if (command === "sync_backend_language") return authService.syncBackendLanguage(args, binding);
  if (command === "init_http_callback_server") return authService.startCallbackServer();
  if (command === "auth_login") {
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
  if (command === "list_offline_recordings") return offlineRecordings.listRecordings();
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
      closeExpiredSessionWindows(args.sessionId);
      const main = windows.get("main");
      if (main) syncWindowLock(main);
      return result;
    });
  if (command === "open_settings_window") {
    emitDesktopEvent("settings-navigate", args.path || "/setting/appearance", labelForWindow(win));
    return null;
  }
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
  if (command === "pull_up") return withIpcErrorLog("pull_up", () => localApplicationLauncher.launch(args.url));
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
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-allow-headers": "Range"
        }
      });
    }
    if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
    try {
      const url = parseUrl(request.url);
      const decodedPath = decodeURIComponent(url.pathname);
      const filePath = normalizePath(process.platform === "win32" ? decodedPath.replace(/^\/+/, "") : decodedPath);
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
            headers: { "content-range": `bytes */${fileLength}`, "access-control-allow-origin": "*" }
          });
        }
        if (match[1]) {
          start = Number(match[1]);
          end = match[2] ? Math.min(Number(match[2]), fileLength - 1) : fileLength - 1;
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= fileLength) {
            return new Response("Invalid byte range", {
              status: 416,
              headers: { "content-range": `bytes */${fileLength}`, "access-control-allow-origin": "*" }
            });
          }
        } else {
          const suffixLength = Number(match[2]);
          if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
            return new Response("Invalid byte range", { status: 416 });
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
        "access-control-allow-origin": "*",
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
      return new Response("Not found", { status: 404, headers: { "access-control-allow-origin": "*" } });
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
  if (isOAuthCallbackUrl(value)) return "auth-callback";
  if (value.startsWith("jms2://")) return "jms2-launch";
  return "unknown";
}

async function processIncomingProtocolUrl(value: string) {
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
  authService?.stopSessionMonitor();
  clearInterval(idleLockTimer);
  if (authExitFinished) return;
  if (authExitPending) {
    event.preventDefault();
    return;
  }
  if (!authService?.hasExitSessions() && !WebVideoRecording.hasActiveRecordings()) return;
  event.preventDefault();
  authExitPending = true;
  void WebVideoRecording.finishAll()
    .then(() => authService?.revokeOnExit())
    .finally(() => {
      authExitFinished = true;
      app.quit();
    });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("will-quit", () => {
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
  siteCertificates = new SiteCertificateService(
    path.join(app.getPath("userData"), "site-certificates.json"),
    (policy) => emitDesktopEvent("site-certificate-policy-changed", policy)
  );
  await siteCertificates.initialize();
  authService = new DesktopAuthService(emitDesktopEvent, (url, init) => siteCertificates.fetch(url, init));
  await authService.initialize();
  // Keep main-process downloads strict. Only our renderer windows can opt into
  // a user-confirmed exception, scoped to the full request origin (including port).
  app.on("certificate-error", (event, webContents, url, error, certificate, callback) => {
    const ownWindow = [...windows.values()].some((win) => !win.isDestroyed() && win.webContents === webContents);
    if (!ownWindow) return;
    siteCertificates.rememberCertificate(url, certificate, error);
    event.preventDefault();
    callback(siteCertificates.rendererCertificateAllowed(url));
  });
  const quitAfterProtocolLaunch = await drainPendingProtocolUrls();
  if (quitAfterProtocolLaunch) {
    app.quit();
    return;
  }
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
