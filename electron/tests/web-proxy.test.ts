import type { Server } from "node:http";
import assert from "node:assert/strict";
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http, { createServer } from "node:http";
import os from "node:os";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import test, { mock } from "node:test";
import { types } from "node:util";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { pack as createTarPack } from "tar-stream";
import { OfflineRecordingStore } from "../src/replay/offline-recordings.ts";
import { requestWebProxyControl, WebProxyError, webProxyErrorMessage } from "../../packages/web-proxy/src/control.ts";
import {
  basicAutofillError,
  buildAutofillProbeScript,
  closeWebProxySession,
  createCredentialSession,
  heartbeatWebProxySession,
  buildLoginSuccessProbeScript,
  normalizedWebOrigin,
  releaseCredentials,
  validateWebSelector,
  exactWebOrigin,
  validateWebScript
} from "../../packages/web-proxy/src/credentials.ts";
import { signaturesDiffer, WebProxyRecording } from "../../packages/web-proxy/src/recording.ts";
import { autofillAlertMessage } from "../../packages/web-proxy/src/i18n.ts";
import { observeWebProxyPageErrors } from "../../packages/web-proxy/src/page-errors.ts";
import type { WebProxyPageErrorSummary } from "../../packages/web-proxy/src/page-errors.ts";
import { WebProxyInteraction } from "../../packages/web-proxy/src/interaction.ts";
import {
  WebProxyScript,
  installWebProxyNavigationGuard,
  webProxyNavigationPolicy
} from "../../packages/web-proxy/src/script.ts";

async function setupNavigation(
  safeMode: unknown,
  allowedUrls: unknown = [],
  allowManualNavigation = false,
  steps = [],
  loadFirstPage?: (url: string) => Promise<void>
) {
  const main = await readFile(new URL("../../packages/web-proxy/src/manager.ts", import.meta.url), "utf8");
  const tabs = await readFile(new URL("../../packages/web-proxy/src/tabs.ts", import.meta.url), "utf8");
  const source = [
    tabs.slice(tabs.indexOf("export function createWebsiteTabs")).replace("export function", "function"),
    main.slice(main.indexOf("function parseWebProxyUrl("), main.indexOf("async function captureWebProxyPreview(")),
    main.slice(main.indexOf("async function createWebProxyView("), main.indexOf("async function closeWebProxyView("))
  ].join("\n");
  const commands = main.slice(
    main.indexOf('  if (command === "navigate_web_proxy_view")'),
    main.indexOf('  if (command === "start_web_proxy_recording")')
  );
  const createContents = () =>
    Object.assign(new EventEmitter(), {
      loadURL: mock.fn(async (_url: string) => {}),
      debugger: { isAttached: () => false },
      reload: mock.fn(),
      isDestroyed: () => false,
      getURL: (): string => "",
      getTitle: (): string => "",
      isLoading: () => false,
      setWindowOpenHandler: mock.fn((_handler: (details: { url: string }) => { action: string }) => {}),
      navigationHistory: { canGoBack: () => true, canGoForward: () => true, goBack: mock.fn(), goForward: mock.fn() }
    });
  const contents = createContents();
  if (loadFirstPage) contents.loadURL.mock.mockImplementationOnce(loadFirstPage);
  const session = {
    setProxy: async () => {},
    setCertificateVerifyProc: mock.fn(),
    on: mock.fn(),
    removeListener: mock.fn()
  };
  Object.assign(contents, { session });
  const state = mock.fn();
  const finishAutofill = mock.fn((managed, status, message) => {
    managed.autofillPending = false;
    managed.autofillFailure = status === "error" ? message : "";
  });
  const logWarning = mock.fn();
  const dialog = { showMessageBoxSync: mock.fn() };
  let preferences: any;
  const views = new Map();
  const scope = {
    WebProxyError,
    webProxyErrorMessage,
    basicAutofillError,
    lockedHosts: new Set<number>(),
    requireRecording: false,
    direct: false,
    allowManualNavigation,
    pageErrorLogger: undefined,
    createSession: undefined,
    parseUrl: (value) => new URL(value),
    normalizedWebOrigin,
    installWebProxyNavigationGuard,
    webProxyNavigationPolicy,
    webProxyViews: views,
    electronSession: { fromPartition: () => session },
    WebContentsView: class {
      webContents: ReturnType<typeof createContents>;
      constructor(options) {
        this.webContents = options.webPreferences.session ? contents : createContents();
        if (options.webPreferences.session) preferences = options.webPreferences;
      }
      setVisible() {}
      setBounds() {}
      setBackgroundColor() {}
      getBounds() {
        return { x: 0, y: 0, width: 800, height: 600 };
      }
    },
    labelForWindow: () => "main",
    emitDesktopEvent: state,
    electronLog: { info() {}, warn: logWarning },
    dialog,
    app: { commandLine: { hasSwitch: (key) => key === "web-autofill-alerts" } },
    language: () => "en",
    autofillAlertMessage,
    startWebProxyAutofillWait() {},
    syncWebProxyVisibility() {},
    createCredentialSession: async () => ({
      sessionId: "core-session",
      proxyAuth: { username: "token-id", password: "ticket-value" },
      autofillAvailable: false,
      steps
    }),
    finishWebProxyAutofill: finishAutofill,
    event: { sender: { id: 1 } },
    win: { isDestroyed: () => false, webContents: createContents(), contentView: { addChildView() {} } }
  };
  const api = new Function(
    ...Object.keys(scope),
    `${stripTypeScriptTypes(source)}\nreturn {
      create: (args) => createWebProxyView(event, win, args),
      invoke: async (command, args) => { ${commands} }
    };`
  )(...Object.values(scope));
  const label = "web-proxy-navigation-test";
  const created = await api.create({
    label,
    targetUrl: "https://example.test/login",
    proxyUrl: "http://localhost:5001",
    safeMode,
    allowedUrls
  });
  const managed = views.get(label);
  await managed.webSessionPromise;
  managed.autofillVisibilityBlocked = false;
  managed.autofillPending = false;
  managed.active = true;
  return {
    created,
    contents,
    preferences,
    state,
    managed,
    finishAutofill,
    dialog,
    logWarning,
    invoke: (command, args = {}) => api.invoke(command, { label, ...args })
  };
}

test("the first asset document must commit and reach DOM readiness before replacing the loading screen", async (t) => {
  const { contents, managed } = await setupNavigation(false);
  t.after(() => clearInterval(managed.proxyHeartbeatTimer));
  assert.equal(managed.initialPageReady, false);
  contents.emit("did-navigate", {}, "about:blank");
  contents.emit("dom-ready");
  assert.equal(managed.initialPageReady, false);

  const url = "https://example.test/login";
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  contents.emit("did-navigate", {}, url);
  // A redirect can supersede the document before DOMContentLoaded. Chromium
  // still emits dom-ready for its own error document when the new request fails.
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  contents.emit("dom-ready");
  contents.emit("did-finish-load");
  assert.equal(managed.initialPageReady, false);

  contents.emit("did-navigate", {}, url);
  contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  assert.equal(managed.initialPageReady, false);
  contents.emit("dom-ready");
  assert.equal(managed.initialPageReady, true);
});

test("private certificate trust is scoped to configured HTTPS hosts and authority errors", async () => {
  const { preferences, managed, invoke } = await setupNavigation(
    false,
    ["https://SSO.test:8443", "http://plain.test"],
    true,
    [{ origin: "https://login.test" }, { origin: "https://[::1]:8443" }]
  );
  const verify = (hostname, errorCode = -202) => {
    const callback = mock.fn();
    preferences.session.setCertificateVerifyProc.mock.calls.at(-1).arguments[0]({ hostname, errorCode }, callback);
    return callback.mock.calls[0].arguments[0];
  };
  try {
    for (const hostname of ["example.test", "sso.test", "login.test", "::1", "[::1]"]) {
      assert.equal(verify(hostname), 0, hostname);
      for (const errorCode of [0, -200, -201, -206]) assert.equal(verify(hostname, errorCode), -3);
    }
    for (const hostname of ["other.test", "plain.test", "sub.example.test", "example.test.evil.test"])
      assert.equal(verify(hostname), -3, hostname);
    assert.equal(verify("manual.test"), -3);
    await assert.rejects(
      invoke("navigate_web_proxy_view", { targetUrl: "https://manual.test" }),
      /WebProxy.AddressNotAllowed/
    );
    assert.equal(verify("manual.test"), -3);
  } finally {
    clearInterval(managed.proxyHeartbeatTimer);
  }
  const standalone = await setupNavigation(false, [], true);
  try {
    await standalone.invoke("navigate_web_proxy_view", { targetUrl: "https://manual.test" });
    const callback = mock.fn();
    standalone.preferences.session.setCertificateVerifyProc.mock.calls
      .at(-1)
      .arguments[0]({ hostname: "manual.test", errorCode: -202 }, callback);
    assert.equal(callback.mock.calls[0].arguments[0], 0);
    assert.equal(verify("manual.test"), -3, "a different website session must not inherit trust");
  } finally {
    clearInterval(standalone.managed.proxyHeartbeatTimer);
  }
});

test("page process exits report the reason and exit code during login and browsing", async () => {
  const { contents, managed, state, finishAutofill, dialog } = await setupNavigation(false, [], true);
  contents.emit("render-process-gone", {}, { reason: "oom", exitCode: 137 });
  assert.equal(state.mock.calls.at(-1).arguments[1].error, "WebProxy.PageProcessExited: oom (exitCode: 137)");
  assert.equal(dialog.showMessageBoxSync.mock.callCount(), 0);
  managed.autofillPending = true;
  contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 42 });
  assert.equal(finishAutofill.mock.calls.at(-1).arguments[1], "error");
  assert.equal(finishAutofill.mock.calls.at(-1).arguments[2], "WebProxy.PageProcessExited: crashed (exitCode: 42)");
  assert.match(dialog.showMessageBoxSync.mock.calls[0].arguments[1].detail, /crashed.*42/);
});

