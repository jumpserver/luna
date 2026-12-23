import type { PublicSettings } from "~/composables/useApiRequest";
import type { SiteUserData } from "~/store/modules/userInfo";
import type {
  ClientLoginSession,
  ConnectionInfo,
  ConnectionPreferenceInfo,
  CurrentOrg,
  PermissionOrgs,
  PermOrgItem,
  RdpGraphics,
  UserData,
  UserIntiInfo
} from "~/types";
import type { DesktopConnectionResult } from "~/types/clientCompatibility";
import { ApiRequestError, getUserPermissions, getWebSessionProfile } from "~/composables/useApiRequest";
import { useClientAccountHandoff } from "~/composables/useClientAccountHandoff";
import { useClientCompatibility } from "~/composables/useClientCompatibility";
import { useClientLockState } from "~/composables/useClientLockState";
import {
  closeCurrentSiteWorkspace,
  confirmLeaveCurrentSiteSessions,
  hasActiveSiteSessions,
  hasActiveWorkspaceSessions
} from "~/composables/useSiteAccountSwitch";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { clientLoginExpiryMessage, restoreMissingCurrentAccount } from "~/utils/clientLoginPolicy";
import {
  recordedOrganizationForBootstrap,
  resolveOrganizationSelection,
  selectWorkbenchOrganizations
} from "~/utils/organization";
import {
  COMMUNITY_WORKSPACE_BRAND,
  resolveWorkspaceBrand,
  resolveWorkspaceFavicon,
  WORKSPACE_BRAND_STATE_KEY,
  WORKSPACE_FAVICON_STATE_KEY
} from "~/utils/pageTitle";
import { pageLocation } from "~/utils/runtime";

interface BootstrapResponse {
  data: string;
  status?: number;
}
type LoginPayload = UserIntiInfo &
  DesktopConnectionResult & {
    bearer: string;
    profile: BootstrapResponse;
    current_org: BootstrapResponse;
    permission_orgs: BootstrapResponse;
  };
interface PersistedUserSnapshot {
  loggedIn?: boolean;
  currentAccountId?: string;
  currentSite?: string;
  currentUser?: SiteUserData | null;
  currentOrganizations?: PermOrgItem[];
  userMap?: Record<string, SiteUserData>;
  currentRdpClientOption?: RdpGraphics;
  currentConnectionInfoMap?: Record<string, ConnectionInfo>;
  currentConnectionPreferenceMap?: Record<string, ConnectionPreferenceInfo>;
}

const BOOTSTRAP_RETRY_DELAYS_MS = [0, 500, 1000, 2000, 3000];
const WEB_ORGANIZATION_BOOTSTRAP_TIMEOUT_MS = 3_000;
let bootstrapRetryTimer: ReturnType<typeof setTimeout> | null = null;
let lastBootstrapFailure: "network" | "server" | null = null;
let bootstrapPromise: Promise<boolean> | null = null;
let organizationRefresh: { account: string; promise: Promise<void> } | null = null;

const wait = (delay: number) => new Promise((resolve) => setTimeout(resolve, delay));
const withOrganizationBootstrapTimeout = <T>(request: Promise<T>, fallback: T) =>
  Promise.race([request, wait(WEB_ORGANIZATION_BOOTSTRAP_TIMEOUT_MS).then(() => fallback)]);

const classifyBootstrapFailure = (payload: LoginPayload | null | undefined): "auth" | "network" | "server" | null => {
  if (!payload || payload.status !== "success") return "auth";

  const profileStatus = Number(payload.profile?.status ?? 0);
  if (profileStatus >= 400 && profileStatus < 500) return "auth";
  if (profileStatus === 0) return "network";
  if (profileStatus >= 500 || profileStatus < 200 || profileStatus >= 300) return "server";

  return null;
};

const parseApiData = <T>(value: { data?: string } | undefined, fallback: T): T => {
  if (!value?.data) return fallback;

  try {
    return JSON.parse(value.data) as T;
  } catch (err) {
    console.error("parse login response failed", err);
    return fallback;
  }
};

