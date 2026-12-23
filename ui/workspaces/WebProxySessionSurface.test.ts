import ts from "typescript";
import { expect, it, vi } from "vitest";
import { computed, effectScope, nextTick, reactive, ref, toRaw, watch } from "vue";
import * as Vue from "vue";
import { createI18n } from "vue-i18n";
import { compileScript, parse } from "vue/compiler-sfc";
import { formatWebProxyMessage, webProxyIpcErrorCode, webProxyMessages } from "../../packages/web-proxy/src/i18n";
import source from "../../packages/web-proxy/src/WebProxySurface.vue?raw";
import aiPanelSource from "../components/RightPanel/AiOverlayPanel.vue?raw";
import workspaceSource from "./WebProxySessionSurface.vue?raw";

function setupSurface(safeMode = false, observe = false, dom?: Document) {
  const desktopWebProxy = {
    create: vi.fn(async (request: Record<string, unknown>) => structuredClone(request)),
    onState: vi.fn(async () => vi.fn()),
    onAutofillState: vi.fn(async () => vi.fn()),
    onInteraction: vi.fn(async () => vi.fn()),
    onRecordingState: vi.fn(async () => vi.fn()),
    startRecording: vi.fn(async () => {}),
    completeVerification: vi.fn(async () => true),
    interactionInput: vi.fn(async () => true),
    setActive: vi.fn(async () => {}),
    setBounds: vi.fn(async () => {}),
    setColorScheme: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    selectPage: vi.fn(async () => {}),
    closePage: vi.fn(async () => {}),
    navigate: vi.fn(),
    history: vi.fn(),
    reload: vi.fn()
  };
  const markSessionConnected = vi.fn();
  const emit = vi.fn((name) => {
    if (name === "connected") markSessionConnected("tab");
  });
  const closeSession = vi.fn(async () => true);
  const props = reactive({
    request: {
      recordingEnabled: undefined as boolean | undefined,
      recordingSupported: undefined as boolean | undefined,
      safeMode,
      targetUrl: "https://asset.test/login",
      proxyUrl: "http://127.0.0.1:5001",
      tokenId: "test-token",
      tokenValue: "test-value",
      allowedUrls: [] as string[] | undefined
    },
    bridge: desktopWebProxy,
    active: true,
    supported: true,
    browsable: false,
    colorScheme: "light" as "light" | "dark"
  });
  // Execute the component's setup without mounting its native Electron view.
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1]!;
  const { outputText } = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const onMounted = vi.fn();
  const onBeforeUnmount = vi.fn();
  const scope = {
    exports: {},
    require: () => ({
      formatWebProxyMessage,
      webProxyIpcErrorCode,
      webProxyMessages,
      useI18n: () =>
        createI18n<Record<string, never>, "en" | "fr" | "zh", false>({
          legacy: false,
          locale: "zh",
          messages: webProxyMessages
        }).global,
      ref,
      computed,
      toRaw,
      watch: observe ? watch : vi.fn(),
      onMounted,
      onBeforeUnmount,
      nextTick: async (fn?: () => void) => fn?.()
    }),
    ref,
    computed,
    watch: vi.fn(),
    onMounted: vi.fn(),
    onBeforeUnmount: vi.fn(),
    defineExpose: vi.fn(),
    defineProps: () => props,
    defineEmits: () => emit,
    useWorkspaceTabs: () => ({ activeTabId: ref("tab"), tabs: ref([]), markSessionConnected, closeSession }),
    usePlatform: () => ({}),
    registerWorkspaceSessionCloseGuard: vi.fn(),
    document: dom ?? {
      visibilityState: "visible",
      querySelector: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    },
    MutationObserver: dom
      ? MutationObserver
      : class {
          observe() {}
          disconnect() {}
        },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
    requestAnimationFrame: vi.fn()
  };
  const effects = effectScope();
  const surface = effects.run(() =>
    new Function(
      ...Object.keys(scope),
      `${outputText}\nreturn { statusSummary, contentStatusMessage, recordingStatus, interactivePending, interactiveCanComplete, verificationCollapsed, collapseVerification, resumeVerification, verificationCompletionError, completeVerification, verificationFrame, verificationRenderedRevision, verificationCursor, verificationWaitingMessage, autofillStatus, verificationInputRef, verificationPointer, verificationText, startRecording, closeView, syncView, viewCreated, contentRef, viewLabel, handleState, preview, error, navigationError, navigationDisabled, safeMode, addressValue, navigate, history, reload, pageAction, reconnect };`
    )(...Object.values(scope))
  );
  surface.viewCreated.value = true;
  surface.contentRef.value = {
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 100, width: 100, height: 100 })
  };
  return {
    surface,
    desktopWebProxy,
    emit,
    markSessionConnected,
    closeSession,
    props,
    mount: () => onMounted.mock.calls[0]![0](),
    stop: () => {
      onBeforeUnmount.mock.calls[0]![0]();
      effects.stop();
    }
  };
}