test("page console errors publish bounded, phase-specific summaries without page data", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const contents = new EventEmitter();
  const publish = mock.fn((_errors: WebProxyPageErrorSummary[]) => {});
  let phase: WebProxyPageErrorSummary["phase"] = "login";
  const { stop } = observeWebProxyPageErrors(contents as Electron.WebContents, () => phase, publish);
  const emit = (message: string, level = "error") => {
    contents.emit("console-message", {
      level,
      message,
      sourceId: "https://asset.test/private-filename.js?secret=source-secret",
      lineNumber: 77
    });
  };
  try {
    for (const level of ["info", "debug", "warning"]) emit("TypeError: page-secret", level);
    assert.equal(publish.mock.callCount(), 0);
    emit("Uncaught (in promise) TypeError: page-secret");
    const login = { kind: "TypeError", phase: "login", lastSeen: 1000, count: 1 };
    assert.deepEqual(publish.mock.calls[0].arguments[0], [login]);

    t.mock.timers.tick(20);
    emit("Uncaught TypeError: different page text");
    phase = "verification";
    for (let i = 0; i < 100; i++) emit(`PrivateError${i}: page-secret\n[main] forged`);
    phase = "browsing";
    emit("TypeError: page-secret");
    assert.equal(publish.mock.callCount(), 1);
    t.mock.timers.tick(980);
    assert.deepEqual(publish.mock.calls[1].arguments[0], [
      { ...login, lastSeen: 1020 },
      { kind: "Other", phase: "verification", lastSeen: 1020, count: 100 },
      { kind: "TypeError", phase: "browsing", lastSeen: 1020, count: 1 }
    ]);

    emit("Failed to load resource: the server responded with a status of 403 (private response)");
    contents.emit("destroyed");
    assert.deepEqual(publish.mock.calls[2].arguments[0], [
      { kind: "HTTP 403", phase: "browsing", lastSeen: 2000, count: 1 }
    ]);
    assert.equal(contents.listenerCount("console-message"), 0);
  } finally {
    stop();
  }
  emit("Uncaught ReferenceError: page-secret");
  t.mock.timers.tick(2000);
  assert.equal(publish.mock.callCount(), 3);
});

test("managed address follows redirects and failed loads while their URLs stay out of warning logs", async (t) => {
  const { contents, managed, created, state, logWarning } = await setupNavigation(false);
  t.after(() => clearInterval(managed.proxyHeartbeatTimer));
  assert.equal(created.url, "https://example.test/login");
  const redirect = "https://identity.test/callback/private-path?code=test-ticket#fragment";
  contents.getURL = () => redirect;
  contents.getTitle = () => "private title";
  contents.emit("did-navigate", {}, redirect);
  contents.emit("dom-ready");
  contents.emit("page-title-updated");
  const current = state.mock.calls.at(-1)!.arguments[1];
  assert.equal(current.url, redirect);
  assert.equal(current.title, "private title");
  const failedUrl = "https://identity.test/next?code=test-ticket";
  contents.emit("did-fail-load", {}, -2, `failure at ${failedUrl}`, failedUrl, true);
  const failed = state.mock.calls.at(-1)!.arguments[1];
  assert.equal(failed.url, failedUrl);
  assert.equal(failed.error, "WebProxy.PageLoadFailed");
  assert.doesNotMatch(JSON.stringify(logWarning.mock.calls), /private-path|test-ticket|identity\.test/);
});

test("proxy connection failures identify the Chromium error without publishing the proxy endpoint", async () => {
  const login = await setupNavigation(false);
  const { contents, state } = await setupNavigation(false);
  for (const description of ["ERR_TUNNEL_CONNECTION_FAILED", "ERR_PROXY_CONNECTION_FAILED"]) {
    login.managed.autofillPending = true;
    login.contents.emit("did-fail-load", {}, -111, description, "https://example.test/login", true);
    assert.equal(login.finishAutofill.mock.calls.at(-1)!.arguments[2], `WebProxy.LoginPageLoadFailed: ${description}`);
    contents.emit("did-fail-load", {}, -111, description, "https://example.test/login", true);
    assert.equal(state.mock.calls.at(-1)!.arguments[1].error, description);
  }
  contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://example.test/login", true);
  assert.equal(state.mock.calls.at(-1)!.arguments[1].error, "ERR_NAME_NOT_RESOLVED");
  for (const event of ["did-stop-loading", "page-title-updated"]) {
    contents.emit(event);
    assert.equal(state.mock.calls.at(-1)!.arguments[1].error, "ERR_NAME_NOT_RESOLVED");
    assert.equal(state.mock.calls.at(-1)!.arguments[1].loading, false);
  }
});

test("a rejected initial navigation preserves a safe error and standalone browsing can retry", async () => {
  const rejection = new Error("loading 'https://example.test/login?token=private-ticket'");
  for (const manual of [false, true]) {
    const { contents, state, invoke, logWarning } = await setupNavigation(false, [], manual, [], async () => {
      throw rejection;
    });
    const failure = state.mock.calls.at(-1)!.arguments[1];
    assert.equal(manual ? failure.navigationError : failure.error, "WebProxy.PageLoadFailed");
    assert.doesNotMatch(JSON.stringify(logWarning.mock.calls[0].arguments), /private-ticket/);
    contents.emit("did-stop-loading");
    if (manual) {
      assert.equal(state.mock.calls.at(-1)!.arguments[1].error, "");
      contents.emit("did-start-loading");
      assert.equal(state.mock.calls.at(-1)!.arguments[1].navigationError, undefined);
      contents.emit("did-start-navigation", {
        isMainFrame: true,
        isSameDocument: false,
        url: "https://example.test/next"
      });
      assert.equal(state.mock.calls.at(-1)!.arguments[1].navigationError, "");
      await invoke("navigate_web_proxy_view", { targetUrl: "https://example.test/next" });
      assert.equal(state.mock.calls.at(-1)!.arguments[1].navigationError, "");
      assert.equal(contents.loadURL.mock.calls.at(-1)!.arguments[0], "https://example.test/next");
    } else {
      assert.equal(state.mock.calls.at(-1)!.arguments[1].error, "WebProxy.PageLoadFailed");
    }
  }
});

test("a superseded initial navigation and a failed subframe leave the connection usable", async () => {
  const { contents, state, logWarning } = await setupNavigation(false, [], false, [], async () => {
    throw Object.assign(new Error("navigation superseded"), { code: "ERR_ABORTED", errno: -3 });
  });
  contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "https://example.test/login", true);
  contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://frame.test/", false);
  contents.emit("did-stop-loading");
  assert.equal(logWarning.mock.callCount(), 0);
  assert.equal(state.mock.calls.at(-1)!.arguments[1].error, "");
});

test("closing the view while its initial navigation is pending ignores its late rejection", async () => {
  const pending = deferred<void>();
  const { managed, logWarning } = await setupNavigation(false, [], false, [], () => pending.promise);
  managed.webContents.isDestroyed = () => true;
  managed.view.webContents = undefined;
  pending.reject(Object.assign(new Error("view closed"), { code: "ERR_ABORTED" }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(logWarning.mock.callCount(), 0);
});

test("proxy credentials are only supplied to the configured proxy's first authentication challenge", async () => {
  const { contents, managed } = await setupNavigation(false);
  const challenge = { isProxy: true, host: "localhost", port: 5001, scheme: "basic" };
  const callback = mock.fn();
  const event = { preventDefault: mock.fn() };
  contents.emit("login", event, { firstAuthAttempt: true }, challenge, callback);
  assert.deepEqual(callback.mock.calls.at(-1)!.arguments, ["token-id", "ticket-value"]);
  for (const authInfo of [
    { ...challenge, host: "website.test" },
    { ...challenge, port: 80 }
  ]) {
    contents.emit("login", event, { firstAuthAttempt: true }, authInfo, callback);
    assert.deepEqual(callback.mock.calls.at(-1)!.arguments, []);
  }
  contents.emit("login", event, { firstAuthAttempt: false }, challenge, callback);
  assert.deepEqual(callback.mock.calls.at(-1)!.arguments, []);
  const before = callback.mock.callCount();
  contents.emit("login", event, {}, { ...challenge, isProxy: false }, callback);
  assert.equal(callback.mock.callCount(), before);
  clearInterval(managed.proxyHeartbeatTimer);
});

test("asset navigation is unrestricted by default and matches exact sites only when configured", () => {
  for (const allowed of [undefined, []]) {
    const permits = webProxyNavigationPolicy("https://asset.test/login", allowed);
    assert.equal(permits("https://other.test/"), true);
    assert.equal(permits("http://other.test:8080/path"), true);
    assert.equal(permits("file:///tmp"), false);
  }
  const permits = webProxyNavigationPolicy("https://asset.test/login", [
    "https://SSO.test:443/",
    "http://localhost:8080"
  ]);
  for (const url of ["https://asset.test/dashboard", "https://sso.test/login?q=1", "http://localhost:8080/path"])
    assert.equal(permits(url), true, url);
  for (const url of [
    "http://asset.test",
    "https://asset.test:8443",
    "https://sso.test.evil.test",
    "https://sub.sso.test",
    "https://sso.test@evil.test",
    "https://user:pass@sso.test",
    "javascript:alert(1)"
  ])
    assert.equal(permits(url), false, url);
  for (const value of [
    null,
    "*",
    ["*"],
    ["https://sso.test/path"],
    ["file:///tmp"],
    Array.from({ length: 101 }, () => "https://sso.test")
  ])
    assert.throws(() => webProxyNavigationPolicy("https://asset.test", value));
});

test("configured asset allowlist blocks links, redirects and popups while preserving page resources", async () => {
  const { contents, state } = await setupNavigation(false, ["https://sso.test"]);
  for (const name of ["will-navigate", "will-redirect"]) {
    for (const [url, isMainFrame, denied] of [
      ["https://example.test/dashboard", true, false],
      ["https://sso.test/login", true, false],
      ["https://outside.test", true, true],
      ["https://outside.test/frame", false, false]
    ] as const) {
      const preventDefault = mock.fn();
      contents.emit(name, { url, isMainFrame, preventDefault });
      assert.equal(preventDefault.mock.callCount(), Number(denied), `${name}: ${url}`);
    }
  }
  const popup = contents.setWindowOpenHandler.mock.calls[0].arguments[0];
  popup({ url: "https://outside.test" });
  assert.equal(contents.loadURL.mock.callCount(), 1);
  assert.match(state.mock.calls.at(-1).arguments[1].navigationError, /WebProxy.AddressNotAllowed/);
  assert.equal(popup({ url: "https://sso.test/login" }).action, "allow");
  assert.equal(contents.loadURL.mock.callCount(), 1);
});

test("login script open commands respect the same asset navigation allowlist", async () => {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, loadURL: mock.fn() });
  const runner = new WebProxyScript(
    contents,
    { steps: [{ step: 1, command: "open", url: "https://outside.test" }] },
    {
      active: () => true,
      canNavigate: webProxyNavigationPolicy("https://asset.test", ["https://sso.test"]),
      state() {},
      interaction() {},
      frame() {}
    }
  );
  await assert.rejects(runner.run(), /WebProxy.AddressNotAllowed/);
  assert.equal(contents.loadURL.mock.callCount(), 0);
});

