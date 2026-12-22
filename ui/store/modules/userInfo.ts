import type { DesktopConnectionResult } from "~/types/clientCompatibility";
import type {
  ClientLoginPolicy,
  ClientLoginReason,
  ClientLoginSession,
  ConnectionInfo,
  ConnectionPreferenceInfo,
  CurrentOrg,
  PermOrgItem,
  ProtocolConnectionPreferenceInfo,
  RdpGraphics,
  UserData
} from "~/types/index";
import { useBroadcastChannel } from "@vueuse/core";
import { acceptHMRUpdate, defineStore, getActivePinia } from "pinia";
import { useClientCompatibility } from "~/composables/useClientCompatibility";
import { useClientLockState } from "~/composables/useClientLockState";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { normalizeClientLoginReason, restoreMissingCurrentAccount, serializeUserInfo } from "~/utils/clientLoginPolicy";
import { getDefaultOrganization } from "~/utils/organization";
import { isDesktopRuntime } from "~/utils/runtime";

const USER_INFO_KEY = "userInfoV2";

export type SiteUserData = UserData & {
  sessionExpired?: boolean;
  sessionExpiredReason?: ClientLoginReason;
  language?: string;
  rdpClientOption?: RdpGraphics;
  connectionInfoMap?: Record<string, ConnectionInfo>;
  connectionPreferenceMap?: Record<string, ConnectionPreferenceInfo>;
  protocolConnectionPreferenceMap?: Record<string, ProtocolConnectionPreferenceInfo>;
};

const enforceOrganizationLicense = (userData: UserData) => {
  if (userData.xpackLicenseValid !== false) return;
  userData.org = { ...getDefaultOrganization(userData.availableOrgs || []), comment: "" };
};

const normalizeStoredConnection = (connectionInfo?: ConnectionInfo | ConnectionPreferenceInfo | null) => {
  if (!connectionInfo) return;
  if ("manualPassword" in connectionInfo) {
    delete connectionInfo.manualPassword;
    if (connectionInfo.accountMode === "manual") connectionInfo.rememberSecret = false;
  }
  // Resolution is a per-attempt override. Remembered assets must follow the current settings.
  if (connectionInfo.protocol?.trim().toLowerCase() === "rdp" && connectionInfo.connectOptions) {
    const { resolution: _resolution, ...options } = connectionInfo.connectOptions;
    connectionInfo.connectOptions = options;
  }
};

const areConnectionInfoValuesEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => areConnectionInfoValuesEqual(value, right[index]))
    );
  }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => key in rightRecord && areConnectionInfoValuesEqual(leftRecord[key], rightRecord[key]))
  );
};

type ConnectionScope = Pick<UserData, "accountId" | "userId" | "site">;

interface ConnectionState {
  currentAccountId?: string;
  userMap?: Record<string, SiteUserData>;
  currentUser?: SiteUserData | null;
  currentConnectionInfoMap?: Record<string, ConnectionInfo>;
  currentConnectionPreferenceMap?: Record<string, ConnectionPreferenceInfo>;
}

const hasSavedConnections = (state: ConnectionState) => {
  const hasEntries = (map?: object) => !!map && Object.keys(map).length > 0;
  const hasUserData = (user?: SiteUserData | null) =>
    hasEntries(user?.connectionInfoMap) ||
    hasEntries(user?.connectionPreferenceMap) ||
    hasEntries(user?.protocolConnectionPreferenceMap) ||
    Object.values(user?.connectionInfo || {}).some(Boolean);

  return (
    hasUserData(state.userMap?.[state.currentAccountId || ""]) ||
    hasUserData(state.currentUser) ||
    hasEntries(state.currentConnectionInfoMap) ||
    hasEntries(state.currentConnectionPreferenceMap)
  );
};