it.skipIf(typeof document === "undefined")(
  "backgrounds the native website for AI and menus, restoring only the active tab",
  async () => {
    const { surface, desktopWebProxy, props, mount, stop } = setupSurface(false, true, document);
    const host = document.createElement("div");
    document.body.append(host);
    try {
      await mount();
      expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true);
      // Use the actual AI host markup so losing its overlay marker regresses this check.
      host.innerHTML = `${aiPanelSource.match(/<div\s+id="workspace-ai-overlay"[^>]*>/)![0]}</div>`;
      await vi.waitFor(() => expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, false));

      host.insertAdjacentHTML("beforeend", '<div role="menu" data-state="open"></div>');
      host.firstElementChild!.remove();
      await nextTick();
      expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, false);
      host.replaceChildren();
      await vi.waitFor(() => expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true));

      props.active = false;
      await nextTick();
      expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, false);
      host.innerHTML = "<div data-native-view-overlay></div>";
      await nextTick();
      host.replaceChildren();
      await nextTick();
      expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, false);
      props.active = true;
      await vi.waitFor(() => expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true));
      expect(desktopWebProxy.create).toHaveBeenCalledOnce();
      expect(desktopWebProxy.close).not.toHaveBeenCalled();
    } finally {
      stop();
      host.remove();
    }
  }
);

it.each([undefined, [], ["https://sso.test", "https://asset.test:8443"]].map((allowedUrls) => ({ allowedUrls })))(
  "creates a view from reactive session data with allowed URLs $allowedUrls",
  async ({ allowedUrls }) => {
    const { surface, desktopWebProxy, props, mount, stop } = setupSurface();
    props.request.allowedUrls = allowedUrls;
    surface.viewCreated.value = false;
    try {
      await mount();
      expect(surface.error.value).toBe("");
      expect(surface.viewCreated.value).toBe(true);
      expect(desktopWebProxy.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          targetUrl: props.request.targetUrl,
          tokenId: "test-token",
          tokenValue: "test-value",
          safeMode: false,
          allowedUrls
        })
      );
      const created = await desktopWebProxy.create.mock.results[0]!.value;
      expect(created.allowedUrls).toEqual(allowedUrls);
      expect(desktopWebProxy.startRecording).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  }
);