test("safe mode blocks manual navigation while allowing guarded popups, links and redirects", async () => {
  const { contents, preferences, invoke } = await setupNavigation(true);
  assert.equal(preferences.devTools, false);
  await assert.rejects(
    invoke("navigate_web_proxy_view", { targetUrl: "https://example.test/dashboard" }),
    /WebProxy.ManualNavigationUnsupported/
  );
  for (const url of ["https://example.test/dashboard", "https://other.test/"]) {
    assert.equal(contents.setWindowOpenHandler.mock.calls[0].arguments[0]({ url }).action, "allow");
  }
  assert.equal(contents.loadURL.mock.callCount(), 1); // Only the initial asset URL loaded.
  for (const name of ["will-navigate", "will-redirect"]) {
    for (const [url, blocked] of [
      ["https://example.test/dashboard", false],
      ["https://EXAMPLE.test:443/dashboard", false],
      ["https://other.test/", false],
      ["https://example.test.other.test/", false],
      ["http://example.test/", false],
      ["https://example.test:8443/", false],
      ["https://user:password@example.test/", true],
      ["javascript:alert(1)", true]
    ] as const) {
      const preventDefault = mock.fn();
      contents.emit(name, { url, isMainFrame: true, preventDefault });
      assert.equal(preventDefault.mock.callCount(), blocked ? 1 : 0, `${name}: ${url}`);
    }
  }
  await invoke("reload_web_proxy_view");
  await invoke("history_web_proxy_view", { direction: "back" });
  await invoke("history_web_proxy_view", { direction: "forward" });
  assert.equal(contents.reload.mock.callCount(), 1);
  assert.equal(contents.navigationHistory.goBack.mock.callCount(), 1);
  assert.equal(contents.navigationHistory.goForward.mock.callCount(), 1);
});

test("safe mode blocks right-click and browser entry shortcuts without blocking ordinary page input", async () => {
  for (const safeMode of [true, false]) {
    const { contents } = await setupNavigation(safeMode);
    for (const [name, input, restricted] of [
      ["before-mouse-event", { button: "right", type: "mouseDown" }, true],
      ["before-mouse-event", { type: "contextMenu" }, true],
      ["before-mouse-event", { button: "left", type: "mouseDown" }, false],
      ["context-menu", {}, true],
      ["before-input-event", { key: "ContextMenu" }, true],
      ["before-input-event", { key: "F10", shift: true }, true],
      ["before-input-event", { key: "L", control: true }, true],
      ["before-input-event", { key: "t", meta: true }, true],
      ["before-input-event", { key: "c", control: true }, false],
      ["before-input-event", { key: "n" }, false]
    ] as const) {
      const preventDefault = mock.fn();
      contents.emit(name, { preventDefault }, input);
      assert.equal(
        preventDefault.mock.callCount(),
        safeMode && restricted ? 1 : 0,
        `${safeMode}: ${JSON.stringify(input)}`
      );
    }
  }
});

test("manual navigation remains disabled outside safe mode while page navigation keeps working", async () => {
  for (const safeMode of [false, undefined]) {
    const { contents, preferences, invoke } = await setupNavigation(safeMode);
    assert.equal(preferences.devTools, false);
    for (const targetUrl of ["https://example.test/dashboard", "https://other.test/"]) {
      await assert.rejects(invoke("navigate_web_proxy_view", { targetUrl }), /WebProxy.ManualNavigationUnsupported/);
    }
    contents.setWindowOpenHandler.mock.calls[0].arguments[0]({ url: "https://other.test/popup" });
    assert.equal(contents.loadURL.mock.callCount(), 1);
    for (const name of ["will-navigate", "will-redirect"]) {
      const preventDefault = mock.fn();
      contents.emit(name, { url: "https://other.test/", isMainFrame: true, preventDefault });
      assert.equal(preventDefault.mock.callCount(), 0);
    }
  }
  await assert.rejects(setupNavigation("false"), /invalid Web Proxy safe mode/);
});

test("standalone browser navigation accepts only HTTP pages without unlocking managed sessions", async () => {
  const { contents, state, preferences, invoke } = await setupNavigation(false, [], true);
  assert.equal(preferences.devTools, true);
  await invoke("navigate_web_proxy_view", { targetUrl: "https://docs.jumpserver.org/guide/" });
  assert.equal(contents.loadURL.mock.calls.at(-1).arguments[0], "https://docs.jumpserver.org/guide/");
  assert.equal(state.mock.calls.at(-1).arguments[1].navigationError, "");
  for (const targetUrl of ["file:///tmp", "javascript:alert(1)", "https://user:secret@example.test/"])
    await assert.rejects(invoke("navigate_web_proxy_view", { targetUrl }));

  const restricted = await setupNavigation(false, ["https://sso.test"], true);
  await assert.rejects(
    restricted.invoke("navigate_web_proxy_view", { targetUrl: "https://outside.test/" }),
    /WebProxy.AddressNotAllowed/
  );
});

test("script supports explicit SSO origins without an asset allowlist and validates terminal success", () => {
  const origin = "https://app.example.test";
  const sso = "https://sso.example.test";
  const steps = validateWebScript(
    [
      { step: 3, command: "success", target: "id=dashboard" },
      { step: 1, command: "type", target: "id=password", value: "{SECRET}", origin: sso },
      { step: 2, command: "interactive", target: "id=mfa", origin: sso }
    ],
    origin
  );
  assert.deepEqual(
    steps.map((step) => step.command),
    ["type", "interactive", "success"]
  );
  assert.equal(steps.at(-1).origin, origin);
  assert.equal(steps[0].origin, sso);
  assert.equal(validateWebScript([{ step: 1, command: "open", value: `${sso}/login` }], origin)[0].url, `${sso}/login`);
  for (const value of [
    "https://*.example.test",
    "https://sso.example.test/path",
    "https://sso.example.test/a/..",
    "https://u@example.test",
    "https://example.test#",
    "https://example.test:99999"
  ])
    assert.throws(() => exactWebOrigin(value));
  for (const command of ["select_frame", "javascript"])
    assert.throws(() => validateWebScript([{ step: 1, command, target: "id=frame" }], origin), /不支持/);
  assert.throws(() => validateWebScript([{ step: 1, command: "open", value: "file:///tmp" }], origin), /origin/);
  assert.throws(() => validateWebScript([{ step: 1, command: "open", value: `${sso}/{SECRET}` }], origin), /凭据/);
  assert.throws(
    () =>
      validateWebScript(
        [
          { step: 1, command: "success", target: "id=x" },
          { step: 2, command: "click", target: "id=y" }
        ],
        origin
      ),
    /最后一步/
  );
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test("capture startup retries only source timeouts and requests a fresh source ID", async (t) => {
  const preload = await readFile(new URL("../src/replay/web-recording-preload.ts", import.meta.url), "utf8");
  // Exercise acquisition before the separate codec probing and upload stages.
  const source = stripTypeScriptTypes(
    `${preload.slice(
      preload.indexOf("async function start()"),
      preload.indexOf('  canvas = document.createElement("canvas");')
    )}return sourceStream; }`
  );
  const timeout = new DOMException("Timeout starting video source", "AbortError");
  for (const [name, errors] of [
    ["first attempt succeeds", [undefined]],
    ["timeout then success", [timeout, undefined]],
    ["two timeouts then success", [timeout, timeout, undefined]],
    ["repeated timeout", [timeout, timeout, timeout]],
    ["permission denied", [new DOMException("Permission denied", "NotAllowedError")]],
    ["other abort", [new DOMException("Capture aborted", "AbortError")]]
  ] as const) {
    await t.test(name, { timeout: 1000 }, async () => {
      const ids: string[] = [];
      const stream = {};
      let requests = 0;
      const started = runInNewContext(
        `let sourceStream, video, captureWidth, captureHeight; ${stripTypeScriptTypes(preload.slice(preload.indexOf("async function openSource("), preload.indexOf("function draw()")))} ${source}; start();`,
        {
          channel: "test",
          ipcRenderer: { invoke: async () => ({ sourceId: `source-${++requests}`, width: 640, height: 360 }) },
          document: { body: { append() {} }, createElement: () => ({ play: async () => {}, remove() {} }) },
          navigator: {
            mediaDevices: {
              getUserMedia: async ({ video }) => {
                ids.push(video.mandatory.chromeMediaSourceId);
                const error = errors[ids.length - 1];
                if (error) throw error;
                return stream;
              }
            }
          },
          setTimeout: (callback) => queueMicrotask(callback)
        }
      );
      const error = errors.at(-1);
      if (error) await assert.rejects(started, (cause) => cause === error);
      else assert.equal(await started, stream);
      assert.deepEqual(
        ids,
        Array.from({ length: errors.length }, (_, index) => `source-${index + 1}`)
      );
    });
  }
});

test("script navigation drops the native error text and keeps the validated step number", async () => {
  const origin = "https://asset.test";
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    loadURL: async () => {
      throw new Error("https://asset.test/login?ticket=private-value");
    }
  });
  const runner = new WebProxyScript(
    contents,
    { steps: validateWebScript([{ step: 4, command: "open", target: "/login" }], origin) },
    { active: () => true, state() {}, interaction() {}, frame() {} }
  );
  await assert.rejects(runner.run(), { message: "WebProxy.LoginScriptFailed: 4 (open)" });
});

