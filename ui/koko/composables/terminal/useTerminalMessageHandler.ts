import type { HostBridge } from "@jumpserver/connectors-core";
import type { Terminal } from "@xterm/xterm";
import type { ComputedRef, Ref } from "vue";
import type { useKokoHostAdapter } from "#koko/host";
import type { useKokoConnectionStore } from "#koko/stores/connection";
import type { useKokoTerminalSettingsStore } from "#koko/stores/terminalSettings";
import type { ClipboardPermission, ClipboardPolicy } from "#koko/types/clipboard";
import type { OnlineUser, SettingConfig, ShareUserOptions, TerminalSessionInfo } from "#koko/types/session";
import type { TerminalCommandEnvelope } from "./envelope";
import type { TerminalIncomingMessage } from "./protocol";
import { HOST_MESSAGE_TYPE, MESSAGE_TYPE, ZMODEM_ACTION_TYPE } from "@jumpserver/connectors-core";
import { applyXtermTheme, terminalTheme } from "../../utils/terminalTheme";
import { formatMessage, updateIcon } from "../../utils/terminalUtils";
import {
  buildJSONEnvelope,
  createRequestId,
  ENVELOPE_ERROR,
  ENVELOPE_TERMINAL_CLOSE,
  ENVELOPE_TERMINAL_COMMAND,
  ENVELOPE_TERMINAL_CREATE,
  ENVELOPE_TERMINAL_OUTPUT,
  ENVELOPE_TERMINAL_X11,
  ENVELOPE_TERMINAL_X11_WATCH,
  parseEnvelope,
  parseJSONPayload,
  parseTerminalPayload
} from "./envelope";
import { parseTerminalIncomingMessage } from "./protocol";
import { markKokoTerminalAiSessionInfoReady } from "./useTerminalAiSessions";

export type TerminalMessageHandlers = Partial<Record<string, (message: TerminalIncomingMessage) => void>>;

export function useKokoTerminalMessageHandler(
  handlers: TerminalMessageHandlers,
  options?: {
    onX11?: (terminalId: number, data: Uint8Array<ArrayBuffer>, watch: boolean) => void;
    onTerminalOutput: (terminalId: number, data: Uint8Array) => void;
  }
) {
  function handleRawMessage(raw: string) {
    let parsed: unknown;

    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const message = parseTerminalIncomingMessage(parsed);
    if (!message) return;
    handlers[message.type]?.(message);
  }

  function dispatch(raw: unknown) {
    const message = parseTerminalIncomingMessage(raw);
    if (message) handlers[message.type]?.(message);
  }

  function handleEnvelopeMessage(raw: ArrayBuffer | Uint8Array) {
    const frame = parseEnvelope(raw);
    switch (frame.type) {
      case ENVELOPE_TERMINAL_X11:
      case ENVELOPE_TERMINAL_X11_WATCH:
      case ENVELOPE_TERMINAL_OUTPUT: {
        const payload = parseTerminalPayload(frame.payload);
        if (frame.type === ENVELOPE_TERMINAL_OUTPUT) options?.onTerminalOutput(payload.terminalId, payload.data);
        else options?.onX11?.(payload.terminalId, payload.data, frame.type === ENVELOPE_TERMINAL_X11_WATCH);
        break;
      }
      case ENVELOPE_TERMINAL_COMMAND: {
        const command = parseJSONPayload<TerminalCommandEnvelope>(frame.payload);
        const params = command.params || {};
        dispatch({
          ...params,
          type: command.command,
          terminalId: command.terminalId || Number(params.terminalId) || 0,
          requestId: command.requestId || ""
        });
        break;
      }
      case ENVELOPE_ERROR: {
        const error = parseJSONPayload<Record<string, unknown>>(frame.payload);
        dispatch({
          id: "",
          type: MESSAGE_TYPE.ERROR,
          err: String(error.message || "Terminal error"),
          terminalId: Number(error.terminalId) || 0,
          requestId: String(error.requestId || "")
        });
        break;
      }
      case ENVELOPE_TERMINAL_CLOSE: {
        const closed = parseJSONPayload<Record<string, unknown>>(frame.payload);
        dispatch({
          id: "",
          type: MESSAGE_TYPE.CLOSE,
          data: String(closed.reason || ""),
          terminalId: Number(closed.terminalId) || 0,
          requestId: String(closed.requestId || "")
        });
        break;
      }
      default:
        throw new Error(`Unsupported terminal envelope type: ${frame.type}`);
    }
  }

  return { handleRawMessage, handleEnvelopeMessage };
}

