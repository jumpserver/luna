import type { TerminalAlarmRule } from "~/shared/terminalAlarms";
import type {
  AiCommandSuggestion,
  KokoHostAdapter,
  KokoPreparedSftpAsset,
  KokoSftpAsset,
  KokoSftpConnectionChoice,
  KokoWorkspaceTab
} from "#koko/host";

import { resolveEndpointUrl } from "@jumpserver/connectors-core";
import { HeaderOrganizationSelector, SideBarAssetTree } from "#components";
import { readDesktopApiStream } from "#koko/composables/agent/agentSse";
import { KAEL_API_ROOT } from "#koko/composables/agent/types";
import { configureKokoThemeAdapter, kokoHostAdapterKey } from "#koko/host";
import { webApiRequest } from "~/composables/useApiRequest";
import { SFTP_FILE_MANAGER_VALUE } from "~/composables/useConnectMethods";
import { exchangeConnectToken } from "~/composables/useConnectTokenExchange";
import {
  clearTerminalCommandHistory,
  getAuthenticatedTerminalCommandHistoryScope,
  loadTerminalCommandHistory,
  recordTerminalCommandHistory,
  subscribeTerminalCommandHistory
} from "~/composables/useTerminalCommandHistory";
import {
  markTerminalAlarmsRead,
  markTerminalNotificationRead,
  markTerminalNotified,
  recordTerminalAlarmEvent,
  showTerminalAlarmNotification
} from "~/composables/useTerminalAlarms";
import {
  clearTerminalUnreadOutput,
  hasUnreadTerminalOutput,
  markTerminalOutputRead,
  markTerminalOutputUnread
} from "~/composables/useTerminalUnreadOutput";
import { useWorkspaceConnectors } from "~/composables/useWorkspaceConnectors";
import { useWorkspacePaneSurfaceRegistry } from "~/composables/useWorkspacePaneSurfaceRegistry";
import { clearWorkspaceSessionDetails, setWorkspaceSessionDetails } from "~/composables/useWorkspaceSessionDetails";
import { registerWorkspaceSessionCloseGuard, useWorkspaceTabs } from "~/composables/useWorkspaceTabs";
import { useAiPreferences } from "~/shared/aiPreferences";
import { workspaceAiEnabled } from "~/shared/aiAvailability";
import { desktopFs, desktopInvoke } from "~/shared/desktop/bridge";
import {
  createHostCodeMirrorSyntaxTheme,
  createHostCodeMirrorTheme,
  ensureCodeMirrorThemeAdapters
} from "~/shared/theme/adapters/codeMirrorThemeHost";
import { ensureNamedXtermThemes, toXtermTheme } from "~/shared/theme/adapters/xterm";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { transformAssetDetail } from "~/utils";
import { isSavedConnectionAvailable } from "~/utils/connection";
import { isDesktopRuntime } from "~/utils/runtime";
import { snippetHasVariables, snippetMatchesTerminalProfile } from "~/utils/snippetVariables";