test("page and recorder diagnostics cannot supply public messages or file paths", async () => {
  const { api, managed, webContents, events, alerts } = await setupAutofill();
  webContents.executeJavaScript.mock.mockImplementation(async (code: string) => {
    if (code === "fill") throw new Error("WebProxy.LoginScriptFailed: private-value");
    return code !== "success";
  });
  await api.tryWebProxyAutofill(managed);
  assert.equal(managed.autofillFailure, "WebProxy.AutofillLoginFailed");
  api.emitWebProxyRecordingState(managed, {
    label: "private-value",
    status: "error",
    frameCount: 2,
    message: "private-value",
    path: "/private-value",
    detail: "private-value"
  });
  assert.deepEqual(events.at(-1).state, { label: managed.label, status: "error", frameCount: 2 });
  assert.equal(alerts[0].detail, "execute autofill");
  assert.doesNotMatch(JSON.stringify([events, alerts]), /private-value/);
});

test("closing a recorded tab leaves finalization in the background and preserves other sessions", async (t) => {
  const main = await readFile(new URL("../../packages/web-proxy/src/manager.ts", import.meta.url), "utf8");
  const source = main.slice(main.indexOf("function detachWebProxyView("), main.indexOf("async function invoke("));
  for (const failed of [false, true]) {
    await t.test(failed ? "failed finalization" : "successful finalization", async () => {
      const finished = deferred<void>();
      const released = deferred<void>();
      const contents = { isDestroyed: () => false, close: mock.fn() };
      const recording = { finish: () => finished.promise, dispose: mock.fn() };
      const managed = {
        label: "web-proxy-closing",
        webContents: contents,
        view: { setVisible() {} },
        host: { isDestroyed: () => false, contentView: { removeChildView: mock.fn() } },
        recording,
        proxyUrl: "http://localhost:5001",
        proxySessionId: "closing-session",
        proxyAuth: { username: "session", password: "ticket" }
      };
      const other = { recording: { finish: mock.fn() } };
      const views = new Map<string, any>([
        [managed.label, managed],
        ["web-proxy-other", other]
      ]);
      const closeSession = mock.fn(async () => released.resolve());
      const scope = {
        webProxyErrorMessage,
        webProxyView: (_event, label) => views.get(label),
        webProxyViews: views,
        electronLog: { info() {}, warn() {} },
        clearInterval,
        clearWebProxyAutofillWait() {},
        removeWebProxyInputShield() {},
        closeWebProxySession: closeSession
      };
      const close = new Function(...Object.keys(scope), `${source}\nreturn closeWebProxyView;`)(
        ...Object.values(scope)
      );
      await close({}, managed.label);
      assert.equal(views.has(managed.label), false);
      assert.equal(managed.host.contentView.removeChildView.mock.callCount(), 1);
      assert.equal(contents.close.mock.callCount(), 0, "capture source must survive until recorder finalization");
      assert.equal(closeSession.mock.callCount(), 0, "upload authentication must survive until finalization");
      assert.equal(views.get("web-proxy-other"), other);
      assert.equal(other.recording.finish.mock.callCount(), 0);
      if (failed) finished.reject(new Error("upload failed"));
      else finished.resolve();
      await released.promise;
      assert.equal(recording.dispose.mock.callCount(), 1);
      assert.equal(contents.close.mock.callCount(), 1);
      assert.equal(managed.proxyAuth, null);
    });
  }
});

test("interactive optional accepts only booleans and preserves required verification", () => {
  const step = { step: 1, command: "interactive", target: "id=mfa" };
  const origin = "https://example.test";
  for (const optional of [true, false]) {
    assert.equal(validateWebScript([{ ...step, optional }], origin)[0].optional, optional);
  }
  for (const optional of ["true", "false", 0, 1, null]) {
    assert.throws(() => validateWebScript([{ ...step, optional }], origin), /optional/);
  }
  assert.throws(() => validateWebScript([{ ...step, command: "success", optional: true }], origin), /optional/);
});

test("optional script verification skips absent or hidden targets on a ready page without waiting", async () => {
  const origin = "https://example.test";
  for (const page of ["missing", "hidden", "other-origin"]) {
    class Element {
      isConnected = true;
      getClientRects() {
        return [];
      }
    }
    const interaction = mock.fn();
    let followingStep = false;
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => (page === "other-origin" ? "https://sso.example.test/login" : `${origin}/login`),
      executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
        if (code.includes('findElement("id=mfa")'))
          return runInNewContext(code, {
            location: { origin: new URL(contents.getURL()).origin },
            document: { readyState: "complete", getElementById: () => (page === "hidden" ? new Element() : null) },
            Element,
            addEventListener() {}
          });
        if (code.includes('findElement("id=next")')) followingStep = true;
        return true;
      }
    });
    const runner = new WebProxyScript(
      contents,
      {
        accessToken: "once",
        steps: validateWebScript(
          [
            {
              step: 1,
              command: "interactive",
              target: "id=mfa",
              ...(page === "hidden" ? { optional: true, timeout: 180 } : {})
            },
            { step: 2, command: "check", target: "id=next", origin: new URL(contents.getURL()).origin }
          ],
          origin
        )
      },
      { active: () => true, state: () => {}, interaction, frame: () => {} }
    );
    const timer = setTimeout(() => runner.cancel(new Error("Missing verification blocked the following step")), 1000);
    try {
      assert.equal(await runner.run(), "submitted", page);
      assert.equal(followingStep, true, page);
      assert.equal(interaction.mock.callCount(), 0, page);
      assert.equal(contents.listenerCount("did-start-navigation"), 0);
    } finally {
      clearTimeout(timer);
    }
  }
});

test("required script conditions still time out and cancelling optional verification still aborts", async () => {
  const origin = "https://example.test";
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => `${origin}/login`,
    executeJavaScriptInIsolatedWorld: async () => null
  });
  const runnerFor = (command, optional?) =>
    new WebProxyScript(
      contents,
      {
        accessToken: "once",
        steps: validateWebScript([{ step: 1, command, target: "id=missing", timeout: 1, optional }], origin)
      },
      { active: () => true, state: () => {}, interaction: () => {}, frame: () => {} }
    );
  for (const command of ["code", "check", "success"]) {
    await assert.rejects(runnerFor(command).run(), new RegExp(`WebProxy.ScriptStepTimeout: .*${command}`));
  }
  await assert.rejects(runnerFor("interactive", false).run(), /WebProxy.ScriptStepTimeout: .*interactive/);
  const cancelled = runnerFor("interactive");
  const result = cancelled.run();
  const reason = new Error("connection closed");
  cancelled.cancel(reason);
  await assert.rejects(result, (error) => error === reason);
  assert.equal(contents.listenerCount("did-start-navigation"), 0);
});

test("optional verification still requires completion once its target has appeared", async () => {
  const origin = "https://example.test";
  const interaction = mock.fn();
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => `${origin}/login`,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) =>
      code.includes('findElement("id=mfa")') ? "document-id" : null
  });
  const runner = new WebProxyScript(
    contents,
    {
      accessToken: "once",
      steps: validateWebScript([{ step: 1, command: "interactive", target: "id=mfa", timeout: 1 }], origin)
    },
    { active: () => true, state: () => {}, interaction, frame: () => {} }
  );
  await assert.rejects(runner.run(), /WebProxy.ScriptVerificationTimeout/);
  assert.ok(interaction.mock.calls[0].arguments[0] instanceof WebProxyInteraction);
  assert.deepEqual(interaction.mock.calls.at(-1).arguments, [null, false]);
});