export function createKokoTerminalMessageHandlers(options: {
  socketRef: Ref<WebSocket | null>;
  terminalRef: Ref<Terminal | null>;
  featureSetting: Ref<Partial<SettingConfig>>;
  onlineUsers: Ref<OnlineUser[]>;
  userOptions: Ref<ShareUserOptions[]>;
  shareId: Ref<string>;
  shareCode: Ref<string>;
  sessionId: Ref<string>;
  terminalId: Ref<string>;
  warningInterval: Ref<ReturnType<typeof setInterval> | null>;
  queryTerminalThemeName: ComputedRef<string>;
  followAppTheme: ComputedRef<boolean>;
  sessionCtxRef: Ref<{
    tabId?: string;
    tokenId?: string;
    endpointUrl?: string;
    terminalThemeName?: string;
    wsQuery?: { type?: string };
  } | null>;
  t: ReturnType<typeof useI18n>["t"];
  toast: ReturnType<typeof useToast>;
  connectionStore: ReturnType<typeof useKokoConnectionStore>;
  terminalSettingsStore: ReturnType<typeof useKokoTerminalSettingsStore>;
  hostAdapter: ReturnType<typeof useKokoHostAdapter>;
  hostBridge: HostBridge;
  sendHostEvent: (event: HOST_MESSAGE_TYPE, data: unknown) => void;
  emitTerminalConnect: (id: string) => void;
  emitTerminalSession: (payload: TerminalSessionInfo) => void;
  setClipboardAccess: (permission?: ClipboardPermission | null, policy?: ClipboardPolicy | null) => void;
  showInfoOnce: (content: string) => void;
  onConnected: (terminalId: string, socket: WebSocket, terminal: Terminal) => void;
  onTerminalReady?: () => void;
  onPauseChange?: (paused: boolean) => void;
  onMonitorResize?: () => void;
  onZmodemEnd: () => void;
  onZmodemAbort: () => void;
  onServerClose?: (reason: string) => void;
}) {
  // Every write below is scoped to the pane that owns this socket. Without the
  // pane key a second connection would overwrite the first one's session id,
  // asset name and share state.
  const paneId = () => options.sessionCtxRef.value?.tabId || "";
  let sessionAsset = "";
  const permissionToastId = () => `koko-permission-${options.sessionId.value || paneId() || options.terminalId.value}`;
  const permissionDescription = () =>
    `${options.t("RightPanel.SessionAsset")}: ${sessionAsset || "—"} · ${options.t("RightPanel.SessionId")}: ${options.sessionId.value || "—"}`;
  const clearPermissionWarning = (dismiss = true) => {
    if (options.warningInterval.value !== null) clearInterval(options.warningInterval.value);
    options.warningInterval.value = null;
    if (dismiss) options.toast.remove(permissionToastId());
  };
  const updatePane = (patch: Parameters<typeof options.connectionStore.updatePane>[1]) => {
    options.connectionStore.updatePane(paneId(), patch);
  };

  const parseJson = <T>(value: string | undefined, fallback: T) => {
    if (!value) return fallback;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  };

  const isCurrentTerminal = (message: TerminalIncomingMessage) =>
    !message.terminalId || message.terminalId === Number(options.terminalId.value);
  // A session resume and a permission restore can arrive independently.
  let sessionPaused = false;
  let permissionExpired = false;
  const syncPause = () => options.onPauseChange?.(sessionPaused || permissionExpired);
  const handlePauseChange = (message: TerminalIncomingMessage, paused: boolean) => {
    if (!isCurrentTerminal(message)) return;
    sessionPaused = paused;
    syncPause();
    const payload = parseJson<{ user?: string }>(message.data, {});
    const action = paused ? options.t("koko.terminal.pausedSession") : options.t("koko.terminal.resumedSession");
    options.showInfoOnce(payload.user ? `${payload.user} ${action}` : action);
  };

  // Prefer exchanging the current SSH connection token (native clients embedding).
  // Fall back to the Luna host-bridge postMessage path when the host adapter has no exchange API.
  const requestFileToken = async () => {
    const sessionTokenId = String(options.sessionCtxRef.value?.tokenId || "").trim();
    if (sessionTokenId && typeof options.hostAdapter.sftp?.exchangeConnectToken === "function") {
      const exchanged = await options.hostAdapter.sftp.exchangeConnectToken(sessionTokenId);
      const tokenId = String(exchanged?.id || "").trim();
      if (!tokenId) throw new Error(options.t("koko.fileManagement.unavailableInSession"));
      return tokenId;
    }

    return await new Promise<string>((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => {
        reject(new Error(options.t("koko.fileManagement.tokenRequestTimedOut")));
      }, 15_000);

      options.hostBridge.once(HOST_MESSAGE_TYPE.GET_FILE_CONNECT_TOKEN, (message) => {
        globalThis.clearTimeout(timeout);
        if (typeof message.token === "string" && message.token) resolve(message.token);
        else reject(new Error(options.t("koko.fileManagement.unavailableInSession")));
      });

      options.hostBridge.sendHost(HOST_MESSAGE_TYPE.CREATE_FILE_CONNECT_TOKEN, "");
    });
  };

  return {
    TERMINAL_RESIZE: (message) => {
      if (options.sessionCtxRef.value?.wsQuery?.type !== "monitor") return;
      const { Width: width, Height: height } = parseJson<{ Width?: number; Height?: number }>(message.data, {});
      if (
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 1 ||
        width > 4096 ||
        height < 1 ||
        height > 4096
      )
        return;
      // Readline cursor movements use the source PTY's column count. Fitting a
      // monitor to its own width changes wrapping and duplicates redraws.
      options.onMonitorResize?.();
      options.terminalRef.value?.resize(width, height);
    },
    [MESSAGE_TYPE.CLOSE]: (message) => {
      if (message.terminalId && options.terminalId.value && message.terminalId !== Number(options.terminalId.value))
        return;
      clearPermissionWarning();
      updatePane({ enableShare: false, onlineUsers: [] });
      options.onServerClose?.(message.data || "session_closed");
      options.socketRef.value?.close(1000, "luna:koko_close");
      options.sendHostEvent(HOST_MESSAGE_TYPE.CLOSE, "");
    },
    [MESSAGE_TYPE.ERROR]: (message) => {
      options.terminalRef.value?.write(message.err || "");
      options.sendHostEvent(HOST_MESSAGE_TYPE.TERMINAL_ERROR, "");
    },
    [MESSAGE_TYPE.PING]: () => {
      const socket = options.socketRef.value;
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(formatMessage("", "PONG", ""));
      }
    },
    [MESSAGE_TYPE.CONNECT]: (message) => {
      const socket = options.socketRef.value;
      const terminal = options.terminalRef.value;
      if (!socket || !terminal) return;

      const info = parseJson<{
        setting: Partial<SettingConfig>;
        asset?: { name?: string };
        capabilities?: { x11?: boolean; x11Watch?: boolean };
        permission?: ClipboardPermission | null;
        clipboard_policy?: ClipboardPolicy | null;
      }>(message.data, { setting: {} });
      options.featureSetting.value = info.setting;
      options.setClipboardAccess(info.permission, info.clipboard_policy);
      if (info.asset?.name) {
        sessionAsset = info.asset.name;
        updatePane({ assetName: info.asset.name });
      }
      updateIcon(info.setting);

      socket.send(
        buildJSONEnvelope(ENVELOPE_TERMINAL_CREATE, {
          requestId: createRequestId("primary"),
          params: {
            type: "primary",
            ...(info.capabilities?.x11Watch ? { x11Watch: true } : info.capabilities?.x11 ? { x11: true } : {}),
            cols: terminal.cols,
            rows: terminal.rows
          }
        })
      );
    },
    created: (message) => {
      const socket = options.socketRef.value;
      const terminal = options.terminalRef.value;
      const terminalId = String(message.terminalId || "");
      if (!socket || !terminal || !terminalId) return;

      if (permissionExpired) clearPermissionWarning();
      sessionPaused = false;
      permissionExpired = false;
      options.terminalId.value = terminalId;
      options.emitTerminalConnect(terminalId);
      updatePane({ socket, terminal: markRaw(terminal), terminalId });
      options.onConnected(terminalId, socket, terminal);
    },
    [MESSAGE_TYPE.TERMINAL_ERROR]: (message) => {
      options.terminalRef.value?.write(message.err || "");
    },
    [MESSAGE_TYPE.MESSAGE_NOTIFY]: (message) => {
      const payload = parseJson<{ event_name?: string }>(message.data, {});
      if (payload.event_name === "sync_user_preference") {
        options.toast.add({ title: options.t("koko.terminal.themeSynced"), color: "success" });
      }
    },
    [MESSAGE_TYPE.TERMINAL_SHARE]: (message) => {
      const payload = parseJson<{ share_id: string; code: string }>(message.data, { share_id: "", code: "" });
      options.shareId.value = payload.share_id;
      options.shareCode.value = payload.code;
      updatePane({ shareId: payload.share_id, shareCode: payload.code });
    },
    [MESSAGE_TYPE.TERMINAL_ACTION]: (message) => {
      if (message.data === ZMODEM_ACTION_TYPE.ZMODEM_END) {
        options.onZmodemEnd();
      } else if (message.data === ZMODEM_ACTION_TYPE.ZMODEM_ABORT) {
        options.onZmodemAbort();
      }
    },
    [MESSAGE_TYPE.TERMINAL_SESSION]: (message) => {
      const sessionInfo = parseJson<{
        session: { id: string; asset?: string; user?: string; account?: string };
        sftpParent?: string;
        permission?: ClipboardPermission | null;
        clipboard_policy?: ClipboardPolicy | null;
        backspaceAsCtrlH?: boolean;
        ctrlCAsCtrlZ?: boolean;
        themeName?: string;
      }>(message.data, { session: { id: "" } });
      sessionAsset = sessionInfo.session.asset || sessionAsset;
      options.emitTerminalSession(sessionInfo as TerminalSessionInfo);
      options.setClipboardAccess(sessionInfo.permission, sessionInfo.clipboard_policy);

      const tabId = paneId();
      if (tabId) {
        // koko sends model.Session: `user` is the JumpServer login user
        // ("Administrator(admin)"), `account` the asset account ("root(root)").
        // Only the account and the session id are remote facts; asset name and
        // address already come from the workspace pane, so they are not
        // republished here (`session.asset` is a "name(address)" composite and
        // there is no `ip` field at all).
        options.hostAdapter.setSessionDetails(tabId, {
          sessionId: sessionInfo.session.id,
          ...(sessionInfo.sftpParent && {
            sftpParent: sessionInfo.sftpParent,
            endpointUrl: options.sessionCtxRef.value?.endpointUrl
          }),
          account: sessionInfo.session.account,
          shareAllowed: sessionInfo.permission?.actions?.includes("share"),
          requestFileToken
        });
      }

      if (sessionInfo.ctrlCAsCtrlZ) {
        options.terminalSettingsStore.setDefaultTerminalConfig("ctrlCAsCtrlZ", sessionInfo.ctrlCAsCtrlZ ? "1" : "0");
      }

      const effectiveThemeName = options.queryTerminalThemeName.value || sessionInfo.themeName;
      if (effectiveThemeName && !options.followAppTheme.value) {
        nextTick(() => {
          if (options.terminalRef.value) {
            applyXtermTheme(options.terminalRef.value, terminalTheme(effectiveThemeName));
          }
        });
      }

      if (options.featureSetting.value.SECURITY_SESSION_SHARE && sessionInfo.permission?.actions?.includes("share")) {
        updatePane({ enableShare: true });
      }

      options.sessionId.value = sessionInfo.session.id;
      updatePane({ sessionId: sessionInfo.session.id });
      options.terminalSettingsStore.setDefaultTerminalConfig(
        "theme",
        effectiveThemeName || sessionInfo.themeName || ""
      );
      options.terminalSettingsStore.setDefaultTerminalConfig(
        "themeName",
        effectiveThemeName || sessionInfo.themeName || ""
      );
    },
    [MESSAGE_TYPE.TERMINAL_READY]: () => {
      options.onTerminalReady?.();
      const tabId = paneId();
      if (tabId) markKokoTerminalAiSessionInfoReady(tabId);
    },
    [MESSAGE_TYPE.TERMINAL_SHARE_JOIN]: (message) => {
      const payload = parseJson<OnlineUser>(message.data, {} as OnlineUser);
      options.onlineUsers.value.push(payload);
      updatePane({ onlineUsers: [...options.onlineUsers.value] });
      options.sendHostEvent(
        HOST_MESSAGE_TYPE.SHARE_USER_ADD,
        JSON.stringify({ ...payload, sessionId: options.sessionId.value })
      );
      if (!payload.primary) {
        options.toast.add({ title: `${payload.user} ${options.t("koko.terminal.joinedShare")}`, color: "info" });
      }
    },
    [MESSAGE_TYPE.TERMINAL_PERM_VALID]: (message) => {
      if (!isCurrentTerminal(message)) return;
      permissionExpired = false;
      syncPause();
      clearPermissionWarning(false);
      options.toast.add({
        id: permissionToastId(),
        title: options.t("koko.terminal.permissionValid"),
        description: permissionDescription(),
        color: "info"
      });
    },
    [MESSAGE_TYPE.TERMINAL_SHARE_LEAVE]: (message) => {
      const payload = parseJson<OnlineUser>(message.data, {} as OnlineUser);
      options.sendHostEvent(HOST_MESSAGE_TYPE.SHARE_USER_LEAVE, message.data || "");
      const index = options.onlineUsers.value.findIndex((item) => item.user_id === payload.user_id && !item.primary);
      if (index !== -1) {
        options.onlineUsers.value.splice(index, 1);
        updatePane({ onlineUsers: [...options.onlineUsers.value] });
        options.toast.add({ title: `${payload.user} ${options.t("koko.terminal.leftShare")}`, color: "info" });
      }
    },
    [MESSAGE_TYPE.TERMINAL_PERM_EXPIRED]: (message) => {
      if (!isCurrentTerminal(message)) return;
      permissionExpired = true;
      syncPause();
      const payload = parseJson<{ detail?: string }>(message.data, {});
      const warningMsg = `${options.t("koko.terminal.permissionExpired")}: ${payload.detail || ""}`;
      clearPermissionWarning(false);
      if (options.socketRef.value?.readyState !== WebSocket.OPEN) return;
      const showWarning = () => {
        if (options.socketRef.value?.readyState !== WebSocket.OPEN) {
          clearPermissionWarning();
          return;
        }
        options.toast.add({
          id: permissionToastId(),
          title: warningMsg,
          description: permissionDescription(),
          color: "warning"
        });
      };
      showWarning();
      options.warningInterval.value = setInterval(showWarning, 60_000);
    },
    [MESSAGE_TYPE.TERMINAL_SESSION_PAUSE]: (message) => handlePauseChange(message, true),
    [MESSAGE_TYPE.TERMINAL_SESSION_RESUME]: (message) => handlePauseChange(message, false),
    [MESSAGE_TYPE.TERMINAL_GET_SHARE_USER]: (message) => {
      options.userOptions.value = parseJson<ShareUserOptions[]>(message.data, []);
      updatePane({ userOptions: [...options.userOptions.value] });
    },
    [MESSAGE_TYPE.TERMINAL_SHARE_USER_REMOVE]: () => {
      options.toast.add({ title: options.t("koko.terminal.removedFromShare"), color: "info" });
      clearPermissionWarning();
      options.onServerClose?.("share_removed");
      options.socketRef.value?.close(1000, "luna:koko_close");
    }
  } satisfies TerminalMessageHandlers;
}