it("syncs the latest theme after pending creation, including inactive views, and stops on close", async () => {
  const { surface, desktopWebProxy, props, stop } = setupSurface(false, true);
  try {
    surface.viewCreated.value = false;
    props.colorScheme = "dark";
    await nextTick();
    expect(desktopWebProxy.setColorScheme).not.toHaveBeenCalled();
    surface.viewCreated.value = true;
    await nextTick();
    expect(desktopWebProxy.setColorScheme).toHaveBeenLastCalledWith(surface.viewLabel, "dark");
    props.active = false;
    props.colorScheme = "light";
    await nextTick();
    expect(desktopWebProxy.setColorScheme).toHaveBeenLastCalledWith(surface.viewLabel, "light");
    await surface.closeView();
    props.colorScheme = "dark";
    await nextTick();
    expect(desktopWebProxy.setColorScheme).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it.each([true, false])(
  "keeps the address read-only with safe mode %s while allowing history and reload",
  async (safeMode) => {
    const { surface, desktopWebProxy } = setupSurface(safeMode);
    surface.handleState({
      label: surface.viewLabel,
      url: "https://example.test/dashboard",
      loading: false,
      error: "",
      autofillPending: false,
      autofillStartedAt: Date.now()
    });
    expect(surface.safeMode.value).toBe(safeMode);
    expect(source).toContain(':readonly="!props.browsable"');
    expect(desktopWebProxy.navigate).not.toHaveBeenCalled();
    surface.history("back");
    surface.history("forward");
    surface.reload();
    expect(desktopWebProxy.history.mock.calls).toEqual([
      [surface.viewLabel, "back"],
      [surface.viewLabel, "forward"]
    ]);
    expect(desktopWebProxy.reload).toHaveBeenCalledExactlyOnceWith(surface.viewLabel);
  }
);

it("shows the full managed address and follows login redirects", async () => {
  const { surface, props, desktopWebProxy, mount, stop } = setupSurface();
  const targetUrl = "https://asset.test:8443/private/path?ticket=private#fragment";
  const redirect = "https://sso.test/return?code=private#callback";
  props.request.targetUrl = targetUrl;
  try {
    await mount();
    expect(desktopWebProxy.create).toHaveBeenCalledWith(expect.objectContaining({ targetUrl }));
    expect(surface.addressValue.value).toBe(targetUrl);
    surface.handleState({ label: surface.viewLabel, url: redirect });
    expect(surface.addressValue.value).toBe(redirect);
  } finally {
    stop();
  }
});

it("allows normalized HTTP navigation only in standalone browser mode", async () => {
  const { surface, desktopWebProxy, props } = setupSurface();
  surface.handleState({
    label: surface.viewLabel,
    url: "https://www.jumpserver.org/",
    loading: false,
    error: "",
    autofillPending: false,
    autofillStartedAt: Date.now()
  });
  surface.addressValue.value = "docs.jumpserver.org/guide";
  await surface.navigate();
  expect(desktopWebProxy.navigate).not.toHaveBeenCalled();

  props.browsable = true;
  await surface.navigate();
  expect(desktopWebProxy.navigate).toHaveBeenCalledExactlyOnceWith(
    surface.viewLabel,
    "https://docs.jumpserver.org/guide"
  );
  for (const value of ["", "file:///tmp", "https://user:secret@example.test/"]) {
    surface.addressValue.value = value;
    await surface.navigate();
  }
  expect(desktopWebProxy.navigate).toHaveBeenCalledTimes(1);
  expect(surface.navigationError.value).toBe("WebProxy.InvalidAddress");
});

it("disconnects the website when recording startup ultimately fails", async () => {
  const { surface, desktopWebProxy, emit, stop } = setupSurface(false, true);
  desktopWebProxy.startRecording.mockRejectedValue(new Error("AbortError: Timeout starting video source"));
  try {
    await surface.startRecording();
    await nextTick();
    expect(desktopWebProxy.close).toHaveBeenCalledExactlyOnceWith(surface.viewLabel);
    expect(surface.error.value).toBe("WebProxy.RecordingStartFailedReconnect");
    expect(emit).toHaveBeenCalledWith("fatal", webProxyMessages.zh.WebProxy.RecordingStartFailedReconnect);
  } finally {
    stop();
  }
});

it("shares recording finalization across concurrent closes and stops view updates immediately", async () => {
  const { surface, desktopWebProxy } = setupSurface();
  const finish = Promise.withResolvers<void>();
  desktopWebProxy.close.mockReturnValue(finish.promise);

  const closed = vi.fn();
  const first = surface.closeView();
  const second = surface.closeView().then(closed);
  await surface.syncView();

  expect(closed).not.toHaveBeenCalled();
  expect(desktopWebProxy.close).toHaveBeenCalledTimes(1);
  expect(desktopWebProxy.setActive.mock.calls).toEqual([[expect.any(String), false]]);
  expect(desktopWebProxy.setBounds).not.toHaveBeenCalled();

  finish.resolve();
  await expect(first).resolves.toBe(true);
  await second;
  expect(closed).toHaveBeenCalledWith(true);
  await surface.closeView();
  expect(desktopWebProxy.close).toHaveBeenCalledTimes(1);
});

it("keeps the current page usable after a blocked navigation", async () => {
  const { surface, desktopWebProxy } = setupSurface();
  surface.handleState({
    label: surface.viewLabel,
    initialPageReady: true,
    url: "https://asset.test/dashboard",
    error: "",
    loading: false,
    autofillPending: false,
    navigationError: "页面地址不在此资产的访问白名单中"
  });
  expect(surface.error.value).toBe("");
  expect(surface.navigationDisabled.value).toBe(false);
  await surface.syncView();
  expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true);
});

it("shows progress while the proxy and first asset page load, keeping the view active", async () => {
  const { surface, desktopWebProxy, emit } = setupSurface();
  const state = { label: surface.viewLabel, loading: false, initialPageReady: false, error: "", autofillPending: true };
  surface.handleState(state);
  expect(surface.contentStatusMessage.value).toBe("WebProxy.EstablishingSecureLogin");
  await surface.syncView();
  expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true);
  surface.handleState({ ...state, autofillPending: false });
  expect(surface.contentStatusMessage.value).toBe("WebProxy.Loading");
  expect(surface.statusSummary.value).toContain("正在连接");
  expect(emit).not.toHaveBeenCalled();
  surface.handleState({ ...state, autofillPending: false, initialPageReady: true });
  expect(surface.contentStatusMessage.value).toBe("");
  expect(surface.statusSummary.value).toContain("已通过代理连接");
  expect(emit).toHaveBeenCalledExactlyOnceWith("connected");
  surface.handleState({ ...state, autofillPending: false, initialPageReady: true, loading: true });
  expect(surface.contentStatusMessage.value).toBe("");
});

it("lets standalone users enter another address or reload after the first page fails", async () => {
  const { surface, desktopWebProxy, props, emit } = setupSurface();
  props.browsable = true;
  surface.handleState({
    label: surface.viewLabel,
    initialPageReady: false,
    loading: false,
    error: "",
    autofillPending: false,
    navigationError: "WebProxy.PageLoadFailed: ERR_NAME_NOT_RESOLVED"
  });
  expect(surface.contentStatusMessage.value).toBe("");
  expect(surface.statusSummary.value).toBe("连接异常");
  expect(surface.navigationDisabled.value).toBe(false);
  surface.reload();
  expect(desktopWebProxy.reload).toHaveBeenCalledWith(surface.viewLabel);
  surface.addressValue.value = "https://another.test";
  await surface.navigate();
  expect(desktopWebProxy.navigate).toHaveBeenCalledWith(surface.viewLabel, "https://another.test/");
  expect(surface.contentStatusMessage.value).toBe("WebProxy.Loading");
  expect(emit).not.toHaveBeenCalled();
});

it("keeps a safe preview through timeout and only marks the session connected after autofill finishes", async () => {
  const { surface, desktopWebProxy, markSessionConnected } = setupSurface();
  const state = {
    label: surface.viewLabel,
    url: "https://example.test",
    initialPageReady: true,
    loading: false,
    error: "",
    autofillPending: true,
    autofillStartedAt: Date.now()
  };
  surface.handleState({ ...state, autofillPreviewFrozen: true, preview: "data:image/jpeg;base64,safe" });
  expect(surface.preview.value).toContain("safe");
  expect(surface.contentStatusMessage.value).toBe("WebProxy.EstablishingSecureLogin");
  expect(surface.navigationDisabled.value).toBe(true);
  surface.history("back");
  surface.reload();
  expect(desktopWebProxy.navigate).not.toHaveBeenCalled();
  expect(desktopWebProxy.history).not.toHaveBeenCalled();
  expect(desktopWebProxy.reload).not.toHaveBeenCalled();
  expect(markSessionConnected).not.toHaveBeenCalled();

  surface.handleState({ ...state, autofillPending: false, error: "timeout" });
  await surface.syncView();
  expect(surface.preview.value).toContain("safe");
  expect(surface.contentStatusMessage.value).toBe("timeout");
  expect(markSessionConnected).not.toHaveBeenCalled();
  expect(desktopWebProxy.setBounds).not.toHaveBeenCalled();
  await surface.pageAction(1);
  await surface.pageAction(1, true);
  expect(desktopWebProxy.selectPage).not.toHaveBeenCalled();
  expect(desktopWebProxy.closePage).not.toHaveBeenCalled();

  surface.handleState({ ...state, autofillPending: false });
  expect(surface.preview.value).toBe("");
  expect(surface.navigationDisabled.value).toBe(false);
  expect(markSessionConnected).toHaveBeenCalledWith("tab");
});

it.each([
  ["WebProxy.LoginElementsTimeout", webProxyMessages.zh.WebProxy.LoginElementsTimeout],
  ["ERR_PROXY_CONNECTION_FAILED", "ERR_PROXY_CONNECTION_FAILED"]
])("reports connection failure %s to the host and ignores other views", async (message, formatted) => {
  const { surface, emit, markSessionConnected, stop } = setupSurface(false, true);
  try {
    const state = { loading: false, error: message, autofillPending: false };
    surface.handleState({ ...state, label: "another-view" });
    await nextTick();
    expect(emit).not.toHaveBeenCalled();

    surface.handleState({ ...state, label: surface.viewLabel });
    await nextTick();
    expect(emit).toHaveBeenCalledWith("fatal", formatted);
    expect(markSessionConnected).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it.each([
  ["native failure at https://asset.test/private?ticket=test", "ConnectionFailed"],
  ["WebProxy.ViewClosed: private diagnostic", "ConnectionFailed"],
  ["Error invoking remote method 'web-proxy:invoke': Error: WebProxy.ViewClosed", "ViewClosed"]
] as const)("reports only known error codes when creating the native view", async (message, code) => {
  const { surface, desktopWebProxy, emit, mount, stop } = setupSurface(false, true);
  desktopWebProxy.create.mockRejectedValue(new Error(message));
  surface.viewCreated.value = false;
  try {
    await mount();
    await nextTick();
    expect(emit).toHaveBeenCalledWith("fatal", webProxyMessages.zh.WebProxy[code]);
    expect(surface.viewCreated.value).toBe(false);
  } finally {
    stop();
  }
});

it.skipIf(typeof document === "undefined")("forwards fatal errors to the affected workspace pane", async () => {
  const disconnected = vi.fn();
  const component = Vue.defineComponent({
    emits: ["fatal"],
    setup(_, { emit }) {
      Vue.onMounted(() => emit("fatal", "代理连接失败"));
      return () => Vue.h("div");
    }
  });
  const { descriptor } = parse(workspaceSource);
  const script = compileScript(descriptor, { id: "web-proxy-workspace-test", inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const scope = {
    ...Vue,
    useWorkspaceTabs: () => ({
      activeTabId: ref("owner"),
      tabs: ref([]),
      markSessionConnected: vi.fn(),
      markSessionDisconnected: disconnected
    }),
    usePlatform: () => ({ isMacOS: false }),
    useColorMode: () => ({ value: "dark" }),
    isDesktopRuntime: () => true,
    registerWorkspaceSessionCloseGuard: () => vi.fn()
  };
  const wrapper = new Function(
    "require",
    ...Object.keys(scope),
    `const exports = {};\n${outputText}\nreturn exports.default;`
  )(
    (name: string) =>
      name === "vue"
        ? Vue
        : name === "@jumpserver/web-proxy/surface"
          ? { __esModule: true, default: component }
          : { desktopWebProxy: {}, desktopWindow: {} },
    ...Object.values(scope)
  );
  const host = document.createElement("div");
  document.body.append(host);
  const app = Vue.createApp(wrapper, { tab: { id: "affected-pane", payload: {} } });
  try {
    app.mount(host);
    await nextTick();
    expect(disconnected).toHaveBeenCalledExactlyOnceWith("affected-pane", "代理连接失败");
  } finally {
    app.unmount();
    host.remove();
  }
});

it("finalizes the old view once before requesting a fresh connection", async () => {
  const { surface, desktopWebProxy, emit } = setupSurface();
  const finish = Promise.withResolvers<void>();
  desktopWebProxy.close.mockReturnValue(finish.promise);
  const retry = surface.reconnect();
  await surface.reconnect();
  expect(emit).not.toHaveBeenCalled();
  finish.resolve();
  await retry;
  expect(desktopWebProxy.close).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledExactlyOnceWith("reconnect");
});

it("returns by collapsing verification and resumes the same view without closing or submitting", async () => {
  const { surface, desktopWebProxy, closeSession } = setupSurface();
  surface.handleState({
    label: surface.viewLabel,
    autofillPending: true,
    interactivePending: true,
    interactiveCanComplete: true
  });
  surface.verificationFrame.value = { image: "verification", width: 100, height: 100, revision: 1 };
  surface.verificationRenderedRevision.value = 1;
  await surface.syncView();
  await surface.collapseVerification();
  expect(surface.verificationCollapsed.value).toBe(true);
  expect(surface.viewCreated.value).toBe(true);
  expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, false);
  await surface.completeVerification();
  expect(desktopWebProxy.completeVerification).not.toHaveBeenCalled();
  expect(desktopWebProxy.close).not.toHaveBeenCalled();
  expect(closeSession).not.toHaveBeenCalled();
  await surface.resumeVerification();
  expect(surface.verificationCollapsed.value).toBe(false);
  expect(desktopWebProxy.setActive).toHaveBeenLastCalledWith(surface.viewLabel, true);
  expect(surface.verificationFrame.value.image).toBe("verification");
  expect(desktopWebProxy.close).not.toHaveBeenCalled();
});

it("does not resize a closed view when an earlier activation finishes", async () => {
  const { surface, desktopWebProxy } = setupSurface();
  const activation = Promise.withResolvers<void>();
  desktopWebProxy.setActive.mockReturnValueOnce(activation.promise);

  const syncing = surface.syncView();
  await surface.closeView();
  activation.resolve();
  await syncing;

  expect(desktopWebProxy.setBounds).not.toHaveBeenCalled();
  expect(desktopWebProxy.close).toHaveBeenCalledTimes(1);
});

it("keeps navigation locked and does not mark a manual-verification session as authenticated", () => {
  const { surface, markSessionConnected } = setupSurface();
  const state = {
    label: surface.viewLabel,
    loading: false,
    error: "",
    autofillPending: true,
    interactivePending: true,
    autofillPreviewFrozen: true,
    autofillStartedAt: Date.now()
  };
  surface.handleState(state);
  expect(surface.interactivePending.value).toBe(true);
  expect(surface.contentStatusMessage.value).toBe("");
  expect(surface.navigationDisabled.value).toBe(true);
  expect(markSessionConnected).not.toHaveBeenCalled();
  surface.verificationFrame.value = { image: "verification", width: 100, height: 100, revision: 1 };
  surface.handleState({ ...state, error: "timeout" });
  expect(surface.verificationFrame.value).toBe(null);
  expect(markSessionConnected).not.toHaveBeenCalled();
});

it("maps scaled verification input and cancels an out-of-region release without clicking", () => {
  const { surface, desktopWebProxy } = setupSurface();
  surface.verificationFrame.value = { image: "verification", width: 400, height: 200, revision: 7, cursor: "text" };
  surface.verificationRenderedRevision.value = 7;
  const focus = vi.fn();
  surface.verificationInputRef.value = { focus };
  const image = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn()
  };
  const event = {
    type: "pointerdown",
    button: 0,
    isPrimary: true,
    pointerId: 1,
    currentTarget: image,
    clientX: 100,
    clientY: 100,
    preventDefault: vi.fn()
  };
  surface.verificationPointer(event, "mouseDown");
  expect(surface.verificationCursor.value).toBe("text");
  expect(desktopWebProxy.interactionInput).toHaveBeenLastCalledWith(surface.viewLabel, {
    type: "mouseDown",
    x: 0.5,
    y: 0.5,
    revision: 7
  });
  expect(focus).toHaveBeenCalled();
  surface.verificationPointer({ ...event, type: "pointerup", clientX: 220 }, "mouseUp");
  expect(surface.verificationCursor.value).toBe("default");
  expect(desktopWebProxy.interactionInput).toHaveBeenLastCalledWith(surface.viewLabel, { type: "cancel", revision: 7 });
  // A newly resized frame cannot receive input until its image has loaded.
  surface.verificationFrame.value.revision = 8;
  surface.verificationPointer(event, "mouseDown");
  expect(surface.verificationCursor.value).toBe("default");
  expect(desktopWebProxy.interactionInput).toHaveBeenCalledTimes(2);
});

it("shows login progress after submission and removes the verification panel when login ends", async () => {
  const { surface, desktopWebProxy } = setupSurface();
  const state = {
    label: surface.viewLabel,
    autofillPending: true,
    interactivePending: true,
    interactiveCanComplete: true
  };
  surface.handleState(state);
  expect(surface.verificationWaitingMessage.value).toBe("正在加载验证区域…");
  const submitted = Promise.withResolvers<boolean>();
  desktopWebProxy.completeVerification.mockReturnValueOnce(submitted.promise);
  const completing = surface.completeVerification();
  expect(surface.verificationWaitingMessage.value).toBe("正在登录…");
  surface.autofillStatus.value = "submitted";
  submitted.resolve(true);
  await completing;
  expect(surface.verificationWaitingMessage.value).toBe("正在登录…");
  // A late interactive flag must not reopen the panel after autofill has ended.
  surface.handleState({ ...state, autofillPending: false });
  expect(surface.interactivePending.value).toBe(false);
  expect(surface.interactiveCanComplete.value).toBe(false);
  expect(surface.verificationFrame.value).toBeNull();
});

it("only offers manual completion when enabled by the main process and preserves verification on failure", async () => {
  const { surface, desktopWebProxy, markSessionConnected } = setupSurface();
  await surface.completeVerification();
  expect(desktopWebProxy.completeVerification).not.toHaveBeenCalled();
  const state = {
    label: surface.viewLabel,
    initialPageReady: true,
    loading: false,
    error: "",
    autofillPending: true,
    interactivePending: true,
    interactiveCanComplete: true
  };
  surface.handleState(state);
  surface.verificationFrame.value = { image: "verification", width: 100, height: 100, revision: 1 };
  desktopWebProxy.completeVerification.mockResolvedValueOnce(false);
  await surface.completeVerification();
  expect(surface.verificationCompletionError.value).toBe("WebProxy.VerificationNotReady");
  expect(surface.error.value).toBe("");
  expect(surface.verificationFrame.value).not.toBeNull();
  await surface.completeVerification();
  expect(surface.verificationCompletionError.value).toBe("");
  expect(desktopWebProxy.close).not.toHaveBeenCalled();
  expect(markSessionConnected).not.toHaveBeenCalled();
  expect(surface.navigationDisabled.value).toBe(true);
  surface.handleState({ ...state, autofillPending: false, interactivePending: false, interactiveCanComplete: false });
  expect(markSessionConnected).toHaveBeenCalledWith("tab");
  expect(surface.verificationFrame.value).toBeNull();
  expect(desktopWebProxy.close).not.toHaveBeenCalled();
});

it.each([
  [false, false, ""],
  [false, true, "录像未启用"],
  [false, undefined, "录像未启用"],
  [true, true, "录像准备中"]
])("summarizes recording with enabled=%s and supported=%s", (enabled, supported, label) => {
  const { surface, props } = setupSurface();
  props.request.recordingEnabled = enabled as boolean;
  props.request.recordingSupported = supported as boolean | undefined;
  surface.autofillStatus.value = "unavailable";
  expect(surface.statusSummary.value).toBe(`正在连接 · 账号代填未配置${label ? ` · ${label}` : ""}`);
  if (enabled) {
    surface.recordingStatus.value = "recording";
    expect(surface.statusSummary.value).toContain("录像中");
  } else {
    props.request.proxyUrl = "";
    expect(surface.statusSummary.value).toContain("远程会话录像");
  }
});