async function setupAutofill(showAlerts = true) {
  // Exercise the main-process lifecycle with a fake native view, without starting
  // Electron or connecting to an asset. Keep the production functions as the SUT.
  const main = await readFile(new URL("../../packages/web-proxy/src/manager.ts", import.meta.url), "utf8");
  const source = main.slice(
    main.indexOf("function activeContents("),
    main.indexOf("async function captureWebProxyFrame(")
  );
  const events: Array<{ name: string; state: any }> = [];
  const image = { isEmpty: () => false, getSize: () => ({ width: 800 }), toJPEG: () => Buffer.from("safe preview") };
  const webContents = {
    getURL: () => "https://example.test/login",
    getTitle: () => "Login",
    isLoading: () => false,
    isDestroyed: () => false,
    focus: mock.fn(),
    stop: mock.fn(),
    capturePage: mock.fn(async (_rect?: unknown, _options?: { stayHidden: boolean }) => image),
    executeJavaScriptInIsolatedWorld: mock.fn(async () => {}),
    executeJavaScript: mock.fn(async (script: string): Promise<unknown> => script !== "success")
  };
  const shield = {
    setVisible: mock.fn((_visible: boolean) => {}),
    webContents: { isDestroyed: () => false, focus: mock.fn(), close: mock.fn() }
  };
  const managed: Record<string, any> = {
    label: "web-proxy-test",
    targetUrl: "https://example.test/login",
    initialPageReady: true,
    webContents,
    view: { webContents, setVisible: mock.fn() },
    inputShield: shield,
    host: { isDestroyed: () => false, contentView: { removeChildView: mock.fn() } },
    active: true,
    autofillPending: true,
    autofillStartedAt: Date.now(),
    autofillPreviewFrozen: false,
    autofillProbeId: 0,
    autofillFailure: "",
    autofillVisibilityBlocked: true,
    credentialSession: { origin: "https://example.test", selectors: { success: "", submit: "id=submit" } },
    recording: { setPaused: mock.fn() }
  };
  const release = mock.fn(async () => ({ username: "managed-user", password: "secret" }));
  const buildScript = mock.fn((_selectors: Record<string, string>) => "fill");
  const views = new Map([[managed.label, managed]]);
  const alerts: Electron.MessageBoxSyncOptions[] = [];
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const scriptFinished = deferred<string>();
  const scriptStarted = deferred<void>();
  const script = { hooks: null as any, cancel: mock.fn(), completeVerification: mock.fn(async () => true) };
  const scope = {
    WebProxyError,
    webProxyErrorMessage,
    basicAutofillError,
    lockedHosts: new Set<number>(),
    webProxyViews: views,
    allowManualNavigation: false,
    electronLog: { checkpoint: log, info: log, warn: log },
    dialog: { showMessageBoxSync: (_host, options) => alerts.push(options) },
    language: () => "zh-CN",
    autofillAlertMessage,
    app: { commandLine: { hasSwitch: (key) => showAlerts && key === "web-autofill-alerts" } },
    emitDesktopEvent: (name, state) => events.push({ name, state }),
    normalizedWebOrigin,
    buildLoginSuccessProbeScript: () => "success",
    buildAutofillProbeScript: () => "probe",
    buildAutofillScript: buildScript,
    WebProxyScript: class {
      cancel = script.cancel;
      completeVerification = script.completeVerification;
      constructor(_contents, _session, hooks) {
        script.hooks = hooks;
      }
      run() {
        scriptStarted.resolve();
        return scriptFinished.promise;
      }
    },
    INTERACTION_WORLD: 1007,
    buildInteractionGuardScript: () => "guard",
    WebProxyInteraction: class {
      dispose = mock.fn(async () => {});
      complete = mock.fn(async (_requireNoVerification = false) => true);
      advanceLogin = mock.fn(async () => "interactive");
      submit = mock.fn(async () => true);
      constructor(_contents, _selectors, _origin, _active, _emit, ready) {
        managed.verificationReady = ready;
      }
    },
    releaseCredentials: release,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  const api = new Function(
    ...Object.keys(scope),
    `${stripTypeScriptTypes(source)}\nreturn { startWebProxyAutofillWait, captureWebProxyPreview, tryWebProxyAutofill, finishWebProxyAutofill, checkWebProxyLoginSuccess, completeWebProxyVerification, emitWebProxyState, emitWebProxyRecordingState, syncWebProxyVisibility };`
  )(...Object.values(scope));
  return {
    api,
    managed,
    webContents,
    shield,
    release,
    buildScript,
    events,
    image,
    views,
    script,
    scriptStarted,
    alerts,
    logs,
    scriptFinished
  };
}

test("autofill never releases credentials when hiding the page or removing the shield fails", async () => {
  for (const step of ["hide", "detach", "close"]) {
    const { api, managed, shield, release, logs, alerts } = await setupAutofill();
    const fail = () => {
      throw new Error("private-value");
    };
    if (step === "hide") managed.view.setVisible.mock.mockImplementation(fail);
    if (step === "detach") managed.host.contentView.removeChildView.mock.mockImplementation(fail);
    if (step === "close") shield.webContents.close.mock.mockImplementation(fail);
    await api.tryWebProxyAutofill(managed);
    assert.equal(managed.autofillFailure, "WebProxy.SecureLoginShieldFailed");
    assert.equal(release.mock.callCount(), 0);
    assert.equal(managed.autofillVisibilityBlocked, true);
    assert.equal(shield.webContents.close.mock.callCount(), step === "close" ? 1 : 0);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].detail, { hide: "hide view", detach: "removeChildView", close: "close shield" }[step]);
    assert.doesNotMatch(JSON.stringify(alerts), /private-value|example.test|secret/);
    assert.match(logs.join("\n"), /failed/);
    assert.doesNotMatch(logs.join("\n"), /private-value|example.test/);
  }
});

test("a destroyed shield blocks login and is never focused or closed again", async () => {
  const { api, managed, shield, release } = await setupAutofill();
  shield.webContents.isDestroyed = () => true;
  api.syncWebProxyVisibility(managed);
  await api.tryWebProxyAutofill(managed);
  assert.equal(managed.autofillFailure, "WebProxy.SecureLoginShieldFailed");
  assert.equal(release.mock.callCount(), 0);
  assert.equal(shield.webContents.focus.mock.callCount(), 0);
  assert.equal(shield.webContents.close.mock.callCount(), 0);
});

test("preview failure is nonfatal and stage logs omit page data and credentials", async () => {
  const { api, managed, webContents, logs, release, alerts } = await setupAutofill();
  webContents.capturePage.mock.mockImplementation(async () => {
    throw new Error("private-value");
  });
  await api.tryWebProxyAutofill(managed);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(alerts[0].detail, "capturePage");
  assert.equal(alerts[0].type, "warning");
  assert.match(
    logs.join("\n"),
    /capturePage.*preview failed.*hide view.*removeChildView.*close shield.*execute autofill.*submitted/s
  );
  assert.doesNotMatch(logs.join("\n"), /private-value|example.test|managed-user|secret/);
});

test("credential errors alert only for native crypto failures and omit error text", async () => {
  for (const stage of ["request credentials", "AES-GCM"]) {
    const { api, managed, release, alerts } = await setupAutofill();
    release.mock.mockImplementation(async () => {
      managed.autofillStage = stage;
      throw new WebProxyError("private-value");
    });
    await api.tryWebProxyAutofill(managed);
    assert.deepEqual(
      alerts.map((alert) => alert.detail),
      stage === "AES-GCM" ? [stage] : []
    );
    assert.doesNotMatch(JSON.stringify(alerts), /private-value/);
  }
});

test("normal login never pauses and diagnostic alerts stay with the opted-in session", async () => {
  const first = await setupAutofill(true);
  first.managed.view.setVisible.mock.mockImplementation(() => {
    throw new Error("user A");
  });
  await first.api.tryWebProxyAutofill(first.managed);
  assert.equal(first.alerts.length, 1);

  for (const enabled of [false, true]) {
    const next = await setupAutofill(enabled);
    await next.api.tryWebProxyAutofill(next.managed);
    assert.equal(next.release.mock.callCount(), 1);
    assert.deepEqual(next.alerts, []);
  }

  // Enabling stage logs alone must not open dialogs, even on failure.
  const normal = await setupAutofill(false);
  normal.webContents.capturePage.mock.mockImplementation(async () => {
    throw new Error("preview");
  });
  normal.managed.view.setVisible.mock.mockImplementation(() => {
    throw new Error("user B");
  });
  await normal.api.tryWebProxyAutofill(normal.managed);
  assert.deepEqual(normal.alerts, []);
  assert.equal(normal.release.mock.callCount(), 0);
  assert.equal(normal.managed.autofillFailure, "WebProxy.SecureLoginShieldFailed");
  assert.doesNotMatch(JSON.stringify(normal.logs), /user A|user B/);
});

test("script login retains the hidden page and paused recording until all steps complete", async () => {
  const { api, managed, release, script, scriptStarted, scriptFinished } = await setupAutofill();
  managed.credentialSession = { mode: "script" };
  const running = api.tryWebProxyAutofill(managed);
  await scriptStarted.promise;
  assert.equal(managed.autofillPending, true);
  assert.equal(managed.autofillPreviewFrozen, true);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], false);
  assert.equal(release.mock.callCount(), 0, "the basic autofill path must not reclaim script credentials");
  const interaction = { dispose: mock.fn(async () => {}) };
  script.hooks.interaction(interaction, true);
  assert.equal(managed.interactiveStarted, true);
  assert.equal(await api.completeWebProxyVerification(managed), true);
  assert.equal(script.completeVerification.mock.callCount(), 1);
  assert.equal(managed.autofillPending, true, "manual verification must only continue the script");
  script.hooks.interaction(null, false);
  scriptFinished.resolve("success");
  await running;
  assert.equal(managed.autofillPending, false);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], true);
  assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], false);
});

test("shows the input shield with the live page and hides both in inactive tabs", async () => {
  const { api, managed, shield } = await setupAutofill();
  managed.initialPageReady = false;
  api.syncWebProxyVisibility(managed);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], false);
  assert.equal(shield.setVisible.mock.calls.at(-1).arguments[0], false);
  assert.equal(shield.webContents.focus.mock.callCount(), 0);
  managed.initialPageReady = true;
  api.syncWebProxyVisibility(managed);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], true);
  assert.equal(shield.setVisible.mock.calls.at(-1).arguments[0], true);
  assert.equal(shield.webContents.focus.mock.callCount(), 1);
  managed.active = false;
  api.syncWebProxyVisibility(managed);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], false);
  assert.equal(shield.setVisible.mock.calls.at(-1).arguments[0], false);
});

test("ends a stalled login even before form detection starts and retains the timeout error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { api, managed, webContents, events } = await setupAutofill();
  api.startWebProxyAutofillWait(managed);
  assert.equal(events.at(-1).state.loading, false);
  assert.equal(events.at(-1).state.autofillPending, true);
  t.mock.timers.tick(60_000);
  assert.equal(managed.autofillPending, false);
  assert.equal(managed.credentialSession, null);
  assert.equal(webContents.stop.mock.callCount(), 1);
  api.emitWebProxyState(managed, { loading: true });
  assert.equal(events.at(-1).state.loading, false);
  assert.match(events.at(-1).state.error, /WebProxy.SecureLoginTimeout/);
  assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], false);
  api.finishWebProxyAutofill(managed, "success", "late success");
  assert.match(managed.autofillFailure, /WebProxy.SecureLoginTimeout/);
});