export default defineNuxtPlugin((nuxtApp) => {
  const t = (key: string) => String(nuxtApp.$i18n.t(key));
  const { createKokoTicket } = useWorkspaceConnectors();
  const {
    canSplitWorkspace,
    markSessionConnected,
    markSessionDisconnected,
    markSessionFailed,
    activePaneId,
    activeTabId,
    setActivePane,
    setActiveSession,
    splitWorkspace,
    tabs
  } = useWorkspaceTabs();
  const { activeWorkspaceMode } = useWorkspaceMode();
  const { focusPaneSurface } = useWorkspacePaneSurfaceRegistry();
  const userInfoStore = useUserInfoStore();
  const { currentSite, currentUser, loggedIn } = storeToRefs(userInfoStore);
  const {
    codeFontSize,
    isHydrated,
    terminalCompletionSources,
    terminalCompletionMode,
    terminalCommandSuggestionsEnabled,
    terminalAlarmNotifications,
    terminalOscNotifications,
    terminalAlarmRules,
    terminalHighlightRules,
    terminalThemePreset,
    terminalUnreadOutput
  } = useSettingManager();
  const { snippets: commandSnippets, load: loadCommandSnippets } = useSnippets();
  let commandSnippetsRequestedFor = "";

  const terminalCommandSnippets = (profile: string) => {
    if (currentUser.value?.commandExecutionEnabled !== true) return [];
    const requestKey = `${currentSite.value}::${currentUser.value?.userId || ""}`;
    if (commandSnippetsRequestedFor !== requestKey) {
      commandSnippetsRequestedFor = requestKey;
      void loadCommandSnippets().catch(() => {});
    }
    // Completion types into the prompt, so only single-line, ready-to-run scripts qualify;
    // multi-line or templated ones go through the scripts panel (paste + variables modal).
    return commandSnippets.value
      .map((snippet) => ({ snippet, command: snippet.args.trim() }))
      .filter(
        ({ snippet, command }) =>
          command &&
          !/[\r\n]/.test(command) &&
          snippetMatchesTerminalProfile(snippet.module.value, profile) &&
          !snippetHasVariables(command)
      )
      .map(({ snippet, command }) => ({ name: snippet.name, command }));
  };

  const paneState = (paneId: string) => {
    const tab = tabs.value.find((item) => item.panes.some((pane) => pane.id === paneId));
    const pane = tab?.panes.find((item) => item.id === paneId);
    return {
      sessionName: pane?.assetName || tab?.title || tab?.assetName || paneId,
      seen:
        activeWorkspaceMode.value === "assets" &&
        activeTabId.value === tab?.id &&
        document.visibilityState === "visible" &&
        document.hasFocus()
    };
  };
  const focusPane = async (paneId: string) => {
    if (!tabs.value.some((tab) => tab.panes.some((pane) => pane.id === paneId))) return;
    if (activeWorkspaceMode.value !== "assets") await navigateTo("/");
    setActivePane(paneId);
    await nextTick();
    focusPaneSurface(paneId);
  };

  const reportTerminalAlarm = (paneId: string, rule: TerminalAlarmRule, line: string) => {
    const { sessionName, seen } = paneState(paneId);
    const created = recordTerminalAlarmEvent({ sessionId: paneId, sessionName, rule, line }, seen);
    if (!created || seen || !terminalAlarmNotifications.value) return;
    const t = (key: string, params: Record<string, string>) => String(nuxtApp.$i18n.t(key, params));
    showTerminalAlarmNotification(
      t("TerminalAlarm.NotificationTitle", { session: sessionName }),
      t("TerminalAlarm.NotificationBody", { rule: rule.pattern }),
      () => void focusPane(paneId)
    );
  };
  const notifyTerminal = (paneId: string, notification: { title: string; body: string }) => {
    if (!terminalOscNotifications.value) return;
    const { sessionName, seen } = paneState(paneId);
    if (seen) return;
    markTerminalNotified(paneId);
    // The session name leads the title so remote output cannot pose as another application.
    const title = notification.title ? `${sessionName}: ${notification.title}` : sessionName;
    showTerminalAlarmNotification(title, notification.body, () => void focusPane(paneId));
  };
  watch(activePaneId, (paneId) => {
    if (!paneId) return;
    markTerminalAlarmsRead(paneId);
    markTerminalNotificationRead(paneId);
  });
  // A notification on the active session while the window was in the background is read once the user returns.
  const readActiveNotification = () => {
    if (activePaneId.value && document.visibilityState === "visible" && document.hasFocus())
      markTerminalNotificationRead(activePaneId.value);
  };
  window.addEventListener("focus", readActiveNotification);
  document.addEventListener("visibilitychange", readActiveNotification);

  const prepareSftpAsset = async (asset: KokoSftpAsset) => {
    const detail = await getAssetDetailRequest(asset.id, currentUser.value?.org?.id || "", "sftp");
    return transformAssetDetail(asset.id, { name: asset.name, ...detail });
  };

  const useSftpSessionCreator = () => {
    const { displayUser, handleAssetConnection } = useAssetAction();

    return (asset: KokoPreparedSftpAsset, connection?: KokoSftpConnectionChoice) =>
      new Promise<{ tokenId: string }>((resolve, reject) => {
        const preference = connection ? null : userInfoStore.getConnectionPreferenceForAsset(asset.id);
        const remembered = connection ? null : userInfoStore.getConnectionInfoForAsset(asset.id);
        const account = connection?.account || displayUser(asset.id, asset.permedAccounts);
        const accountMode = connection?.accountMode || preference?.accountMode || remembered?.accountMode || "hosted";
        const accountId = connection?.accountId || preference?.accountId || remembered?.accountId;
        if (
          !asset.permedAccounts?.length ||
          (!connection &&
            !isSavedConnectionAvailable({
              ...asset,
              savedConnection: { protocol: "sftp", username: account, accountId, accountMode }
            }))
        ) {
          reject(new Error(t("ConnectError.AccountUnavailable")));
          return;
        }
        void handleAssetConnection(account, asset.id, "ssh", asset.permedAccounts, "sftp", {
          accountMode,
          accountId,
          ...(connection && {
            manualUsername: connection.manualUsername,
            manualPassword: connection.manualPassword,
            hostedSecret: connection.hostedSecret,
            inputSecretType: connection.inputSecretType,
            personalCredentialId: connection.personalCredentialId,
            personalCredentialVersion: connection.personalCredentialVersion,
            personalCredentialSecretType: connection.personalCredentialSecretType,
            savePersonalCredential: connection.savePersonalCredential,
            dynamicPassword: connection.dynamicPassword
          }),
          connectMethod: SFTP_FILE_MANAGER_VALUE,
          orgId: currentUser.value?.org?.id || "",
          asset,
          onSessionReady: (payload) => {
            const tokenId = String(payload.id || payload.token?.id || "");
            if (!tokenId) {
              reject(new Error(t("ConnectError.MissingSftpToken")));
              return;
            }
            resolve({ tokenId });
          },
          onSessionError: reject
        }).catch(reject);
      });
  };

  // New output is unread while its pane's tab is not shown in the asset workspace; showing the tab reads it.
  const shownPaneIds = () =>
    activeWorkspaceMode.value === "assets"
      ? tabs.value.find((tab) => tab.id === activeTabId.value)?.panes.map((pane) => pane.id)
      : undefined;
  const reportTerminalOutput = (paneId: string) => {
    if (!terminalUnreadOutput.value || hasUnreadTerminalOutput(paneId) || shownPaneIds()?.includes(paneId)) return;
    markTerminalOutputUnread(paneId);
  };
  watch(shownPaneIds, (paneIds) => paneIds && markTerminalOutputRead(paneIds));
  watch(terminalUnreadOutput, (enabled) => enabled || clearTerminalUnreadOutput());

  const adapter: KokoHostAdapter = {
    createTicket: createKokoTicket,
    getSmartEndpoint: async (request, orgId) => {
      const site = isDesktopRuntime() ? currentSite.value : window.location.origin;
      // SSH/SFTP use Koko's HTTP transport, not the native SSH endpoint port.
      let protocol = "https";
      try {
        protocol = new URL(site).protocol.slice(0, -1);
      } catch {
        protocol = String(site).startsWith("http:") ? "http" : "https";
      }
      const endpoint = await getSmartEndpoint({ ...request, protocol }, orgId);
      const value = resolveEndpointUrl(endpoint, site);
      return {
        ...endpoint,
        value: isElectronRuntime()
          ? await desktopInvoke<string>("resolve_koko_endpoint", { endpointUrl: value })
          : value
      };
    },
    getWindowOrigin: () => window.location.origin,
    isDesktopRuntime,
    markSessionConnected,
    markSessionDisconnected,
    markSessionFailed: (tab: Pick<KokoWorkspaceTab, "id" | "assetId" | "protocol" | "account">, reason?: string) => {
      markSessionFailed(
        {
          tabId: tab.id,
          assetId: tab.assetId,
          protocol: tab.protocol || "",
          account: tab.account || ""
        },
        reason
      );
    },
    registerSessionCloseGuard: registerWorkspaceSessionCloseGuard,
    setSessionDetails: (tabId, details) => {
      setWorkspaceSessionDetails(tabId, details as Parameters<typeof setWorkspaceSessionDetails>[1]);
    },
    clearSessionDetails: clearWorkspaceSessionDetails,
    canSplitSession: (paneId, direction) => {
      const workspaceTab = tabs.value.find((tab) => tab.panes.some((pane) => pane.id === paneId));
      return workspaceTab ? canSplitWorkspace(workspaceTab.id, direction) : false;
    },
    splitSession: (paneId, direction) => {
      const workspaceTab = tabs.value.find((tab) => tab.panes.some((pane) => pane.id === paneId));
      if (!workspaceTab || !canSplitWorkspace(workspaceTab.id, direction)) return;
      splitWorkspace(workspaceTab.id, direction);
      setActiveSession(workspaceTab.id);
    },
    localFiles: desktopFs,
    terminalCommandSuggestions: {
      aiEnabled: () => workspaceAiEnabled.value && useAiPreferences().commandCompletion.value,
      async askAi(question, environment, history, signal, sessionId) {
        const request = {
          method: "POST",
          service: "kael",
          path: `${KAEL_API_ROOT}/command-suggestions`,
          headers: { Accept: "application/json" },
          body: { question, environment, history, session_id: sessionId || undefined }
        } as const;
        signal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        if (!isDesktopRuntime()) return webApiRequest<AiCommandSuggestion[]>(request, { signal });
        let response = "";
        await readDesktopApiStream(request, {
          signal,
          onOpen: () => {},
          onChunk: (chunk) => {
            response += chunk;
          }
        });
        return JSON.parse(response) as AiCommandSuggestion[];
      },
      sources: () => terminalCompletionSources.value,
      listMode: () => terminalCompletionMode.value === "list",
      enabled: () => terminalCommandSuggestionsEnabled.value,
      scope: () =>
        getAuthenticatedTerminalCommandHistoryScope({
          authenticated: loggedIn.value,
          site: currentSite.value,
          userId: currentUser.value?.userId || ""
        }),
      loadHistory: loadTerminalCommandHistory,
      recordHistory: recordTerminalCommandHistory,
      clearHistory: clearTerminalCommandHistory,
      snippets: terminalCommandSnippets,
      subscribeHistory: subscribeTerminalCommandHistory
    },
    terminalActivity: {
      report: reportTerminalOutput,
      clear: (paneId) => markTerminalOutputRead([paneId])
    },
    terminalHighlightRules: () => terminalHighlightRules.value,
    terminalAlarms: {
      rules: () => terminalAlarmRules.value,
      report: reportTerminalAlarm
    },
    notifyTerminal,
    sftp: {
      organizationSelector: HeaderOrganizationSelector,
      assetTree: SideBarAssetTree,
      currentOrganization: computed(() => {
        const org = currentUser.value?.org;
        return org ? { id: org.id, name: org.name } : null;
      }),
      prepareAsset: prepareSftpAsset,
      useSessionCreator: useSftpSessionCreator,
      exchangeConnectToken
    },
    theme: {
      xterm: toXtermTheme,
      codeMirror: createHostCodeMirrorTheme,
      codeMirrorSyntax: createHostCodeMirrorSyntaxTheme,
      codeFontSize: () => codeFontSize.value,
      ensureCodeMirror: async () => {
        await ensureCodeMirrorThemeAdapters();
      }
    }
  };

  configureKokoThemeAdapter(adapter.theme);
  watch(
    [isHydrated, terminalThemePreset],
    ([hydrated, preset]) => {
      if (hydrated && preset !== "follow-app") void ensureNamedXtermThemes();
    },
    { immediate: true }
  );
  nuxtApp.vueApp.provide(kokoHostAdapterKey, adapter);
});
