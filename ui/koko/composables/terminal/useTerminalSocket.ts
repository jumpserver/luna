import type { TerminalMessageHandlers } from "#koko/composables/terminal/useTerminalMessageHandler";
import type { OnlineUser, SettingConfig, ShareUserOptions } from "#koko/types/session";
import type { X11Display } from "./x11Channel";
import type { KokoZmodemSentry } from "./zmodemTypes";
import { connectorSessionKey, FORMATTER_MESSAGE_TYPE, HOST_MESSAGE_TYPE } from "@jumpserver/connectors-core";
import { useDebounceFn, useIntersectionObserver, useResizeObserver } from "@vueuse/core";
import { FitAddon } from "@xterm/addon-fit";

import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import { KOKO_MCP_FRAME_TYPES } from "#koko/composables/agent/types";
import { registerKokoTerminalAlarmContext } from "#koko/composables/terminal/terminalAlarmContext";
import {
  handleKokoLatencyPong,
  handleKokoLinuxMetricsStatus,
  handleKokoLinuxMetricsUpdate,
  LATENCY_PONG,
  METRICS_STATUS,
  METRICS_UPDATE,
  registerKokoLinuxMetricsSession,
  unregisterKokoLinuxMetricsSession
} from "#koko/composables/terminal/useLinuxMetrics";
import {
  connectKokoTerminalAiSession,
  disconnectKokoTerminalAiSession,
  handleKokoTerminalAiWireMessage,
  isKokoTerminalAiBusy,
  isKokoTerminalAiInputLocked,
  registerKokoTerminalAiSession,
  unregisterKokoTerminalAiSession
} from "#koko/composables/terminal/useTerminalAiSessions";
import { useKokoTerminalBinaryHandler } from "#koko/composables/terminal/useTerminalBinaryHandler";
import { useKokoTerminalCommandSuggestions } from "#koko/composables/terminal/useTerminalCommandSuggestions";
import { useKokoTerminalEvents } from "#koko/composables/terminal/useTerminalEvents";
import { useKokoTerminalHeartbeat } from "#koko/composables/terminal/useTerminalHeartbeat";
import { useKokoTerminalInput } from "#koko/composables/terminal/useTerminalInput";
import {
  dispatchKokoBroadcastInput,
  registerKokoBroadcastEndpoint,
  unregisterKokoBroadcastEndpoint
} from "#koko/composables/terminal/useTerminalBroadcast";
import {
  createKokoTerminalMessageHandlers,
  useKokoTerminalMessageHandler
} from "#koko/composables/terminal/useTerminalMessageHandler";
import { useKokoTerminalTransport } from "#koko/composables/terminal/useTerminalTransport";
import { useKokoZmodem } from "#koko/composables/terminal/useZmodem";
import {
  registerKokoTerminalDataSender,
  registerKokoTerminalSession,
  unregisterKokoTerminalDataSender,
  unregisterKokoTerminalSession
} from "#koko/composables/useTerminalSessionRegistry";
import { useKokoWsUrl } from "#koko/composables/wsUrl";
import { isMacTerminalPlatform } from "#koko/constants/keyboard";
import { useKokoHostAdapter } from "#koko/host";
import { useKokoConnectionStore } from "#koko/stores/connection";
import { useKokoTerminalSettingsStore } from "#koko/stores/terminalSettings";
import { getDefaultTerminalConfig } from "#koko/utils/guard";
import { watchTerminalActivity } from "#koko/utils/terminalActivity";
import { watchTerminalAlarms } from "#koko/utils/terminalAlarms";
import { watchTerminalHighlights } from "#koko/utils/terminalHighlights";
import { watchTerminalNotifications } from "#koko/utils/terminalNotifications";
import { suspendWhileHidden, watchTerminalRenderer } from "#koko/utils/terminalRenderer";
import {
  applyXtermTheme,
  appTerminalTheme,
  observeAppTerminalTheme,
  syncXtermBackground,
  terminalTheme
} from "#koko/utils/terminalTheme";
import { formatMessage, preprocessInput } from "#koko/utils/terminalUtils";
import { useMobile } from "~/composables/useMobile";
import { normalizeConnectionFailure } from "~/utils/connectionFailure";
import { createX11Channel, createX11Watch } from "./x11Channel";
import {
  createKokoStartupOutputCapture,
  describeTerminalClose,
  resolveKokoTerminalCloseMessage,
  TerminalMittEvent
} from "./protocol";