test("waits for the safe preview before releasing credentials, then hides the live page", async () => {
  const { api, managed, webContents, shield, release, events, image } = await setupAutofill();
  const capture = deferred<typeof image>();
  const released = deferred<void>();
  webContents.capturePage.mock.mockImplementation(() => capture.promise);
  release.mock.mockImplementation(async () => {
    assert.equal(managed.autofillPreviewFrozen, true);
    assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], false);
    assert.equal(shield.webContents.close.mock.callCount(), 1);
    released.resolve();
    return { username: "managed-user", password: "secret" };
  });
  const preview = api.captureWebProxyPreview(managed);
  const filling = api.tryWebProxyAutofill(managed);
  assert.equal(release.mock.callCount(), 0);
  capture.resolve(image);
  await preview;
  await released.promise;
  await filling;
  const count = webContents.capturePage.mock.callCount();
  await api.captureWebProxyPreview(managed);
  assert.equal(webContents.capturePage.mock.callCount(), count);
  assert.equal(webContents.capturePage.mock.calls[0].arguments[1].stayHidden, true);
  assert.ok(events.some(({ state }) => state.preview?.startsWith("data:image/jpeg;base64,")));
  assert.equal(managed.autofillVisibilityBlocked, false);
  assert.equal(managed.autofillPending, false);
});

test("discards credentials arriving after timeout and keeps recording paused", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { api, managed, release, buildScript } = await setupAutofill();
  const response = deferred<{ username: string; password: string }>();
  const requested = deferred<void>();
  release.mock.mockImplementation(() => {
    requested.resolve();
    return response.promise;
  });
  api.startWebProxyAutofillWait(managed);
  const filling = api.tryWebProxyAutofill(managed);
  await requested.promise;
  t.mock.timers.tick(60_000);
  const credentials = { username: "managed-user", password: "secret" };
  response.resolve(credentials);
  await filling;
  assert.equal(buildScript.mock.callCount(), 0);
  assert.deepEqual(credentials, { username: "", password: "" });
  assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], true);
  assert.equal(managed.autofillVisibilityBlocked, true);
});

test("fill-only login releases the page without claiming submission or waiting for a success marker", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  for (const [success, interactive] of [
    ["", ""],
    ["id=success", ""],
    ["", "id=mfa"],
    ["id=success", "id=mfa"]
  ]) {
    const { api, managed, events, release, webContents } = await setupAutofill();
    managed.credentialSession.selectors = {
      username: "id=username",
      password: "id=password",
      submit: "",
      success,
      interactive
    };
    const dispose = mock.fn();
    managed.credentialSession.dispose = dispose;
    api.startWebProxyAutofillWait(managed);
    await api.tryWebProxyAutofill(managed);
    assert.equal(managed.autofillPending, false);
    assert.equal(managed.autofillVisibilityBlocked, false);
    assert.equal(managed.view.setVisible.mock.calls.at(-1).arguments[0], true);
    assert.equal(release.mock.callCount(), 1);
    assert.equal(dispose.mock.callCount(), 1);
    assert.equal(webContents.executeJavaScriptInIsolatedWorld.mock.callCount(), 0);
    assert.ok(events.some(({ state }) => state.status === "filled"));
    assert.ok(!events.some(({ state }) => state.status === "submitted" || state.status === "success"));
    t.mock.timers.tick(60_000);
    assert.equal(webContents.stop.mock.callCount(), 0);
    assert.equal(managed.autofillFailure, "");
  }
});

test("a missing success indicator times out after autofill and submission", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { api, managed, events, release, webContents, buildScript } = await setupAutofill();
  managed.credentialSession.selectors.success = "id=missing";
  await api.tryWebProxyAutofill(managed);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(buildScript.mock.calls[0].arguments[0].submit, "id=submit");
  assert.ok(webContents.executeJavaScript.mock.calls.some(({ arguments: args }) => args[0] === "fill"));
  assert.equal(managed.autofillPending, true);
  t.mock.timers.tick(20_000);
  assert.equal(managed.autofillPending, false);
  assert.equal(managed.autofillFailure, "WebProxy.LoginSuccessIndicatorTimeout");
  assert.ok(events.some(({ state }) => state.error === "WebProxy.LoginSuccessIndicatorTimeout"));
});

test("does not send a late preview to a closed session", async () => {
  const { api, managed, webContents, events, image, views } = await setupAutofill();
  const capture = deferred<typeof image>();
  webContents.capturePage.mock.mockImplementation(() => capture.promise);
  const preview = api.captureWebProxyPreview(managed);
  views.delete(managed.label);
  capture.resolve(image);
  await preview;
  assert.equal(events.length, 0);
});

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind a TCP port");
  return address.port;
}

function close(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test("validates Web Proxy trust-boundary values", () => {
  assert.equal(normalizedWebOrigin("HTTPS://Example.com:443/login"), "https://example.com");
  assert.equal(validateWebSelector("css=input[type=password]"), "css=input[type=password]");
  assert.throws(() => validateWebSelector("javascript=alert(1)"));
  assert.throws(() => normalizedWebOrigin("file:///etc/passwd"));
});

test("decrypts the Koko-compatible one-time credential envelope", async () => {
  const { privateKey: serverPrivateKey, publicKey: serverPublicKey } = generateKeyPairSync("x25519");
  let clientPublicKey: ReturnType<typeof createPublicKey> | undefined;
  let requestCount = 0;
  let proxyUrl = "";
  let loginSelectors: Record<string, string | null> = {};
  const server = createServer((request, response) => {
    requestCount += 1;
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      assert.equal(
        request.url,
        requestCount === 1 ? "/_jumpserver/web-sessions/" : "/_jumpserver/web-sessions/session-id/credentials"
      );
      const body = Buffer.concat(chunks).toString("utf8");
      if (requestCount === 1) {
        const payload = JSON.parse(body);
        assert.equal(request.headers["x-koko-connect-ticket"], "ticket-value");
        clientPublicKey = createPublicKey({
          key: Buffer.from(payload.client_public_key, "base64"),
          type: "spki",
          format: "der"
        });
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            session_id: "62a7496e-369d-4f3d-b3f9-a20b61a33980",
            id: "session-id",
            access_token: "once",
            proxy_auth: "connect_ticket",
            target_url: "https://example.com/login",
            origin: "https://example.com",
            autofill_available: true,
            ...loginSelectors,
            server_public_key: serverPublicKey.export({ type: "spki", format: "der" }).toString("base64")
          })
        );
        return;
      }

      assert.equal(request.headers.authorization, "Bearer once");
      assert.ok(clientPublicKey);
      const sharedSecret = diffieHellman({ privateKey: serverPrivateKey, publicKey: clientPublicKey });
      const key = Buffer.from(
        hkdfSync("sha256", sharedSecret, Buffer.alloc(0), Buffer.from("jumpserver-web-autofill-v1"), 32)
      );
      const nonce = Buffer.alloc(12, 3);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from("session-id\nhttps://example.com"));
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify({ username: "managed-user", password: "managed-password" })),
        cipher.final(),
        cipher.getAuthTag()
      ]);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ nonce: nonce.toString("base64"), ciphertext: ciphertext.toString("base64") }));
    });
  });
  const port = await listen(server);
  proxyUrl = `http://127.0.0.1:${port}`;

  try {
    for (const [successSelector, interactiveSelector, selectors] of [
      ["", "", { username_selector: "id=username", password_selector: "id=password", submit_selector: "id=submit" }],
      ["css=.dashboard", "", {}],
      ["", "id=mfa", { username_selector: null, password_selector: null, submit_selector: null }],
      ["css=.dashboard", "id=mfa", { username_selector: "", password_selector: "", submit_selector: "" }]
    ] as const) {
      requestCount = 0;
      loginSelectors = selectors;
      const session = await createCredentialSession(
        proxyUrl,
        "https://example.com/login",
        "token-id",
        "token-value",
        successSelector,
        interactiveSelector,
        "ticket-value"
      );
      assert.equal(session.sessionId, "62a7496e-369d-4f3d-b3f9-a20b61a33980");
      assert.equal(session.selectors.success, successSelector);
      assert.equal(session.selectors.interactive, interactiveSelector);
      for (const name of ["username", "password", "submit"])
        assert.equal(session.selectors[name], loginSelectors[`${name}_selector`] ?? "");
      const stages: string[] = [];
      const credentials = await releaseCredentials(session, "https://example.com/login", (stage) => stages.push(stage));
      assert.deepEqual(stages, ["request credentials", "X25519", "HKDF", "AES-GCM", "decrypted"]);
      assert.deepEqual(credentials, { username: "managed-user", password: "managed-password" });
      assert.equal(session.accessToken, "");
    }
  } finally {
    await close(server);
  }
});

test("builds a login-success probe from the configured selector", () => {
  const script = buildLoginSuccessProbeScript('css=[data-state="authenticated"]');
  assert.ok(script.includes('findElement("css=[data-state=\\"authenticated\\"]")'));
});