const normalizeStoredConnections = (state: ConnectionState) => {
  restoreMissingCurrentAccount(state);
  const clearSite = (site?: SiteUserData | null) => {
    if (!site) return;
    if (site.clientLoginPolicy?.reauth_on_exit) site.bearerToken = "";
    normalizeStoredConnection(site.connectionInfo);
    Object.values(site.connectionInfoMap || {}).forEach(normalizeStoredConnection);
    Object.values(site.connectionPreferenceMap || {}).forEach(normalizeStoredConnection);
  };

  Object.values(state.userMap || {}).forEach(clearSite);
  clearSite(state.currentUser);
  Object.values(state.currentConnectionInfoMap || {}).forEach(normalizeStoredConnection);
  Object.values(state.currentConnectionPreferenceMap || {}).forEach(normalizeStoredConnection);
};

// 其实应该叫做 accountInfoStore 比较好
export const useUserInfoStore = defineStore(
  "userInfo",
  () => {
    const currentAccountId = ref("");
    const currentSite = ref("");
    const loggedIn = ref(false);
    const canRequestConnection = ref<boolean>();

    const currentUser = ref<UserData | null>(null);
    const currentOrganizations = ref<PermOrgItem[]>([]);
    const userMap = ref<Record<string, SiteUserData>>({});
    const clientLock = isDesktopRuntime() ? useClientLockState() : null;
    const currentRdpClientOption = ref<RdpGraphics>({});
    const currentConnectionInfoMap = ref<Record<string, ConnectionInfo>>({});
    const currentConnectionPreferenceMap = ref<Record<string, ConnectionPreferenceInfo>>({});
    const hasSavedAssetConnections = computed(() =>
      hasSavedConnections({
        currentAccountId: currentAccountId.value,
        userMap: userMap.value,
        currentUser: currentUser.value,
        currentConnectionInfoMap: currentConnectionInfoMap.value,
        currentConnectionPreferenceMap: currentConnectionPreferenceMap.value
      })
    );

    let accountSwitchGeneration = 0;
    let sessionActivation = Promise.resolve(true);

    // Keep main-process activation and renderer publication together, including login/restoration.
    const withSessionActivation = (activate: () => Promise<boolean>) => {
      sessionActivation = sessionActivation.then(activate, activate);
      return sessionActivation;
    };

    const hasUser = computed(() => Object.keys(userMap.value).length > 0);
    const orgId = computed(() => currentUser.value?.org?.id || "");

    /**
     * @description 将当前前端会话同步给 Electron 请求层
     * @param accountId
     * @param userData
     */
    const syncApiSession = async (
      accountId: string,
      userData: UserData,
      connectionId?: number,
      requireUnlocked?: boolean,
      lockedSwitch?: boolean
    ) => {
      if (!isDesktopRuntime()) return true;
      if (!accountId || !userData.bearerToken) return false;

      try {
        const result = await desktopInvoke<DesktopConnectionResult>(
          lockedSwitch ? "client_lock_switch_activate" : "set_api_session",
          {
            sessionKey: accountId,
            orgId: userData.org?.id || "",
            connectionId,
            ...(!lockedSwitch ? { origin: userData.site, bearerToken: userData.bearerToken } : {}),
            ...(requireUnlocked ? { requireUnlocked: true } : {})
          }
        );
        return result?.status === "success";
      } catch (error) {
        console.error("sync api session failed", error);
        return false;
      }
    };

    watch(
      [currentAccountId, currentUser],
      ([accountId, userData]) => {
        restoreMissingCurrentAccount({ currentAccountId: accountId, currentUser: userData, userMap: userMap.value });
        if (clientLock?.value?.sessionId === accountId && clientLock.value.locked) return;
        if (loggedIn.value && accountId && userData) void syncApiSession(accountId, userData);
      },
      { immediate: true }
    );

    /**
     * @description 设置用户登录状态
     * @param l
     */
    const setUserLoggedIn = (l: boolean) => {
      loggedIn.value = l;
    };

    const setClientLoginSession = (accountId: string, session: ClientLoginSession) => {
      const user = userMap.value[accountId];
      if (!user) return false;
      const previous = user.clientLoginSession;
      if (
        previous &&
        (Date.parse(previous.authenticated_at) > Date.parse(session.authenticated_at) ||
          (Date.parse(previous.authenticated_at) === Date.parse(session.authenticated_at) &&
            Date.parse(previous.server_time) > Date.parse(session.server_time)))
      )
        return false;
      // A site can contain multiple accounts; activity and deadlines belong to one login only.
      user.clientLoginSession = session;
      if (accountId === currentAccountId.value && currentUser.value) currentUser.value.clientLoginSession = session;
      return true;
    };

    const markSessionExpired = (accountId: string, reason?: string, session?: ClientLoginSession) => {
      if (session && !setClientLoginSession(accountId, session)) return false;
      const user = userMap.value[accountId];
      const incomingReason = normalizeClientLoginReason(reason);
      const expiredReason =
        incomingReason === "unknown" ? user?.sessionExpiredReason || incomingReason : incomingReason;
      if (user) {
        user.sessionExpired = true;
        user.sessionExpiredReason = expiredReason;
        user.bearerToken = "";
      }
      if (accountId === currentAccountId.value) {
        loggedIn.value = false;
        if (currentUser.value) {
          (currentUser.value as SiteUserData).sessionExpired = true;
          (currentUser.value as SiteUserData).sessionExpiredReason = expiredReason;
          currentUser.value.bearerToken = "";
        }
      }
      return true;
    };

    const setClientLoginPolicy = (accountId: string, policy: ClientLoginPolicy) => {
      if (userMap.value[accountId]) userMap.value[accountId].clientLoginPolicy = policy;
      if (currentUser.value && accountId === currentAccountId.value) {
        currentUser.value.clientLoginPolicy = policy;
      }
    };

    const setCommandExecutionEnabled = (enabled: boolean) => {
      if (currentUser.value) currentUser.value.commandExecutionEnabled = enabled;

      const userData = userMap.value[currentAccountId.value];
      if (userData) userData.commandExecutionEnabled = enabled;
    };

    /**
     * @description 获取用户数据
     * @param accountId
     */
    const getUserData = (accountId: string) => {
      if (!(accountId in userMap.value)) {
        return null;
      }

      return userMap.value[accountId];
    };

    const selectAccountForLogin = (accountId: string) => {
      if (loggedIn.value) return;
      const user = getUserData(accountId);
      if (!user) return;
      currentAccountId.value = accountId;
      currentSite.value = user.site;
      currentUser.value = user;
      currentOrganizations.value = [];
      currentConnectionInfoMap.value = user.connectionInfoMap || {};
      currentConnectionPreferenceMap.value = user.connectionPreferenceMap || {};
      currentRdpClientOption.value = user.rdpClientOption || {};
    };

    /**
     * @description 设置用户数据
     * @param accountId
     * @param userData
     */
    const setUserData = (accountId: string, userData: UserData, previousAccountId = accountId) => {
      const previous = userMap.value[previousAccountId];
      const next: SiteUserData = {
        ...previous,
        ...userData,
        sessionExpired: false,
        sessionExpiredReason: undefined,
        accountId,
        connectionInfoMap: previous?.connectionInfoMap || {},
        connectionPreferenceMap: previous?.connectionPreferenceMap || {},
        protocolConnectionPreferenceMap: previous?.protocolConnectionPreferenceMap || {},
        rdpClientOption: previous?.rdpClientOption || {}
      };
      enforceOrganizationLicense(next);

      userMap.value[accountId] = next;
      currentUser.value = next;
      currentAccountId.value = accountId;
      currentSite.value = next.site;
      loggedIn.value = true;
      syncApiSession(accountId, next);

      // 初始化当前站点连接信息映射、偏好映射以及 RDP 客户端选项
      currentConnectionInfoMap.value = next.connectionInfoMap || {};
      currentConnectionPreferenceMap.value = next.connectionPreferenceMap || {};
      currentRdpClientOption.value = next.rdpClientOption || {};
    };

    const deletingAccounts = shallowReactive(new Map<string, Promise<void>>());
    const isLoggingOut = computed(() => deletingAccounts.size > 0);
    /**
     * @description 删除用户数据
     * @param accountId
     */
    const deleteUserData = (
      accountId: string,
      options: { alreadyLoggedOut?: boolean; removeExpiredAccounts?: boolean } = {}
    ): Promise<void> => {
      const pending = deletingAccounts.get(accountId);
      if (pending) return pending;
      const userData = userMap.value[accountId];
      if (!userData) return Promise.resolve();

      // Both an explicit logout and a main-process expiry can finish the same removal.
      // Join the whole operation, including activation of the replacement account.
      const deleting = Promise.resolve()
        .then(async () => {
          if (userMap.value[accountId] !== userData) return;
          const startingGeneration = accountSwitchGeneration;
          if (isDesktopRuntime() && !options.alreadyLoggedOut) {
            await desktopInvoke("logout", {
              name: "main",
              site: userData.site,
              sessionId: accountId
            });
          }

          // Do not delete a newer login or invalidate a switch started by another removal.
          if (userMap.value[accountId] !== userData) return;
          delete userMap.value[accountId];
          if (accountId !== currentAccountId.value) return;

          const newerSwitch = accountSwitchGeneration !== startingGeneration;
          if (!newerSwitch) ++accountSwitchGeneration;
          currentAccountId.value = "";
          currentSite.value = "";
          loggedIn.value = false;
          currentUser.value = null;
          currentRdpClientOption.value = {};
          currentConnectionInfoMap.value = {};
          currentConnectionPreferenceMap.value = {};
          currentOrganizations.value = [];

          if (!hasUser.value) {
            nextTick(() => {
              useEventBus().emit("clearAssets", undefined);
            });
            return;
          }
          if (newerSwitch) return;

          await selectNextAccount(userData.site, options);
        })
        .finally(() => {
          if (deletingAccounts.get(accountId) === deleting) deletingAccounts.delete(accountId);
        });
      deletingAccounts.set(accountId, deleting);
      return deleting;
    };

    // Retryable account handoff; unknown/network failures retain their saved login.
    async function selectNextAccount(previousSite: string, options: { removeExpiredAccounts?: boolean } = {}) {
      if (currentAccountId.value || loggedIn.value) return;
      const siteAddress = (site: string) => {
        const value = site.trim().replace(/\/+$/, "");
        try {
          return new URL(value).href.replace(/\/+$/, "");
        } catch {
          return value;
        }
      };
      const sourceSite = siteAddress(previousSite);
      const groups = new Map<string, string[]>([[sourceSite, []]]);
      for (const [id, account] of Object.entries(userMap.value)) {
        if (account.sessionExpired && !options.removeExpiredAccounts) continue;
        const address = siteAddress(account.site);
        const group = groups.get(address) || [];
        group.push(id);
        groups.set(address, group);
      }
      for (const id of [...groups.values()].flat()) {
        if (!userMap.value[id]) continue;
        if (userMap.value[id].sessionExpired) {
          if (options.removeExpiredAccounts) {
            const generation = accountSwitchGeneration;
            await deleteUserData(id);
            if (generation !== accountSwitchGeneration) return;
          }
          continue;
        }
        const switching = setCurrentAccount(id).catch(() => false);
        const generation = accountSwitchGeneration;
        const switched = await switching;
        if (switched) {
          loggedIn.value = true;
          return;
        }
        // A newer user-initiated switch owns the next selection. Cancellation also stops fallback.
        if (generation !== accountSwitchGeneration || switched === undefined) return;
        // Only an explicit authentication failure marks a candidate expired. Network
        // failures keep its saved login while fallback tries the next account.
        if (options.removeExpiredAccounts && userMap.value[id]?.sessionExpired) {
          await deleteUserData(id);
          if (generation !== accountSwitchGeneration) return;
        }
      }
    }

    /**
     * @description 设置当前账号
     * @param accountId
     */
    async function setCurrentAccount(
      accountId: string,
      options: {
        beforeSwitch?: () => Promise<void | boolean>;
        onAuthRequired?: () => void | Promise<void>;
        prepareTarget?: (result: DesktopConnectionResult) => Promise<boolean>;
        requireUnlocked?: boolean;
        lockedSwitch?: boolean;
        compatibilityConfirmationId?: number;
      } = {}
    ): Promise<boolean | undefined> {
      const desktop = isDesktopRuntime();
      const generation = desktop ? ++accountSwitchGeneration : 0;
      const userData = getUserData(accountId);

      if (!userData) {
        currentConnectionInfoMap.value = {};
        currentConnectionPreferenceMap.value = {};
        currentRdpClientOption.value = {};
        return false;
      }

      let connectionId: number | undefined;
      let nextUser = { ...userData };
      if (desktop) {
        useClientCompatibility().dismiss();
        const result = await desktopInvoke<
          DesktopConnectionResult & { bearer?: string; profile?: { status: number; data?: string } }
        >(options.lockedSwitch ? "client_lock_switch_prepare" : "bootstrap_auth_session", {
          sessionId: accountId,
          compatibilityConfirmationId: options.compatibilityConfirmationId,
          ...(!options.lockedSwitch ? { site: userData.site } : {})
        });
        if (generation !== accountSwitchGeneration || getUserData(accountId) !== userData || result?.status === "stale")
          return false;
        if (result?.status === "confirmation-required" && result.compatibility) {
          // Cancellation is distinct from a failed switch so the caller can finish quietly.
          if (!(await useClientCompatibility().show(result.compatibility))) return;
          if (generation !== accountSwitchGeneration) return false;
          return setCurrentAccount(accountId, {
            ...options,
            compatibilityConfirmationId:
              result.compatibility.reason === "tls" ? undefined : result.compatibility_confirmation_id
          });
        }
        if (result?.status === "auth-required" || result?.profile?.status === 401 || result?.profile?.status === 403) {
          markSessionExpired(accountId, result?.client_login_reason, result?.client_login_session);
          await options.onAuthRequired?.();
          return false;
        }
        if (
          result?.status !== "success" ||
          !result.connection_id ||
          !result.bearer ||
          !result.profile ||
          result.profile.status < 200 ||
          result.profile.status >= 300
        ) {
          return false;
        }
        connectionId = result.connection_id;
        if (options.prepareTarget && !(await options.prepareTarget(result))) return;
        if (generation !== accountSwitchGeneration || getUserData(accountId) !== userData) return false;
        if (result.profile.data) {
          try {
            const profile = JSON.parse(result.profile.data);
            if (typeof profile.username === "string") nextUser.username = profile.username;
          } catch {
            // Keep saved display metadata when the optional profile body cannot be read.
          }
        }
        nextUser = {
          ...nextUser,
          bearerToken: result.bearer,
          sessionExpired: false,
          sessionExpiredReason: undefined,
          clientLoginPolicy: result.client_login_policy,
          clientLoginSession: result.client_login_session
        };
      }
      enforceOrganizationLicense(nextUser);
      const activate = async () => {
        if (desktop && generation !== accountSwitchGeneration) return false;
        if ((await options.beforeSwitch?.()) === false) return false;
        if (getUserData(accountId) !== userData) return false;
        if (
          desktop &&
          (generation !== accountSwitchGeneration ||
            !(await syncApiSession(accountId, nextUser, connectionId, options.requireUnlocked, options.lockedSwitch)))
        )
          return false;
        if (getUserData(accountId) !== userData) return false;
        // Once main accepts this session, publish it even if another preflight has started.
        // Its activation must wait for this publication, so a failed newer check keeps both sides aligned.
        userMap.value[accountId] = nextUser;
        currentAccountId.value = accountId;
        currentSite.value = nextUser.site;
        currentUser.value = nextUser;
        currentOrganizations.value = nextUser.availableOrgs || [];

        // 同步当前站点的连接信息映射、偏好映射以及 RDP 客户端选项
        currentConnectionInfoMap.value = nextUser.connectionInfoMap || {};
        currentConnectionPreferenceMap.value = nextUser.connectionPreferenceMap || {};
        currentRdpClientOption.value = nextUser.rdpClientOption || {};
        if (desktop) loggedIn.value = true;
        return true;
      };
      return desktop ? withSessionActivation(activate) : activate();
    }

    /**
     * @description 设置当前组织
     * @param org
     */
    const setCurrentOrg = (org: PermOrgItem) => {
      if (!currentUser.value || !currentAccountId.value) {
        console.error("No current user or site when setting organization");
        return;
      }

      if (currentUser.value.xpackLicenseValid === false) {
        org = getDefaultOrganization(currentOrganizations.value);
      }

      const currentOrg: CurrentOrg = {
        ...org,
        comment: org.comment || ""
      };
      const updatedUserData: UserData = {
        ...currentUser.value,
        org: currentOrg
      };

      currentUser.value = updatedUserData;
      userMap.value[currentAccountId.value] = updatedUserData;

      if (isDesktopRuntime()) {
        void desktopInvoke("set_api_org", {
          orgId: org.id
        }).catch((error) => {
          console.error("sync api org failed", error);
        });
      } else {
        setWebOrgId(org.id);
      }
    };

    /**
     * @description 设置当前组织列表
     * @param orgs
     */
    const setOrganizations = (orgs: PermOrgItem[]) => {
      currentOrganizations.value = orgs;

      if (currentUser.value && currentAccountId.value) {
        const updatedUserData = {
          ...currentUser.value,
          availableOrgs: orgs
        };

        userMap.value[currentAccountId.value] = updatedUserData as SiteUserData;
        currentUser.value = updatedUserData;
        if (updatedUserData.xpackLicenseValid === false) setCurrentOrg(updatedUserData.org);
      }
    };

    /**
     * @description 设置用户连接信息
     * @param connectionInfo
     */
    const setConnectionInfoToUser = (connectionInfo: ConnectionInfo) => {
      if (!currentUser.value) {
        return;
      }

      const next = { ...connectionInfo };
      normalizeStoredConnection(next);
      currentUser.value.connectionInfo = next;
    };

    /**
     * @description 获取资产连接信息
     * @param assetId 资产 ID
     */
    const getConnectionInfoForAsset = (assetId: string) => {
      if (!currentAccountId.value) return null;

      const siteData = userMap.value[currentAccountId.value];
      return siteData?.connectionInfoMap?.[assetId] || null;
    };

    /**
     * @description 获取资产连接偏好
     * @param assetId 资产 ID
     */
    const getConnectionPreferenceForAsset = (assetId: string) => {
      if (!currentAccountId.value) return null;

      const siteData = userMap.value[currentAccountId.value];
      return siteData?.connectionPreferenceMap?.[assetId] || null;
    };

    /**
     * @description 获取协议连接偏好
     * @param protocol 协议名称
     */
    const getConnectionPreferenceForProtocol = (protocol: string) => {
      if (!currentAccountId.value || !protocol) return null;

      const siteData = userMap.value[currentAccountId.value];
      return siteData?.protocolConnectionPreferenceMap?.[protocol.toLowerCase()] || null;
    };

    /**
     * @description 设置资产连接信息
     * @param assetId
     * @param connectionInfo
     */
    const setConnectionInfoForAsset = (assetId: string, connectionInfo: ConnectionInfo) => {
      if (!currentAccountId.value) return;
      const accountId = currentAccountId.value;
      const siteData = userMap.value[accountId];

      if (!siteData) return;

      if (!siteData.connectionInfoMap) {
        siteData.connectionInfoMap = {};
      }

      const existing = siteData.connectionInfoMap[assetId];
      const incomingProtocols = (connectionInfo.availableProtocols || [])
        .map((p) => (typeof p === "string" ? p.trim() : ""))
        .filter((p) => p.length > 0);

      const mergedProtocols =
        incomingProtocols.length > 0 ? Array.from(new Set(incomingProtocols)) : existing?.availableProtocols;

      const nextConnectionInfo: ConnectionInfo = {
        ...(existing || {}),
        ...connectionInfo,
        ...(mergedProtocols && mergedProtocols.length > 0 ? { availableProtocols: mergedProtocols } : {})
      };
      normalizeStoredConnection(nextConnectionInfo);
      if (existing && areConnectionInfoValuesEqual(existing, nextConnectionInfo)) return;
      siteData.connectionInfoMap[assetId] = nextConnectionInfo;

      currentConnectionInfoMap.value = { ...siteData.connectionInfoMap };
    };

    /**
     * @description 删除资产连接信息
     * @param assetId
     */
    const deleteConnectionInfoForAsset = (assetId: string) => {
      if (!currentAccountId.value) return;
      const siteData = userMap.value[currentAccountId.value];

      if (!siteData?.connectionInfoMap?.[assetId]) return;

      delete siteData.connectionInfoMap[assetId];
      currentConnectionInfoMap.value = { ...siteData.connectionInfoMap };
    };

    const resetAssetConnections = (user: SiteUserData) => {
      user.connectionInfo = { protocol: "", username: "" };
      user.connectionInfoMap = {};
      user.connectionPreferenceMap = {};
      user.protocolConnectionPreferenceMap = {};
    };

    // Persistence writes the whole userMap, including accounts inactive in this window.
    const applyConnectionClear = (scope: ConnectionScope) => {
      const user = userMap.value[scope.accountId];
      if (!user || user.site !== scope.site || user.userId !== scope.userId) return false;
      resetAssetConnections(user);

      const current = currentUser.value;
      if (
        current &&
        currentAccountId.value === scope.accountId &&
        currentSite.value === scope.site &&
        current.userId === scope.userId
      ) {
        // Hydration can leave currentUser and userMap with separate copies.
        if (current !== user) resetAssetConnections(current);
        currentConnectionInfoMap.value = {};
        currentConnectionPreferenceMap.value = {};
      }
      return true;
    };

    const cleared = useBroadcastChannel<ConnectionScope, ConnectionScope>({ name: "luna-clear-asset-connections" });
    watch(cleared.data, (scope) => {
      if (scope?.accountId && scope.site) applyConnectionClear(scope);
    });

    const clearSavedAssetConnections = async () => {
      const accountId = currentAccountId.value;
      const current = currentUser.value;
      if (!loggedIn.value || !accountId || !current) return false;
      const scope = { accountId, userId: current.userId, site: currentSite.value };
      if (!applyConnectionClear(scope)) return false;

      // Verify our write before another window persists its own active account.
      await nextTick();
      try {
        const saved = JSON.parse(localStorage.getItem(USER_INFO_KEY) || "{}") as ConnectionState;
        return saved.currentAccountId === accountId && !hasSavedConnections(saved);
      } catch {
        return false;
      } finally {
        cleared.post(scope);
      }
    };

    /**
     * @description 设置资产连接偏好
     * @param assetId
     * @param preference
     */
    const setConnectionPreferenceForAsset = (assetId: string, preference: ConnectionPreferenceInfo) => {
      if (!currentAccountId.value) return;
      const accountId = currentAccountId.value;
      const siteData = userMap.value[accountId];

      if (!siteData) return;

      if (!siteData.connectionPreferenceMap) {
        siteData.connectionPreferenceMap = {};
      }

      const existing = siteData.connectionPreferenceMap[assetId];
      const incomingProtocols = (preference.availableProtocols || [])
        .map((p) => (typeof p === "string" ? p.trim() : ""))
        .filter((p) => p.length > 0);

      const mergedProtocols =
        incomingProtocols.length > 0 ? Array.from(new Set(incomingProtocols)) : existing?.availableProtocols;

      siteData.connectionPreferenceMap[assetId] = {
        ...(existing || {}),
        ...preference,
        ...(mergedProtocols && mergedProtocols.length > 0 ? { availableProtocols: mergedProtocols } : {})
      };
      normalizeStoredConnection(siteData.connectionPreferenceMap[assetId]);

      currentConnectionPreferenceMap.value = { ...siteData.connectionPreferenceMap };
    };

    /**
     * @description 设置协议连接偏好
     * @param protocol 协议名称
     * @param preference 连接偏好
     */
    const setConnectionPreferenceForProtocol = (protocol: string, preference: ProtocolConnectionPreferenceInfo) => {
      if (!currentAccountId.value || !protocol || !preference.connectMethod) return;
      const siteData = userMap.value[currentAccountId.value];

      if (!siteData) return;

      if (!siteData.protocolConnectionPreferenceMap) {
        siteData.protocolConnectionPreferenceMap = {};
      }

      siteData.protocolConnectionPreferenceMap[protocol.toLowerCase()] = preference;
    };

    /**
     * @description 设置 RDP 客户端选项
     * @param rdpClientOption
     */
    const setRdpClientOption = (rdpClientOption: RdpGraphics) => {
      currentRdpClientOption.value = rdpClientOption;

      // 同步到当前站点的用户数据中，便于持久化/切换站点后恢复
      if (currentAccountId.value && userMap.value[currentAccountId.value]) {
        const accountId = currentAccountId.value;
        const siteData = userMap.value[accountId] as SiteUserData;

        userMap.value[accountId] = {
          ...siteData,
          rdpClientOption
        } as SiteUserData;
      }
    };

    return {
      orgId,
      userMap,
      loggedIn,
      canRequestConnection,
      isLoggingOut,
      currentAccountId,
      currentSite,
      currentUser,
      currentOrganizations,
      currentRdpClientOption,
      currentConnectionInfoMap,
      currentConnectionPreferenceMap,

      setUserData,
      getUserData,
      selectAccountForLogin,
      setCurrentOrg,
      setCurrentAccount,
      selectNextAccount,
      withSessionActivation,
      deleteUserData,
      setUserLoggedIn,
      markSessionExpired,
      setClientLoginPolicy,
      setClientLoginSession,
      setCommandExecutionEnabled,
      setOrganizations,
      setRdpClientOption,
      setConnectionInfoToUser,
      getConnectionInfoForAsset,
      setConnectionInfoForAsset,
      deleteConnectionInfoForAsset,
      hasSavedAssetConnections,
      clearSavedAssetConnections,
      getConnectionPreferenceForAsset,
      setConnectionPreferenceForAsset,
      getConnectionPreferenceForProtocol,
      setConnectionPreferenceForProtocol
    };
  },
  {
    persist: typeof localStorage !== "undefined" && {
      key: USER_INFO_KEY,
      storage: localStorage,
      serializer: { serialize: serializeUserInfo, deserialize: JSON.parse },
      afterHydrate: ({ store }) => {
        normalizeStoredConnections(store.$state as Parameters<typeof normalizeStoredConnections>[0]);
        store.$persist();
      },
      pick: [
        "userMap",
        "loggedIn",
        "currentUser",
        "currentAccountId",
        "currentSite",
        "currentOrganizations",
        "currentRdpClientOption",
        "currentConnectionInfoMap",
        "currentConnectionPreferenceMap"
      ]
    }
  }
);

if (import.meta.hot) {
  const hot = import.meta.hot;
  const update = acceptHMRUpdate(useUserInfoStore, hot);
  hot.accept((module) => {
    const pinia = hot.data.pinia || getActivePinia();
    const store = pinia?.state.value.userInfo ? useUserInfoStore(pinia) : undefined;
    // Pinia merges hot state against default keys, which drops entries from dynamic dictionaries.
    const dictionaries = store && {
      userMap: { ...store.userMap },
      currentRdpClientOption: { ...store.currentRdpClientOption },
      currentConnectionInfoMap: { ...store.currentConnectionInfoMap },
      currentConnectionPreferenceMap: { ...store.currentConnectionPreferenceMap }
    };
    update(module);
    if (store && dictionaries) store.$patch(dictionaries);
  });
}