const isSocketOpen = (socket: WebSocket) => socket.readyState === WebSocket.OPEN;

const isXtermAddonDisposeError = (error: unknown) =>
  error instanceof Error && error.message.includes("Could not dispose an addon that has not been loaded");

export type KokoTerminalShortcut = "terminalSearch" | "terminalHistorySearch";

export const useKokoTerminalSocket = (matchesShortcut: (id: KokoTerminalShortcut, event: KeyboardEvent) => boolean) => {
  const matchesSearchShortcut = (event: KeyboardEvent) => matchesShortcut("terminalSearch", event);
  const isMobile = useMobile();
  let stopAlarmContext: (() => void) | undefined;
  let stopRendererWatch: (() => void) | undefined;
  let stopActivity: (() => void) | undefined;
  let stopHighlights: (() => void) | undefined;
  let stopNotifications: (() => void) | undefined;
  let alarms: ReturnType<typeof watchTerminalAlarms> | undefined;
  const toast = useToast();
  const zmodem = useKokoZmodem();
  const transport = useKokoTerminalTransport();

  const { t } = useI18n();
  const { addErrorToast } = useErrorToast();
  const { createSentry } = zmodem;
  const {
    sendHostEvent,
    emitTerminalConnect,
    emitTerminalSession,
    hostBridge,
    sendMittEvent,
    sendToHost,
    setClipboardAccess,
    canUseClipboard,
    validateClipboardText
  } = useKokoTerminalEvents();

  const containerRef = shallowRef<HTMLElement>();
  const shareId = ref("");
  const shareCode = ref("");
  const sessionId = ref("");
  const terminalId = ref("");
  const selectionText = ref("");
  const contextMenuVisible = ref(false);
  const contextMenuPosition = ref({ x: 0, y: 0 });
  const lastSendTime = ref(new Date());
  const lastReceiveTime = ref(new Date());
  const onlineUsers = ref<OnlineUser[]>([]);
  const userOptions = ref<ShareUserOptions[]>([]);
  const terminalRef = shallowRef<Terminal | null>(null);
  const connectionError = ref("");
  const sentryRef = ref<KokoZmodemSentry | null>(null);
  const socketRef = transport.socket;
  const x11 = shallowRef<X11Display | null>(null);
  let x11Paused = false;
  const featureSetting = ref<Partial<SettingConfig>>({});
  const warningInterval = ref<ReturnType<typeof setInterval> | null>(null);
  const searchAddon = shallowRef<SearchAddon | null>(null);
  const heartbeat = useKokoTerminalHeartbeat({
    socket: () => socketRef.value,
    lastReceiveTime,
    lastSendTime
  });
  const binaryHandler = useKokoTerminalBinaryHandler({
    terminalRef,
    sentryRef,
    abortActiveSession: zmodem.abortActiveSession,
    addErrorToast,
    t
  });

  const connectionStore = useKokoConnectionStore();
  const hostAdapter = useKokoHostAdapter();
  const defaultTerminalCfg = getDefaultTerminalConfig();
  const terminalSettingsStore = useKokoTerminalSettingsStore();
  const { rightClickQuickPaste, backspaceAsCtrlH, terminalInputCompatibility, terminalHibernateDelay } =
    useSettingManager();
  const sessionBackspace = ref<boolean>();
  const inputConfig = computed(() => ({
    quickPaste: rightClickQuickPaste.value ? "1" : "0",
    backspaceAsCtrlH: (sessionBackspace.value ?? backspaceAsCtrlH.value) ? "1" : "0",
    ctrlCAsCtrlZ: terminalSettingsStore.getConfig.ctrlCAsCtrlZ,
    inputCompatibility: terminalInputCompatibility.value ? "1" : "0"
  }));
  const sessionCtxRef = inject(connectorSessionKey, null);
  const clearPermissionWarning = () => {
    if (warningInterval.value !== null) clearInterval(warningInterval.value);
    warningInterval.value = null;
    toast.remove(`koko-permission-${sessionId.value || unref(sessionCtxRef)?.tabId || terminalId.value}`);
  };
  const queryTerminalThemeName = computed(() => unref(sessionCtxRef)?.terminalThemeName || "");
  const followAppTheme = computed(() => !!unref(sessionCtxRef) && !queryTerminalThemeName.value);
  let stopThemeObserver: (() => void) | null = null;
  let fitAddon: FitAddon | null = null;
  let sessionReady = false;
  let socketOpened = false;
  let serverCloseReason: string | undefined;
  const startupOutput = createKokoStartupOutputCapture();
  let disposeSocketEvents: (() => void) | undefined;
  let hasPendingContainerFit = false;
  let monitorSizeReceived = false;

  const reportInitialConnectionFailure = () => {
    if (sessionReady || connectionError.value) return;

    connectionError.value = t("koko.terminal.websocketConnectionFailed");
    const tabId = unref(sessionCtxRef)?.tabId;
    if (!tabId) return;

    hostAdapter.markSessionDisconnected(tabId, connectionError.value);
  };

  const fitToContainer = () => {
    if (monitorSizeReceived) return;
    const container = containerRef.value;
    if (!container || container.clientWidth === 0 || container.clientHeight === 0) return;
    fitAddon?.fit();
  };

  const debouncedFitToContainer = useDebounceFn(fitToContainer, 80);
  // Hidden tabs and workspace modes use display: none, which the observer reports as not intersecting.
  const containerVisible = ref(true);
  useIntersectionObserver(containerRef, (entries) => {
    containerVisible.value = entries.at(-1)?.isIntersecting ?? true;
  });
  const rendererSuspended = suspendWhileHidden(containerVisible, () => terminalHibernateDelay.value);
  const { stop: stopContainerResizeObserver } = useResizeObserver(containerRef, () => {
    if (import.meta.client && document.documentElement.dataset.rightPanelResizing === "true") {
      hasPendingContainerFit = true;
      return;
    }
    void debouncedFitToContainer();
  });

  const handleRightPanelResizeEnd = () => {
    if (!hasPendingContainerFit) return;
    hasPendingContainerFit = false;
    fitToContainer();
  };

  const openContextMenu = (event: MouseEvent) => {
    contextMenuPosition.value = { x: event.clientX, y: event.clientY };
    contextMenuVisible.value = true;
  };

  const debouncedResize = useDebounceFn(({ cols, rows }: { cols: number; rows: number }) => {
    if (unref(sessionCtxRef)?.wsQuery?.type === "monitor") return;
    if (!socketRef.value || !isSocketOpen(socketRef.value)) return;
    socketRef.value.send(
      formatMessage(terminalId.value, FORMATTER_MESSAGE_TYPE.TERMINAL_RESIZE, JSON.stringify({ cols, rows }))
    );
  }, 200);

  const terminalInputLocked = (data = "") => {
    // The socket can be open before Koko assigns this pane a terminal ID.
    if (!terminalId.value) return true;
    // The view-only X11 overlay also blocks pending pastes and external input.
    if (containerRef.value?.inert || unref(sessionCtxRef)?.wsQuery?.type === "monitor") return true;
    const paneId = unref(sessionCtxRef)?.tabId || "";
    return data !== "\x03" && Boolean(paneId && isKokoTerminalAiInputLocked(paneId));
  };
  const terminalAiBusy = () => {
    const paneId = unref(sessionCtxRef)?.tabId || "";
    return Boolean(paneId && isKokoTerminalAiBusy(paneId));
  };
  const sendSuggestionData = (data: string) => {
    const routed = dispatchKokoBroadcastInput(unref(sessionCtxRef)?.tabId || "", data);
    if (routed !== "inactive") return routed === "sent";
    const socket = socketRef.value;
    if (!socket || !isSocketOpen(socket) || terminalInputLocked() || terminalAiBusy() || zmodem.isActiveSession())
      return false;
    lastSendTime.value = new Date();
    alarms?.noteInput(data);
    socket.send(
      formatMessage(terminalId.value, FORMATTER_MESSAGE_TYPE.TERMINAL_DATA, preprocessInput(data, inputConfig.value))
    );
    sendToHost(HOST_MESSAGE_TYPE.INPUT_ACTIVE, "");
    return true;
  };
  const commandSuggestions = useKokoTerminalCommandSuggestions({
    terminal: terminalRef,
    container: containerRef,
    send: sendSuggestionData,
    sessionId: () => sessionId.value,
    isMacOS: () => isMacTerminalPlatform(),
    disabled: () =>
      terminalInputLocked() ||
      terminalAiBusy() ||
      zmodem.isActiveSession() ||
      !socketRef.value ||
      !isSocketOpen(socketRef.value)
  });
  const sendExternalTerminalData = (data: string) => {
    commandSuggestions.invalidate();
    if (!data) return false;
    const socket = socketRef.value;
    if (!socket || !isSocketOpen(socket) || terminalInputLocked(data) || zmodem.isActiveSession()) return false;
    lastSendTime.value = new Date();
    alarms?.noteInput(data);
    socket.send(formatMessage(terminalId.value, FORMATTER_MESSAGE_TYPE.TERMINAL_DATA, data));
    return true;
  };

  const input = useKokoTerminalInput({
    container: containerRef,
    terminal: terminalRef,
    socket: socketRef,
    terminalId,
    sessionId,
    selectionText,
    lastSendTime,
    fit: () => fitAddon?.fit(),
    isSocketOpen,
    isZmodemActive: zmodem.isActiveSession,
    abortZmodem: zmodem.abortActiveSession,
    onContextMenu: openContextMenu,
    getTerminalConfig: () => inputConfig.value,
    onResize: debouncedResize,
    inputLocked: terminalInputLocked,
    sendHostEvent,
    sendToHost,
    sendMittEvent,
    validateClipboardText,
    matchesSearchShortcut,
    onData: (data) => {
      alarms?.noteInput(data);
      commandSuggestions.handleData(data);
    },
    onExternalData: commandSuggestions.invalidate,
    onKeyEvent: (event) => {
      if (!matchesShortcut("terminalHistorySearch", event)) return commandSuggestions.handleKeyEvent(event);
      if (event.type === "keydown") {
        event.preventDefault();
        if (!event.repeat) sendMittEvent(TerminalMittEvent.OpenHistorySearch);
      }
      return false;
    },
    routeUserInput: (data, paste) =>
      dispatchKokoBroadcastInput(unref(sessionCtxRef)?.tabId || "", data, paste) !== "inactive"
  });

  let lastMessage = "";

  const showInfoOnce = (content: string) => {
    if (lastMessage === content) return;
    toast.add({ id: "session-state", title: content, color: "info" });
    lastMessage = content;
  };

  const terminalMessageHandlers: TerminalMessageHandlers = createKokoTerminalMessageHandlers({
    socketRef,
    terminalRef,
    featureSetting,
    onlineUsers,
    userOptions,
    shareId,
    shareCode,
    sessionId,
    terminalId,
    warningInterval,
    queryTerminalThemeName,
    followAppTheme,
    sessionCtxRef: computed(() => unref(sessionCtxRef)),
    t,
    toast,
    connectionStore,
    terminalSettingsStore,
    hostAdapter,
    hostBridge,
    sendHostEvent,
    emitTerminalConnect,
    emitTerminalSession(info) {
      // The connection dialog can override Backspace for this pane only.
      sessionBackspace.value = info.backspaceAsCtrlH;
      emitTerminalSession(info);
    },
    setClipboardAccess,
    showInfoOnce,
    onServerClose: (reason) => {
      clearPermissionWarning();
      serverCloseReason = reason;
    },
    onTerminalReady: startupOutput.markReady,
    onPauseChange(paused) {
      x11Paused = paused;
      x11.value?.setPaused?.(paused);
    },
    onMonitorResize: () => {
      monitorSizeReceived = true;
    },
    onZmodemEnd: zmodem.finishDraining,
    onZmodemAbort: () => {
      zmodem.abortActiveSession();
      zmodem.finishDraining();
    },
    onConnected: (id, socket) => {
      x11.value = null;
      x11Paused = false;
      const tabId = unref(sessionCtxRef)?.tabId;
      if (tabId) {
        sessionReady = true;
        hostAdapter.markSessionConnected(tabId);
        const canSend = (data: string, paste: boolean) =>
          socketRef.value === socket &&
          Boolean(terminalRef.value) &&
          isSocketOpen(socket) &&
          !terminalInputLocked() &&
          !terminalAiBusy() &&
          !zmodem.isActiveSession() &&
          (!paste || validateClipboardText("paste", data));
        registerKokoTerminalSession(tabId, {
          socket,
          terminalId: id,
          terminal: terminalRef.value || undefined,
          pasteCommand: (text) => {
            if (!canSend(text, true)) return false;
            commandSuggestions.invalidate();
            terminalRef.value!.paste(text);
            return true;
          }
        });
        registerKokoTerminalDataSender(tabId, sendExternalTerminalData);
        registerKokoBroadcastEndpoint(tabId, {
          canSend: (data, paste) => unref(sessionCtxRef)?.terminalProfile?.protocol === "ssh" && canSend(data, paste),
          send: (data, paste) => {
            commandSuggestions.invalidate();
            if (paste) terminalRef.value!.paste(data);
            else if (!sendSuggestionData(data)) throw new Error("Terminal input unavailable");
          }
        });
        registerKokoTerminalAiSession(tabId, socket, id);
        registerKokoLinuxMetricsSession(tabId, { socket, terminalId: id });
        stopAlarmContext?.();
        if (terminalRef.value) {
          stopAlarmContext = registerKokoTerminalAlarmContext(tabId, {
            terminal: terminalRef.value,
            connectedAt: Date.now(),
            canCopy: () => canUseClipboard("copy"),
            validateCopy: (text) => validateClipboardText("copy", text)
          });
        }
      }
    }
  });
  terminalMessageHandlers[METRICS_UPDATE] = (message) => {
    const tabId = unref(sessionCtxRef)?.tabId;
    if (tabId && (!message.terminalId || message.terminalId === Number(terminalId.value))) {
      handleKokoLinuxMetricsUpdate(tabId, message.data);
    }
  };
  terminalMessageHandlers[METRICS_STATUS] = (message) => {
    const tabId = unref(sessionCtxRef)?.tabId;
    if (tabId && (!message.terminalId || message.terminalId === Number(terminalId.value))) {
      handleKokoLinuxMetricsStatus(tabId, message.data);
    }
  };
  terminalMessageHandlers[LATENCY_PONG] = (message) => {
    const tabId = unref(sessionCtxRef)?.tabId;
    if (tabId && (!message.terminalId || message.terminalId === Number(terminalId.value))) {
      handleKokoLatencyPong(tabId, message.data);
    }
  };
  const messageHandler = useKokoTerminalMessageHandler(terminalMessageHandlers, {
    onX11: (id, data, watch) => {
      const socket = socketRef.value;
      if (id !== Number(terminalId.value) || !socket || !isSocketOpen(socket)) return;
      const role = unref(sessionCtxRef)?.wsQuery?.type;
      if (watch !== (role === "monitor" || role === "share")) return;
      if (!data.length) {
        x11.value = null;
        return;
      }
      if (!x11.value) {
        x11.value = watch ? createX11Watch() : createX11Channel(socket, id, () => (x11.value = null));
        x11.value.setPaused?.(x11Paused);
      }
      x11.value.receive(data);
    },
    onTerminalOutput: (messageTerminalId, data) => {
      if (messageTerminalId === Number(terminalId.value)) {
        startupOutput.append(data);
        binaryHandler.handleBinaryMessage(data);
      }
    }
  });
  for (const type of KOKO_MCP_FRAME_TYPES) {
    terminalMessageHandlers[type] = (message) => {
      const tabId = unref(sessionCtxRef)?.tabId;
      if (tabId) handleKokoTerminalAiWireMessage(tabId, message);
    };
  }
  const listenSocketEvent = () => {
    const socket = socketRef.value;
    if (!socket) return;

    const paneId = unref(sessionCtxRef)?.tabId;
    if (paneId) registerKokoTerminalAiSession(paneId, socket, "");

    sentryRef.value = createSentry(terminalRef.value!, socket, terminalId, lastSendTime, () => {
      const paneId = unref(sessionCtxRef)?.tabId || "";
      return !paneId || !isKokoTerminalAiInputLocked(paneId);
    });

    const markSocketOpen = () => {
      socketOpened = true;
      connectionError.value = "";
      lastSendTime.value = new Date();
      lastReceiveTime.value = new Date();
      if (paneId) connectKokoTerminalAiSession(paneId, socket);
      heartbeat.start();
    };

    const handleSocketClose = (event: CloseEvent) => {
      x11.value = null;
      clearPermissionWarning();
      heartbeat.stop();
      if (paneId) unregisterKokoBroadcastEndpoint(paneId);
      zmodem.abortActiveSession();
      if (paneId) disconnectKokoTerminalAiSession(paneId, socket);
      const detail = describeTerminalClose(event, serverCloseReason, navigator.onLine);
      console.warn("Koko WebSocket closed", {
        source: detail.source,
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
        serverReason: serverCloseReason,
        sessionId: sessionId.value,
        terminalId: terminalId.value,
        online: navigator.onLine,
        lastSendTime: lastSendTime.value.toISOString(),
        lastReceiveTime: lastReceiveTime.value.toISOString()
      });
      const closeMessage = t(detail.messageKey, {
        code: event.code,
        reason: detail.reasonKey ? t(detail.reasonKey) : ""
      });
      const message = resolveKokoTerminalCloseMessage(normalizeConnectionFailure(startupOutput.take()), closeMessage);
      if (paneId) hostAdapter.markSessionDisconnected(paneId, message, { dismissible: socketOpened });
      if (!terminalRef.value) return;
      terminalRef.value.write("\r\n");
      terminalRef.value.write(`\x1B[31m${closeMessage}\x1B[0m`);
    };

    const handleSocketMessage = async (message: MessageEvent) => {
      lastReceiveTime.value = new Date();
      try {
        if (message.data instanceof ArrayBuffer) messageHandler.handleEnvelopeMessage(message.data);
        else if (message.data instanceof Blob) {
          messageHandler.handleEnvelopeMessage(new Uint8Array(await message.data.arrayBuffer()));
        } else if (typeof message.data === "string") messageHandler.handleRawMessage(message.data);
      } catch (error) {
        addErrorToast({
          title: error instanceof Error ? error.message : t("koko.terminal.invalidMessage")
        });
      }
    };

    socket.addEventListener("open", markSocketOpen);
    socket.addEventListener("error", reportInitialConnectionFailure);
    socket.addEventListener("close", handleSocketClose);
    socket.addEventListener("message", handleSocketMessage);
    disposeSocketEvents = () => {
      socket.removeEventListener("open", markSocketOpen);
      socket.removeEventListener("error", reportInitialConnectionFailure);
      socket.removeEventListener("close", handleSocketClose);
      socket.removeEventListener("message", handleSocketMessage);
    };

    if (socket.readyState === WebSocket.OPEN) markSocketOpen();
  };

  const createTerminal = () => {
    const terminal = new Terminal({
      ...defaultTerminalCfg,
      fontSize: hostAdapter.theme.codeFontSize(),
      theme: followAppTheme.value ? appTerminalTheme() : terminalTheme(queryTerminalThemeName.value)
    });
    const fit = new FitAddon();
    const search = new SearchAddon();

    terminal.loadAddon(fit);
    terminal.loadAddon(search);

    terminalRef.value = markRaw(terminal);
    fitAddon = fit;
    searchAddon.value = search;
  };

  const createWebSocket = () => {
    const url = useKokoWsUrl("terminal");
    const socket = transport.connect(url);
    if (!socket) {
      reportInitialConnectionFailure();
      return;
    }
    listenSocketEvent();
  };

  const observeAppTheme = () => {
    if (!followAppTheme.value) return;
    stopThemeObserver = observeAppTerminalTheme(() => {
      if (terminalRef.value) applyXtermTheme(terminalRef.value, appTerminalTheme());
    });
  };

  watch(
    () => hostAdapter.theme.codeFontSize(),
    (size) => {
      if (!terminalRef.value) return;
      terminalRef.value.options.fontSize = size;
      nextTick(() => fitToContainer());
    }
  );

  onMounted(() => {
    if (!containerRef.value) return;
    window.addEventListener("right-panel-resize-end", handleRightPanelResizeEnd);
    createTerminal();
    createWebSocket();
    observeAppTheme();
    nextTick(() => {
      input.start();
      terminalRef.value?.open(containerRef.value!);
      if (terminalRef.value) {
        syncXtermBackground(terminalRef.value);
        stopRendererWatch = watchTerminalRenderer(terminalRef.value, isMobile, fitToContainer, rendererSuspended);
        stopHighlights = watchTerminalHighlights(terminalRef.value, () => hostAdapter.terminalHighlightRules?.() ?? []);
        stopNotifications = watchTerminalNotifications(terminalRef.value, (notification) => {
          const paneId = unref(sessionCtxRef)?.tabId;
          if (paneId) hostAdapter.notifyTerminal?.(paneId, notification);
        });
        const alarmHost = hostAdapter.terminalAlarms;
        if (alarmHost) {
          alarms = watchTerminalAlarms(terminalRef.value, alarmHost.rules, (rule, line) => {
            const paneId = unref(sessionCtxRef)?.tabId;
            if (paneId) alarmHost.report(paneId, rule, line);
          });
        }
        const activityHost = hostAdapter.terminalActivity;
        if (activityHost) {
          stopActivity = watchTerminalActivity(terminalRef.value, () => {
            const paneId = unref(sessionCtxRef)?.tabId;
            if (paneId) activityHost.report(paneId);
          });
        }
      }
    });
  });

  onUnmounted(() => {
    window.removeEventListener("right-panel-resize-end", handleRightPanelResizeEnd);
    stopContainerResizeObserver();
    stopThemeObserver?.();
    input.stop();
    heartbeat.stop();
    clearPermissionWarning();
    const tabId = unref(sessionCtxRef)?.tabId;
    if (tabId) {
      unregisterKokoBroadcastEndpoint(tabId);
      unregisterKokoTerminalDataSender(tabId);
      unregisterKokoTerminalSession(tabId);
      unregisterKokoTerminalAiSession(tabId, socketRef.value);
      unregisterKokoLinuxMetricsSession(tabId, socketRef.value);
      stopAlarmContext?.();
      hostAdapter.clearSessionDetails(tabId);
      hostAdapter.terminalActivity?.clear(tabId);
      // Only this pane's runtime is dropped; other terminals stay connected.
      connectionStore.resetPane(tabId);
    }
    disposeSocketEvents?.();
    transport.close();
    sentryRef.value = null;
    stopActivity?.();
    stopRendererWatch?.();
    stopHighlights?.();
    stopNotifications?.();
    alarms?.stop();
    try {
      terminalRef.value?.dispose();
    } catch (error) {
      if (!isXtermAddonDisposeError(error)) throw error;
      console.warn(error);
    }
    terminalRef.value = null;
    fitAddon = null;
    searchAddon.value = null;
  });

  return {
    x11,
    focusTerminal: () => terminalRef.value?.focus(),
    terminal: terminalRef,
    searchAddon,
    commandSuggestions,
    connectionError,
    containerRef,
    contextMenuPosition,
    contextMenuVisible,
    canUseClipboard,
    quickPasteEnabled: rightClickQuickPaste,
    validateClipboardText,
    copySelection: input.copySelection,
    pasteClipboard: input.pasteClipboard,
    selectionText,
    zmodem
  };
};