test("autofill probe returns a native promise even when the page replaces global Promise", async () => {
  const selectors = {
    username: "name=username",
    password: "type=password",
    submit: "css=button.login-button",
    interactive: "",
    success: ""
  };
  const script = buildAutofillProbeScript(selectors);

  function createZoneAwarePromise() {
    class ZoneAwarePromise {
      __zone_symbol__state: boolean | null = null;
      __zone_symbol__value: unknown = [];
      constructor(executor: (resolve: (value: unknown) => void, reject: (reason?: unknown) => void) => void) {
        const settle = (state: boolean, value: unknown) => {
          if (this.__zone_symbol__state !== null) return;
          this.__zone_symbol__state = state;
          const handlers = this.__zone_symbol__value as Array<() => void>;
          this.__zone_symbol__value = value;
          queueMicrotask(() => {
            for (const run of handlers) run();
          });
        };
        try {
          executor(
            (value) => settle(true, value),
            (reason) => settle(false, reason)
          );
        } catch (error) {
          settle(false, error);
        }
      }
      then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
        return new ZoneAwarePromise((resolve, reject) => {
          const run = () => {
            try {
              if (this.__zone_symbol__state === true) {
                resolve(onFulfilled ? onFulfilled(this.__zone_symbol__value) : this.__zone_symbol__value);
              } else if (onRejected) {
                resolve(onRejected(this.__zone_symbol__value));
              } else {
                reject(this.__zone_symbol__value);
              }
            } catch (error) {
              reject(error);
            }
          };
          if (this.__zone_symbol__state === null) (this.__zone_symbol__value as Array<() => void>).push(run);
          else queueMicrotask(run);
        });
      }
    }
    return ZoneAwarePromise;
  }

  class FakeElement {
    isConnected = true;
    disabled = false;
    getClientRects() {
      return [{ width: 100, height: 24 }];
    }
  }
  class FakeInput extends FakeElement {
    type: string;
    constructor(type: string) {
      super();
      this.type = type;
    }
  }
  class FakeButton extends FakeElement {}
  class FakeAnchor extends FakeElement {}

  const runProbe = (readyAfterTicks: number | null) => {
    const ZoneAwarePromise = createZoneAwarePromise();
    assert.equal(types.isPromise(new ZoneAwarePromise(() => {})), false);

    let now = 0;
    let rendered = false;
    let disconnected = false;
    let intervalCleared = false;
    let timeoutCleared = false;
    let intervalCallback: (() => void) | null = null;
    let timeoutCallback: (() => void) | null = null;

    const username = new FakeInput("text");
    const password = new FakeInput("password");
    const submit = new FakeButton();
    const sandbox = {
      Promise: ZoneAwarePromise,
      Element: FakeElement,
      HTMLInputElement: FakeInput,
      HTMLButtonElement: FakeButton,
      HTMLAnchorElement: FakeAnchor,
      CSS: { escape: (value: string) => value },
      getComputedStyle: () => ({ display: "block", visibility: "visible" }),
      performance: { now: () => now },
      MutationObserver: class {
        observe() {}
        disconnect() {
          disconnected = true;
        }
      },
      document: {
        readyState: "complete",
        documentElement: {},
        getElementsByName: (name: string) => (rendered && name === "username" ? [username] : []),
        querySelector: (query: string) => {
          if (!rendered) return null;
          if (query === '[type="password"]') return password;
          if (query === "button.login-button") return submit;
          return null;
        }
      },
      setInterval: (fn: () => void) => {
        intervalCallback = fn;
        return 1;
      },
      clearInterval: () => {
        intervalCleared = true;
        intervalCallback = null;
      },
      setTimeout: (fn: () => void) => {
        timeoutCallback = fn;
        return 2;
      },
      clearTimeout: () => {
        timeoutCleared = true;
        timeoutCallback = null;
      }
    };

    const probe = runInNewContext(script, sandbox);
    assert.equal(types.isPromise(probe), true, "Electron requires a native V8 Promise to await executeJavaScript");

    if (readyAfterTicks !== null) {
      for (let tick = 1; tick <= readyAfterTicks; tick++) {
        now += 50;
        if (tick === readyAfterTicks) rendered = true;
        intervalCallback?.();
      }
      for (let step = 0; step < 6; step++) {
        now += 50;
        intervalCallback?.();
      }
    } else {
      timeoutCallback?.();
    }

    return probe.then((result: unknown) => ({ result, disconnected, intervalCleared, timeoutCleared }));
  };

  assert.deepEqual(await runProbe(3), {
    result: true,
    disconnected: true,
    intervalCleared: true,
    timeoutCleared: true
  });
  assert.deepEqual(await runProbe(null), {
    result: false,
    disconnected: true,
    intervalCleared: true,
    timeoutCleared: true
  });
});

test("autofill rejects non-boolean probe results instead of releasing credentials prematurely", async () => {
  const { api, managed, webContents, release } = await setupAutofill();
  webContents.executeJavaScript.mock.mockImplementation(async (code: string) => {
    if (code === "success") return false;
    if (code === "probe") return { __zone_symbol__state: null, __zone_symbol__value: [] };
    return true;
  });
  await api.tryWebProxyAutofill(managed);
  assert.equal(release.mock.callCount(), 0);
  assert.equal(managed.autofillFailure, "WebProxy.LoginElementsTimeout");
  assert.equal(managed.autofillPending, false);
});

test("skips login-success detection when no selector is configured", () => {
  assert.equal(runInNewContext(buildLoginSuccessProbeScript("")), false);
});

test("supports empty control responses returned through the Web Proxy", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(204);
    response.end();
  });
  const port = await listen(server);
  try {
    const response = await requestWebProxyControl(
      `http://127.0.0.1:${port}`,
      "/_jumpserver/web-recordings/session-id",
      { method: "DELETE" }
    );
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
  } finally {
    await close(server);
  }
});

test("filters similar recording frames while retaining meaningful changes", () => {
  const previous = Buffer.alloc(160 * 90, 128);
  const tinyChange = Buffer.from(previous);
  tinyChange.fill(255, 0, 30);
  const meaningfulChange = Buffer.from(previous);
  meaningfulChange.fill(255, 0, 120);
  assert.equal(signaturesDiffer(previous, previous), false);
  assert.equal(signaturesDiffer(previous, tinyChange), false);
  assert.equal(signaturesDiffer(previous, meaningfulChange), true);
});

test("imports replay archives into scoped, decompressed offline entries", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "jms-electron-offline-"));
  const storageRoot = path.join(temporaryRoot, "storage");
  const archivePath = path.join(temporaryRoot, "session.replay.tar");
  const pack = createTarPack();
  const chunks = [];
  pack.on("data", (chunk) => chunks.push(chunk));
  const packed = new Promise((resolve, reject) => {
    pack.on("end", resolve);
    pack.on("error", reject);
  });
  pack.entry(
    { name: "metadata/session.replay.json" },
    JSON.stringify({
      id: "session-id",
      user: "operator",
      files: [
        { name: "session.0.part.gz", start: 100, end: 200, duration: 100 },
        { name: "session.1.part.gz", start: 200, end: 400, duration: 200 }
      ]
    })
  );
  pack.entry({ name: "metadata/session.replay.sig" }, "header.payload.signature");
  pack.entry({ name: "metadata/session.index.v1.json" }, "{}");
  pack.entry({ name: "nested/session.1.part.gz" }, gzipSync("second-frame"));
  pack.entry({ name: "nested/session.0.part.gz" }, gzipSync("first-frame"));
  pack.finalize();
  await packed;
  await writeFile(archivePath, Buffer.concat(chunks));

  try {
    const store = new OfflineRecordingStore(storageRoot);
    await store.initialize();
    const manifest = await store.importRecording(archivePath);
    assert.equal(manifest.label, "session");
    assert.equal(manifest.metadata.source_id, "session-id");
    assert.equal(manifest.replayManifest.name, "session.replay.json");
    assert.equal(JSON.parse(new TextDecoder().decode(manifest.replayManifest.bytes)).files.length, 2);
    assert.equal(new TextDecoder().decode(manifest.replaySignature.bytes), "header.payload.signature");
    const oversized = path.join(temporaryRoot, "session.replay.sig");
    await writeFile(oversized, Buffer.alloc(16 * 1024 + 1));
    assert.equal((await store.importRecording(oversized)).replaySignature.bytes.byteLength, 0);
    assert.equal(manifest.entries.length, 2);
    assert.equal(manifest.entries[0].source_size, gzipSync("first-frame").length);
    assert.equal(manifest.entries[0].source_sha256, createHash("sha256").update(gzipSync("first-frame")).digest("hex"));
    assert.deepEqual(
      manifest.entries.map((entry) => [entry.source_name, entry.part_index, entry.part_total, entry.start_ms]),
      [
        ["session.0.part.gz", 0, 2, 100],
        ["session.1.part.gz", 1, 2, 200]
      ]
    );
    const firstPath = await store.resolveEntry(manifest.recording_id, manifest.entries[0].entry_id);
    assert.equal(await readFile(firstPath, "utf8"), "first-frame");
    await assert.rejects(() => store.resolveEntry("../escape", "entry-00000000"));
    await store.removeRecording(manifest.recording_id);
    await assert.rejects(() => store.resolveEntry(manifest.recording_id, manifest.entries[0].entry_id));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("interactive verification replaces both automatic login deadlines without exposing the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { api, managed, webContents } = await setupAutofill();
  managed.credentialSession.selectors = { success: "id=success", interactive: "id=mfa", submit: "id=submit" };
  api.startWebProxyAutofillWait(managed);
  await api.tryWebProxyAutofill(managed);
  const interaction = managed.interaction;
  managed.verificationReady();
  t.mock.timers.tick(60_000);
  assert.equal(managed.autofillPending, true);
  assert.equal(managed.interactiveStarted, true);
  assert.equal(managed.autofillVisibilityBlocked, true);
  assert.equal(webContents.stop.mock.callCount(), 0);
  assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], true);
  // A frame or a failed OTP must not continually extend the human deadline.
  managed.verificationReady();
  t.mock.timers.tick(120_000);
  assert.equal(managed.autofillPending, false);
  assert.match(managed.autofillFailure, /WebProxy.ManualVerificationTimeout/);
  assert.equal(interaction.dispose.mock.callCount(), 1);
  assert.equal(managed.autofillVisibilityBlocked, true);
});

test("interactive verification is torn down before the final successful session is exposed", async () => {
  const { api, managed, webContents } = await setupAutofill();
  managed.credentialSession.selectors = { success: "id=success", interactive: "id=mfa", submit: "id=submit" };
  await api.tryWebProxyAutofill(managed);
  await Promise.resolve();
  const interaction = managed.interaction;
  managed.verificationReady();
  const teardown = deferred<boolean>();
  interaction.complete.mock.mockImplementation(() => teardown.promise);
  webContents.executeJavaScript.mock.mockImplementation(async () => true);
  const checked = api.checkWebProxyLoginSuccess(managed);
  await Promise.resolve();
  assert.equal(managed.autofillPending, true);
  assert.equal(managed.autofillVisibilityBlocked, true);
  teardown.resolve(true);
  await checked;
  assert.equal(interaction.complete.mock.callCount(), 1);
  assert.equal(managed.autofillPending, false);
  assert.equal(managed.interactiveStarted, false);
  assert.equal(managed.interaction, null);
  assert.equal(managed.autofillVisibilityBlocked, false);
  assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], false);
});