export const useAuthSession = () => {
  // vue-i18n's useI18n() requires setup(); this composable also runs from route middleware.
  const nuxtApp = useNuxtApp();
  const t = (key: string, params: Record<string, string> = {}) => String(nuxtApp.$i18n.t(key, params));
  const toast = useToast();
  const localePath = useLocalePath();
  const userInfoStore = useUserInfoStore();
  const { currentAccountId, userMap } = storeToRefs(userInfoStore);
  const { notice: expiredSessionNotice, handoff: expiredSessionHandoff } = useClientAccountHandoff();
  const lockLogoutPending = useState("client-lock-logout-pending", () => false);
  const lockLogoutRecovery = useState<string | null>("client-lock-logout-recovery", () => null);
  const clientLock = useClientLockState();
  const settingsOpen = useState("settings-open", () => false);
  const webWorkspaceBrand = useState<string>(WORKSPACE_BRAND_STATE_KEY, () => COMMUNITY_WORKSPACE_BRAND);
  const webWorkspaceFavicon = useState<string>(WORKSPACE_FAVICON_STATE_KEY, () => "");
  const authReady = useState("auth-bootstrap-ready", () => false);
  let expiredWorkspaceCleanup = Promise.resolve();

  const applyLoginPayload = async (
    payload: LoginPayload | null | undefined,
    options: { showToast?: boolean; navigateHome?: boolean; accountId?: string; siteName?: string } = {}
  ) => {
    if (!payload || payload.status !== "success") return false;

    const {
      profile,
      bearer,
      current_org,
      resolved_site,
      permission_orgs,
      xpack_license_valid,
      security_command_execution
    } = payload;
    const profileData = parseApiData<any>(profile, null);
    const currentOrgData = parseApiData<any>(current_org, null);
    const permissionOrgData = parseApiData<PermissionOrgs>(permission_orgs, {} as PermissionOrgs);
    const resolvedSite = resolved_site || "";
    const accountId = options.accountId || currentAccountId.value || resolvedSite;

    if (!profileData || !resolvedSite || !accountId) return false;

    const authenticatedUserId = typeof profileData.id === "string" ? profileData.id.trim() : "";
    const siteAddress = (site: string) => {
      try {
        return new URL(site.trim()).href.replace(/\/+$/, "");
      } catch {
        return site.trim().replace(/\/+$/, "");
      }
    };
    // A login attempt has its own session key; the account identity comes from the verified profile.
    const duplicateAccounts = authenticatedUserId
      ? Object.entries(userMap.value).filter(
          ([id, user]) =>
            id !== accountId &&
            user.userId === authenticatedUserId &&
            siteAddress(user.site) === siteAddress(resolvedSite)
        )
      : [];
    const previousAccountId = userMap.value[accountId]
      ? accountId
      : (duplicateAccounts.find(([id]) => id === currentAccountId.value) || duplicateAccounts.at(-1))?.[0];
    const existingUser = previousAccountId ? userMap.value[previousAccountId] : undefined;
    const siteName = options.siteName || existingUser?.siteName || resolvedSite;
    const userId = authenticatedUserId || existingUser?.userId || "";
    const currentUser = userInfoStore.currentUser;
    const keepingWorkspace = isDesktopRuntime() && Boolean(currentUser) && (await hasActiveSiteSessions());
    const sameIdentity = Boolean(
      currentUser?.userId &&
      currentUser.userId === authenticatedUserId &&
      currentAccountId.value === accountId &&
      currentUser.site === resolvedSite
    );
    // A browser may authenticate a different user while reusing a saved site.
    // Only the same identity can keep the previous user's live transports.
    if (keepingWorkspace && !sameIdentity && !(await confirmLeaveCurrentSiteSessions("login"))) return false;

    const availableOrgs = selectWorkbenchOrganizations(permissionOrgData);
    const selectedOrg = resolveOrganizationSelection(
      availableOrgs,
      recordedOrganizationForBootstrap(
        existingUser?.org,
        currentOrgData && typeof currentOrgData === "object" ? currentOrgData : null
      )
    );
    const currentOrg: CurrentOrg | null = selectedOrg ? { ...selectedOrg, comment: selectedOrg.comment || "" } : null;

    const userData: UserData = {
      accountId,
      userId,
      siteName,
      name: profileData.name,
      username: typeof profileData.username === "string" ? profileData.username : undefined,
      bearerToken: bearer,
      clientLoginPolicy: payload.client_login_policy,
      clientLoginSession: payload.client_login_session,
      site: resolvedSite,
      org: currentOrg || {
        id: "",
        name: "",
        is_root: false,
        is_default: false,
        is_system: false,
        comment: ""
      },
      system_roles: profileData.system_roles,
      availableOrgs,
      xpackLicenseValid: xpack_license_valid === true,
      commandExecutionEnabled: security_command_execution === true,
      connectionInfo: {
        protocol: "",
        username: ""
      }
    };

    const publishSession = () => {
      userInfoStore.setUserData(accountId, userData, previousAccountId);
      if (expiredSessionNotice.value === accountId) expiredSessionNotice.value = null;

      userInfoStore.setOrganizations(availableOrgs);
      if (currentOrg?.id) {
        userInfoStore.setCurrentOrg(currentOrg);
      }
      userInfoStore.setUserLoggedIn(true);
    };

    if (isDesktopRuntime()) {
      if (Number(profile.status) < 200 || Number(profile.status) >= 300) return false;
      const applied = await userInfoStore.withSessionActivation(async () => {
        const activation = await desktopInvoke<DesktopConnectionResult>("set_api_session", {
          sessionKey: accountId,
          origin: resolvedSite,
          connectionId: payload.connection_id,
          orgId: existingUser?.org?.id || ""
        });
        if (activation?.status !== "success") return false;
        publishSession();
        return true;
      });
      if (!applied) return false;
    } else {
      publishSession();
    }

    // Only retire old sessions after the new one is active; logout also clears the main-process tokens.
    await Promise.all(
      duplicateAccounts.map(async ([id, user]) => {
        if (userMap.value[id] !== user) return;
        try {
          await userInfoStore.deleteUserData(id);
        } catch (error) {
          console.error("remove duplicate login failed", error);
        }
      })
    );

    if (options.showToast !== false) {
      toast.add({
        title: t("Login.LoginSuccess"),
        color: "success",
        icon: "i-lucide-circle-check",
        progress: true
      });
    }

    if (options.navigateHome !== false && !(keepingWorkspace && sameIdentity)) {
      await navigateTo({
        path: localePath({ path: "/" })
      });
    }

    return true;
  };

  const getPersistedAccount = () => {
    const accountId = currentAccountId.value || Object.keys(userMap.value || {})[0] || "";
    const userData = userMap.value[accountId];

    if (!accountId || !userData?.site) return null;

    return { accountId, userData };
  };

  const restorePersistedSnapshot = () => {
    if (!import.meta.client) return false;

    try {
      const raw = globalThis.localStorage?.getItem("userInfoV2");
      if (!raw) {
        console.info("restore persisted userInfo skipped: storage empty");
        return false;
      }

      const parsed = JSON.parse(raw) as PersistedUserSnapshot;
      restoreMissingCurrentAccount(parsed);
      const snapshotAccountId = parsed.currentAccountId || "";

      if (!snapshotAccountId || !parsed.userMap?.[snapshotAccountId]) {
        console.info("restore persisted userInfo skipped: invalid snapshot", parsed);
        return false;
      }

      userInfoStore.$patch({
        // Only restore the remembered account context here. Real login state
        // must be revalidated against the backend session/token on startup.
        loggedIn: false,
        currentAccountId: snapshotAccountId,
        currentSite: parsed.userMap[snapshotAccountId].site || parsed.currentSite || "",
        currentUser: parsed.currentUser || null,
        currentOrganizations: parsed.currentOrganizations || [],
        userMap: parsed.userMap,
        currentRdpClientOption: parsed.currentRdpClientOption || {},
        currentConnectionInfoMap: parsed.currentConnectionInfoMap || {},
        currentConnectionPreferenceMap: parsed.currentConnectionPreferenceMap || {}
      });

      if (!isDesktopRuntime()) void userInfoStore.setCurrentAccount(snapshotAccountId);
      userInfoStore.setUserLoggedIn(false);
      console.info("restore persisted userInfo success", {
        snapshotAccountId,
        loggedIn: parsed.loggedIn,
        userCount: Object.keys(parsed.userMap || {}).length
      });
      return true;
    } catch (error) {
      console.error("restore persisted userInfo failed", error);
      return false;
    }
  };

  const fetchWebJson = async <T>(paths: string[]): Promise<T | null> => {
    for (const path of paths) {
      try {
        const response = await fetch(withWebSitePrefix(path), {
          credentials: "include",
          headers: getWebApiHeaders(),
          signal: AbortSignal.timeout(5000)
        });

        if (response.status === 401 || response.status === 403) return null;
        if (!response.ok) continue;
        return (await response.json()) as T;
      } catch (error) {
        console.debug("web auth request failed", { path, error });
      }
    }

    return null;
  };

  const bootstrapWebCookieSession = async () => {
    webWorkspaceBrand.value = COMMUNITY_WORKSPACE_BRAND;
    webWorkspaceFavicon.value = "";

    if (isWebAuthPath()) {
      userInfoStore.setUserLoggedIn(false);
      return false;
    }

    const accountId = userInfoStore.currentAccountId;
    const previousUserId = userInfoStore.currentUser?.userId;
    const wasLoggedIn = userInfoStore.loggedIn;
    const isCurrentSession = () =>
      userInfoStore.currentAccountId === accountId &&
      userInfoStore.currentUser?.userId === previousUserId &&
      userInfoStore.loggedIn === wasLoggedIn;
    const connectionToken = new URLSearchParams(pageLocation().search).get("token");
    const [profileData, publicSettings] = await Promise.all([
      getWebSessionProfile(connectionToken || undefined).catch((error) => {
        // Login in another tab may have replaced the Cookie while bootstrap was in flight.
        if (!connectionToken && error instanceof ApiRequestError && error.status === 401) {
          return getWebSessionProfile().catch(() => null);
        }
        return null;
      }),
      fetchWebJson<PublicSettings>(["/api/v1/settings/public/"])
    ]);
    if (!isCurrentSession()) return false;

    webWorkspaceBrand.value = resolveWorkspaceBrand(publicSettings);
    webWorkspaceFavicon.value = resolveWorkspaceFavicon(publicSettings);

    if (!profileData) {
      userInfoStore.setUserLoggedIn(false);
      if (!connectionToken) {
        redirectToWebLogin();
      }
      return false;
    }
    if (wasLoggedIn && profileData.id !== previousUserId) {
      userInfoStore.setUserLoggedIn(false);
      useEventBus().emit("clearAssets", undefined);
      pageLocation().reload();
      return false;
    }

    const cookieOrgId = getWebOrgId();
    const site = pageLocation().origin;
    const profileOrg: CurrentOrg = {
      id: cookieOrgId || profileData.org_id || profileData.org?.id || "",
      name: profileData.org_name || profileData.org?.name || "",
      is_root: false,
      is_default: false,
      is_system: false,
      comment: ""
    };

    const userId = typeof profileData.id === "string" ? profileData.id.trim() : "";
    const [permissionOrgData, currentOrgData] = await Promise.all([
      withOrganizationBootstrapTimeout(
        fetchWebJson<PermissionOrgs | Record<string, unknown>>([
          "/api/v1/users/profile/permissions/",
          "/api/v1/profile/permissions/"
        ]),
        null
      ),
      withOrganizationBootstrapTimeout(fetchWebJson<CurrentOrg>(["/api/v1/orgs/orgs/current/"]), null)
    ]);
    if (!isCurrentSession()) return false;
    const availableOrgs = selectWorkbenchOrganizations(permissionOrgData);
    const resolvedCurrentOrg = currentOrgData && typeof currentOrgData === "object" ? currentOrgData : null;
    const selectedOrg =
      resolveOrganizationSelection(
        availableOrgs,
        recordedOrganizationForBootstrap(cookieOrgId ? { id: cookieOrgId } : null, resolvedCurrentOrg || profileOrg)
      ) || profileOrg;
    const currentOrg: CurrentOrg = { ...selectedOrg, comment: selectedOrg.comment || "" };

    userInfoStore.setUserData(site, {
      accountId: site,
      userId,
      siteName: site,
      name: profileData.name || profileData.username || profileData.display_name || "",
      username: typeof profileData.username === "string" ? profileData.username : undefined,
      bearerToken: "",
      site,
      org: currentOrg,
      system_roles: profileData.system_roles || [],
      availableOrgs,
      xpackLicenseValid: publicSettings?.XPACK_LICENSE_IS_VALID === true,
      commandExecutionEnabled: publicSettings?.SECURITY_COMMAND_EXECUTION === true,
      connectionInfo: {
        protocol: "",
        username: ""
      }
    });

    userInfoStore.setOrganizations(availableOrgs);
    if (currentOrg.id) userInfoStore.setCurrentOrg(currentOrg);

    return true;
  };

  const promptDesktopLogin = async () => {
    if (import.meta.server || !isDesktopRuntime()) return;
    if (pageLocation().pathname.includes("/auth")) return;
    if (!hasActiveWorkspaceSessions()) await navigateTo(localePath({ path: "/" }));
    await nextTick();
    useEventBus().emit("login", undefined);
  };

  const bootstrapSession = async (compatibilityConfirmationId?: number) => {
    if (bootstrapRetryTimer) {
      clearTimeout(bootstrapRetryTimer);
      bootstrapRetryTimer = null;
    }

    const restored = (isDesktopRuntime() || !authReady.value) && restorePersistedSnapshot();

    const notifyBootstrapFailure = (failure: "network" | "server") => {
      if (lastBootstrapFailure === failure) return;
      lastBootstrapFailure = failure;
      toast.add({
        title: t(failure === "network" ? "Login.NetworkError" : "Login.ServerError"),
        color: "error",
        icon: failure === "network" ? "i-lucide-wifi-off" : "i-lucide-server-off",
        duration: 5000
      });
    };

    if (!isDesktopRuntime()) {
      return await bootstrapWebCookieSession();
    }

    // A reloaded renderer must keep the main-process lock and its live login.
    const lock = await desktopInvoke<{ locked: boolean }>("client_lock_state");
    if (lock?.locked) return restored;

    const persistedAccount = getPersistedAccount();
    if (!persistedAccount) {
      console.info("bootstrap auth session skipped: missing persisted account");
      return false;
    }
    const { accountId, userData } = persistedAccount;
    const { site, siteName } = userData;

    try {
      console.info("bootstrap auth session start", { accountId, site, restored });
      for (const delay of BOOTSTRAP_RETRY_DELAYS_MS) {
        if (delay > 0) await wait(delay);

        const payload = await desktopInvoke<LoginPayload>("bootstrap_auth_session", {
          site,
          sessionId: accountId,
          compatibilityConfirmationId
        });
        if (payload?.status === "stale") return false;
        if (payload?.status === "confirmation-required" && payload.compatibility) {
          useClientCompatibility().show(payload.compatibility, () =>
            bootstrapPersistedSession(
              payload.compatibility?.reason === "tls" ? undefined : payload.compatibility_confirmation_id
            )
          );
          return false;
        }
        const failure = classifyBootstrapFailure(payload);

        if (failure === "auth") {
          lastBootstrapFailure = null;
          userInfoStore.markSessionExpired(accountId, payload?.client_login_reason, payload?.client_login_session);
          if (restored && expiredSessionNotice.value !== accountId) await promptDesktopLogin();
          return false;
        }
        if (failure) {
          notifyBootstrapFailure(failure);
          continue;
        }

        const applied = await applyLoginPayload(payload, {
          showToast: false,
          navigateHome: false,
          accountId,
          siteName
        });
        console.info("bootstrap auth session applied", { accountId, site, applied });

        if (applied) {
          lastBootstrapFailure = null;
          return true;
        }

        userInfoStore.setUserLoggedIn(false);
        if (restored) await promptDesktopLogin();
        return false;
      }

      // Keep the remembered account context when the site is temporarily
      // unreachable. A transient network failure is not an authentication failure.
      console.warn("bootstrap auth session deferred: site remains unavailable", { site });
      userInfoStore.setUserLoggedIn(false);
      bootstrapRetryTimer = setTimeout(() => {
        bootstrapRetryTimer = null;
        bootstrapPromise = bootstrapSession(compatibilityConfirmationId);
      }, 5000);
      return false;
    } catch (error) {
      if (String(error).includes("client_locked")) return restored;
      console.error("bootstrap auth session failed", { site, restored, error });
      userInfoStore.setUserLoggedIn(false);
      if (restored) await promptDesktopLogin();
      return false;
    }
  };

  function bootstrapPersistedSession(compatibilityConfirmationId?: number) {
    if (bootstrapPromise) return bootstrapPromise;
    // Route changes must not restore a snapshot over an already validated desktop login.
    if (isDesktopRuntime() && authReady.value && userInfoStore.loggedIn) return Promise.resolve(true);

    bootstrapPromise = bootstrapSession(compatibilityConfirmationId).finally(() => {
      authReady.value = true;
      bootstrapPromise = null;
    });

    return bootstrapPromise;
  }

  const removeExpiredAccount = async (sessionId: string, kind: "logout" | "lock_logout" | "expired") => {
    const account = userMap.value[sessionId];
    if (!account?.sessionExpired) return;
    const wasCurrent = sessionId === currentAccountId.value;
    const lockLogout = kind === "lock_logout";
    if (lockLogout && wasCurrent) {
      lockLogoutPending.value = true;
      lockLogoutRecovery.value = null;
      settingsOpen.value = false;
    }
    try {
      if (wasCurrent) await expiredWorkspaceCleanup;
      // A late confirmation must not remove a newer login of this account.
      if (userMap.value[sessionId] !== account || !account.sessionExpired) return;
      if (kind !== "expired" && expiredSessionNotice.value === sessionId) expiredSessionNotice.value = null;
      await userInfoStore.deleteUserData(sessionId, {
        alreadyLoggedOut: true,
        ...(kind !== "logout" ? { removeExpiredAccounts: true } : {})
      });
      if (wasCurrent && (lockLogout || (kind === "logout" && !userInfoStore.loggedIn)))
        await navigateTo(localePath({ path: "/" }));
    } finally {
      if (lockLogout && wasCurrent) {
        lockLogoutRecovery.value =
          !userInfoStore.loggedIn && !currentAccountId.value && Object.keys(userMap.value).length ? account.site : null;
        lockLogoutPending.value = false;
      }
    }
  };

  const handleDesktopAuthExpired = async (
    sessionId: string,
    reason?: string,
    session?: ClientLoginSession,
    locked?: boolean
  ) => {
    if (!sessionId) return false;
    const lockLogout = reason === "lock_logout";
    const logout = lockLogout || reason === "logout";
    const alreadyExpired = userMap.value[sessionId]?.sessionExpired;
    if (userInfoStore.markSessionExpired(sessionId, lockLogout ? "logout" : reason, session) === false) return false;
    const wasCurrent = sessionId === currentAccountId.value;
    const wasLocked =
      locked ?? (clientLock.value?.sessionId === sessionId && (clientLock.value.locked || clientLock.value.expired));
    if (wasCurrent) {
      // A locked account already has an expiry/exit screen; do not leave a second notice behind it.
      if (!alreadyExpired && !logout && !wasLocked && reason !== "app_exit") expiredSessionNotice.value = sessionId;
      userInfoStore.setUserLoggedIn(false);
      useEventBus().emit("clearAssets", undefined);
      // End live connections immediately, and finish cleanup before activating the replacement.
      expiredWorkspaceCleanup = closeCurrentSiteWorkspace();
    }
    if (logout) await removeExpiredAccount(sessionId, lockLogout ? "lock_logout" : "logout");
    else if (wasCurrent) await expiredWorkspaceCleanup;
    return wasCurrent;
  };

  const expiredSessionDescription = computed(() => {
    if (expiredSessionHandoff.value)
      return t(expiredSessionHandoff.value.status === "pending" ? "ScreenLock.Checking" : "ClientLock.HandoffFailed");
    const account = expiredSessionNotice.value ? userMap.value[expiredSessionNotice.value] : undefined;
    if (!account) return "";
    const message = clientLoginExpiryMessage(
      account.sessionExpiredReason,
      account.clientLoginPolicy,
      account.clientLoginSession,
      String(unref(nuxtApp.$i18n.locale) || "en")
    );
    return message ? t(message.key, message.params) : "";
  });
  const dismissExpiredSessionNotice = async (confirm = false) => {
    if (expiredSessionHandoff.value?.status === "pending") return;
    const accountId = expiredSessionNotice.value;
    const account = accountId ? userMap.value[accountId] : undefined;
    const removingCurrent = accountId === currentAccountId.value && account?.sessionExpired;
    if (!confirm || (!removingCurrent && !expiredSessionHandoff.value)) {
      expiredSessionNotice.value = null;
      return;
    }
    const site = expiredSessionHandoff.value?.site ?? account!.site;
    expiredSessionHandoff.value = { site, status: "pending" };
    try {
      // Keep the current page and use the expiry notice for progress/retry.
      // The lock shield is reserved for accounts that are actually locked.
      if (removingCurrent && accountId) await removeExpiredAccount(accountId, "expired");
      else await userInfoStore.selectNextAccount(site, { removeExpiredAccounts: true });
    } catch (error) {
      console.warn("expired account handoff deferred", error);
    } finally {
      if (!userInfoStore.loggedIn && Object.keys(userMap.value).length) {
        expiredSessionHandoff.value = { site, status: "retry" };
      } else {
        if (!userInfoStore.loggedIn) {
          settingsOpen.value = false;
          await navigateTo(localePath({ path: "/" }));
        }
        expiredSessionNotice.value = null;
        expiredSessionHandoff.value = null;
      }
    }
  };

  const refreshOrganizations = () => {
    if (!userInfoStore.loggedIn) return Promise.resolve();
    const account = currentAccountId.value;
    if (organizationRefresh?.account === account) return organizationRefresh.promise;

    const promise = (async () => {
      try {
        const orgs = selectWorkbenchOrganizations(await getUserPermissions());
        if (!userInfoStore.loggedIn || currentAccountId.value !== account) return;

        // Opening the menu refreshes permissions. Avoid republishing the same
        // account and synchronizing its organization to the desktop again.
        if (JSON.stringify(orgs) !== JSON.stringify(toRaw(userInfoStore.currentOrganizations))) {
          userInfoStore.setOrganizations(orgs);
        }
        const current = userInfoStore.currentUser?.org;
        if (!current?.id) return;

        const matched = orgs.find((org) => org.id === current.id);
        if (!matched) return;

        const updated = { ...matched, comment: matched.comment || current.comment || "" };
        if (JSON.stringify(updated) !== JSON.stringify(toRaw(current))) userInfoStore.setCurrentOrg(updated);
      } catch (error) {
        console.debug("refresh organizations failed", error);
      }
    })().finally(() => {
      if (organizationRefresh?.promise === promise) organizationRefresh = null;
    });

    organizationRefresh = { account, promise };
    return promise;
  };

  return {
    applyLoginPayload,
    authReady,
    bootstrapPersistedSession,
    expiredSessionNotice,
    expiredSessionHandoff,
    expiredSessionDescription,
    dismissExpiredSessionNotice,
    handleDesktopAuthExpired,
    refreshOrganizations
  };
};