for (const success of ["", "id=success"]) {
  test(`optional verification allows a normal login without any verification frame (success selector: ${success || "empty"})`, async () => {
    const { api, managed, events, webContents, release } = await setupAutofill();
    managed.credentialSession.selectors = { success, interactive: "id=mfa", submit: "id=submit" };
    await api.tryWebProxyAutofill(managed);
    const interaction = managed.interaction;
    // Drain the initial asynchronous page probe before simulating submission.
    await Promise.resolve();
    interaction.advanceLogin.mock.mockImplementation(async () => "submitted");
    await api.checkWebProxyLoginSuccess(managed);
    assert.equal(managed.interactiveStarted, undefined);
    assert.ok(events.some(({ state }) => state.status === "submitted"));
    assert.equal(managed.autofillPending, true);
    interaction.advanceLogin.mock.mockImplementation(async () => "complete");
    if (success) webContents.executeJavaScript.mock.mockImplementation(async () => true);
    await api.checkWebProxyLoginSuccess(managed);
    assert.equal(managed.autofillPending, false);
    assert.equal(managed.autofillFailure, "");
    assert.equal(interaction.complete.mock.calls[0].arguments[0], success ? undefined : true);
    assert.equal(release.mock.callCount(), 1);
  });

  test(`verification appearing after submission pauses the same login (success selector: ${success || "empty"})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const { api, managed, release } = await setupAutofill();
    managed.credentialSession.selectors = { success, interactive: "id=mfa", submit: "id=submit" };
    await api.tryWebProxyAutofill(managed);
    await Promise.resolve();
    const interaction = managed.interaction;
    interaction.advanceLogin.mock.mockImplementation(async () => "submitted");
    await api.checkWebProxyLoginSuccess(managed);
    managed.verificationReady();
    t.mock.timers.tick(20_000);
    assert.equal(managed.autofillPending, true);
    assert.equal(managed.interactiveStarted, true);
    assert.equal(interaction.complete.mock.callCount(), 0);
    assert.equal(release.mock.callCount(), 1);
    assert.equal(await api.completeWebProxyVerification(managed), true);
    assert.equal(interaction.submit.mock.callCount(), 1);
    api.finishWebProxyAutofill(managed, "error", "test ended");
  });

  test(`verification submits before continuing the session (success selector: ${success || "empty"})`, async () => {
    const { api, managed, events, webContents } = await setupAutofill();
    managed.credentialSession.selectors = { success, interactive: "id=mfa", submit: "id=submit" };
    await api.tryWebProxyAutofill(managed);
    const interaction = managed.interaction;
    assert.equal(await api.completeWebProxyVerification(managed), false);
    managed.verificationReady();
    assert.equal(events.at(-1).state.interactiveCanComplete, true);
    await api.checkWebProxyLoginSuccess(managed);
    assert.equal(managed.autofillPending, true);
    interaction.submit.mock.mockImplementation(async () => false);
    assert.equal(await api.completeWebProxyVerification(managed), false);
    assert.ok(!events.some(({ state }) => state.status === "submitted"));
    assert.equal(interaction.complete.mock.callCount(), 0);
    assert.equal(managed.autofillVisibilityBlocked, true);
    interaction.submit.mock.mockImplementation(async () => true);
    if (success) {
      assert.equal(await api.completeWebProxyVerification(managed), true);
      assert.equal(events.at(-1).state.status, "submitted");
      assert.equal(managed.autofillPending, true);
      assert.equal(interaction.complete.mock.callCount(), 0);
      // A failed verification can be edited and submitted again without refilling.
      assert.equal(await api.completeWebProxyVerification(managed), true);
      assert.equal(managed.autofillVisibilityBlocked, true);
      webContents.executeJavaScript.mock.mockImplementation(async () => true);
      await api.checkWebProxyLoginSuccess(managed);
      assert.equal(managed.autofillPending, false);
      assert.equal(interaction.complete.mock.callCount(), 1);
      return;
    }
    interaction.complete.mock.mockImplementation(async () => false);
    assert.equal(await api.completeWebProxyVerification(managed), false);
    assert.equal(managed.autofillVisibilityBlocked, true);
    const cleared = deferred<boolean>();
    interaction.complete.mock.mockImplementation(() => cleared.promise);
    const completed = api.completeWebProxyVerification(managed);
    assert.equal(managed.autofillPending, true);
    assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], true);
    cleared.resolve(true);
    assert.equal(await completed, true);
    assert.equal(managed.autofillPending, false);
    assert.equal(managed.autofillVisibilityBlocked, false);
    assert.equal(managed.recording.setPaused.mock.calls.at(-1).arguments[1], false);
    assert.equal(events.at(-1).state.interactiveCanComplete, false);
    assert.ok(events.some(({ state }) => state.status === "submitted"));
  });

  test(`late manual completion does not unlock a timed-out page (success selector: ${success || "empty"})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const { api, managed } = await setupAutofill();
    managed.credentialSession.selectors = { success, interactive: "id=mfa", submit: "id=submit" };
    await api.tryWebProxyAutofill(managed);
    managed.verificationReady();
    const cleared = deferred<boolean>();
    managed.interaction.submit.mock.mockImplementation(() => cleared.promise);
    const completed = api.completeWebProxyVerification(managed);
    t.mock.timers.tick(180_000);
    cleared.resolve(true);
    assert.equal(await completed, false);
    assert.equal(managed.autofillVisibilityBlocked, true);
    assert.match(managed.autofillFailure, /WebProxy.ManualVerificationTimeout/);
  });
}

test("concurrent completion paths both wait for the input guard to be removed", async () => {
  const teardown = deferred<void>();
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: mock.fn(() => teardown.promise)
  };
  const interaction = new WebProxyInteraction(
    contents,
    {},
    "https://example.test",
    () => false,
    () => {},
    () => {}
  );
  const first = interaction.dispose();
  const second = interaction.dispose();
  assert.equal(first, second);
  let completed = false;
  void second.then(() => {
    completed = true;
  });
  await Promise.resolve();
  assert.equal(completed, false);
  assert.equal(contents.executeJavaScriptInIsolatedWorld.mock.callCount(), 1);
  teardown.resolve();
  await Promise.all([first, second]);
  assert.equal(completed, true);
});

test("upstream control failures expose only the operation and HTTP status", async (t) => {
  const privateText = "private-response-body-and-host";
  let status = 502;
  let body = privateText;
  t.mock.method(http, "request", (_options, respond) => {
    const request = new EventEmitter();
    return Object.assign(request, {
      end() {
        if (!status) {
          request.emit("error", Object.assign(new Error(privateText), { rawPacket: Buffer.from(privateText) }));
          return;
        }
        respond(
          Object.assign(Readable.from([Buffer.from(body)]), {
            statusCode: status,
            statusMessage: privateText,
            headers: {}
          })
        );
      }
    });
  });
  const proxy = "http://proxy.test";
  const target = "https://asset.test";
  const auth = { username: "session", password: "test-ticket" };
  const create = () => createCredentialSession(proxy, target, "id", "test-token", "", "", auth.password);
  const release = () =>
    releaseCredentials(
      {
        credentialOrigins: [target],
        id: "id",
        endpoint: new URL("/_jumpserver/web-sessions/", proxy),
        accessToken: "test-token"
      },
      target
    );
  const recording = () =>
    WebProxyRecording.start({
      label: "web-proxy-test",
      sessionId: "id",
      targetUrl: target,
      proxyUrl: proxy,
      proxyAuth: auth,
      width: 16,
      height: 16,
      capture: async () => ({ jpeg: Buffer.from([0]), signature: Buffer.from([1]) }),
      emit: mock.fn()
    });
  const expectFailure = async (promise: Promise<unknown>, message: string) => {
    await assert.rejects(
      promise,
      (error) =>
        error instanceof WebProxyError &&
        error.message === message &&
        !error.cause &&
        !Object.hasOwn(error, "rawPacket")
    );
  };
  for (const [operation, action] of [
    [create, "创建 Web 代填会话失败"],
    [release, "领取 Web 凭据失败"],
    [() => closeWebProxySession(proxy, "id", auth), "关闭 Web 代理会话失败"],
    [() => heartbeatWebProxySession(proxy, "id", auth), "WebProxy.SessionHeartbeatFailed"],
    [recording, "WebProxy.KokoRecordingStartFailed"]
  ] as const) {
    status = 502;
    await expectFailure(operation(), `${action}: HTTP 502`);
    status = 0;
    await expectFailure(operation(), action);
  }
  status = 200;
  await expectFailure(create(), "解析 Web 代填会话失败: HTTP 200");
  await expectFailure(release(), "解析 Web 凭据失败: HTTP 200");
  await expectFailure(recording(), "WebProxy.KokoRecordingStartFailed: HTTP 200");
  body = JSON.stringify({ target_url: privateText });
  await expectFailure(create(), "Website origin 无效");
  body = JSON.stringify({ id: "test-recording" });
  const active = await recording();
  try {
    active.setPaused("inactive", true, "WebProxy.AwaitingWindow");
    body = privateText;
    await expectFailure(active.captureOnce(true), "WebProxy.RecordingFrameResponseInvalid: HTTP 200");
    body = JSON.stringify({ frame_count: 1 });
    await active.captureOnce(true);
    body = JSON.stringify({ frame_count: 1, path: privateText });
    assert.equal((await active.finish()).path, "");
  } finally {
    active.dispose();
  }
  status = 407;
  await closeWebProxySession(proxy, "id", auth);
  assert.equal(basicAutofillError(new Error(privateText)).message, "WebProxy.AutofillLoginFailed");
});
