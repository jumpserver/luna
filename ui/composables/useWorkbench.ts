import { getUserPermissions } from "~/composables/useApiRequest";
import { workspacePublicSettings as settings } from "~/composables/useWorkspaceFeatures";
import { desktopOpener } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { jobConsoleLink, taskTarget } from "~/utils/workbenchRoutes";

export const workbenchIcons = {
  home: "i-lucide-house",
  files: "i-lucide-folder-kanban",
  tickets: "i-lucide-tickets",
  assetList: "i-lucide-list",
  credentials: "i-lucide-key-round",
  security: "i-lucide-shield-check",
  logins: "i-lucide-history",
  sessions: "i-lucide-monitor-dot",
  tools: "i-lucide-wrench"
};

const workbenchKey: InjectionKey<ReturnType<typeof provideWorkbench>> = Symbol.for("luna.workbench");

export function provideWorkbench(visible: Ref<boolean>) {
  const { t } = useI18n();
  const user = useUserInfoStore();
  const { currentUser, currentAccountId, currentSite, orgId, canRequestConnection } = storeToRefs(user);
  const { activeWorkspaceMode } = useWorkspaceMode();
  const { openPage, activeTab, pinnedPage, homeTab, closeSession, tabs, setActiveSession } = useWorkspaceTabs();
  const { setCollapse } = useSettingManager();
  const narrow = useMediaQuery("(max-width: 767px)");
  const localePath = useLocalePath();
  const { openProfessional } = useFileWorkspaceIntent();
  const sessionReady = useClientSessionReady(() => currentAccountId.value);
  const { siteLink } = useShareLink();
  const { addErrorToast } = useErrorToast();
  const permissions = shallowRef(new Set<string>());
  const loadedPermissions = ref(false);

  const context = computed(() =>
    visible.value ? JSON.stringify([currentSite.value, currentAccountId.value, orgId.value]) : ""
  );
  const scope = computed(() => (sessionReady.value ? context.value : ""));
  const allowed = computed(() => {
    const has = (perm: string) => permissions.value.has(perm);
    return {
      home: true,
      assetList: has("perms.view_myassets"),
      credentials: has("perms.view_myassets") && !currentUser.value?.org?.is_root,
      security: true,
      logins: true,
      sessions: true,
      console: has("rbac.view_console"),
      jobs: Boolean(currentUser.value?.commandExecutionEnabled && has("rbac.view_workbench")),
      tickets: Boolean(canRequestConnection.value && has("tickets.view_ticket")),
      tools: Boolean(settings.value?.TOOL_USER_ENABLED && has("rbac.view_systemtools") && has("rbac.view_workbench"))
    };
  });
  // Changing accounts or organizations invalidates these pages. Locking the desktop only pauses requests.
  watch(context, () => {
    homeTab.value = "overview";
    for (const tab of [...tabs.value]) {
      if (tab.page) void closeSession(tab.id);
    }
  });
  watch(
    scope,
    async (key, _, onCleanup) => {
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      permissions.value = new Set();
      loadedPermissions.value = false;
      if (!key) return;
      const profile = await getUserPermissions(orgId.value).catch(() => null);
      if (!stale) {
        permissions.value = new Set(profile?.perms || []);
        if (!allowed.value.assetList) homeTab.value = "overview";
        loadedPermissions.value = true;
      }
    },
    { immediate: true }
  );

  const labels = computed(() => ({
    home: t("Workbench.Home"),
    files: t("Menu.FileManager"),
    tickets: t("Workbench.Tickets"),
    tools: t("Workbench.Tools"),
    assetList: t("Workbench.AssetList"),
    credentials: t("Account.PersonalCredential"),
    security: t("PersonalSecurity.Title"),
    logins: t("Workbench.Logins"),
    sessions: t("Workbench.Sessions")
  }));
  const route = useRoute();
  // Deep links own their initial content until consumed.
  const landingRoute = computed(
    () => route.path.replace(/\/+$/, "") === "" && Object.keys(route.query).every((key) => key === "oid" || key === "_")
  );
  const active = computed(() => {
    if (!scope.value) return;
    if (pinnedPage.value === "files") return "files";
    if (!activeTab.value && landingRoute.value) return "home";
    return activeTab.value?.page;
  });
  const showOverview = computed(() => active.value === "home" && homeTab.value === "overview");

  // File transfers live in the cached /files route, including when opened by a deep link.
  let previousTab = "";
  watch(
    [activeWorkspaceMode, visible],
    ([mode, ready]) => {
      if (!ready) return;
      if (mode === "files") {
        previousTab = activeTab.value?.id || "";
        openPage("files", labels.value.files);
      } else if (mode === "assets" && pinnedPage.value === "files") {
        if (tabs.value.some((tab) => tab.id === previousTab)) setActiveSession(previousTab);
        else openPage("home", labels.value.home);
      }
    },
    { immediate: true }
  );
  watch(pinnedPage, (page, previous) => {
    if (previous === "files" && page !== "files" && visible.value && activeWorkspaceMode.value === "files") {
      void navigateTo(localePath({ path: "/" }), { replace: true });
    }
  });
  const openSitePage = async (path: string) => {
    const url = siteLink(path);
    if (!url) return;
    try {
      if (isDesktopRuntime()) await desktopOpener.openUrl(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch (error) {
      addErrorToast({ title: t("Common.OperationFailed"), error });
    }
  };
  const openLina = (path: string) =>
    openSitePage(path.startsWith("/workbench/") ? `/ui/?surface=luna#${path}` : `/ui/#${path}`);
  const lastTicket = ref("");
  watch(activeTab, (tab) => {
    if (tab?.page === "tickets") lastTicket.value = tab.id;
  });
  async function openTask(path: string) {
    const target = taskTarget(path);
    if (!target || !allowed.value.tickets) return;
    if (activeWorkspaceMode.value === "tools") await navigateTo(localePath({ path: "/" }));
    const title = target.path.startsWith("/tickets/tickets/")
      ? target.path.split("?")[0]?.endsWith("/create")
        ? t("TicketCenter.OpenTicket")
        : t("TicketCenter.TicketDetail")
      : labels.value.tickets;
    openPage("tickets", title, target);
  }
  const router = useRouter();
  let consumedLink = "";
  watch(
    [() => route.query.workbench, scope, allowed, loadedPermissions, settings],
    ([link, key, access]) => {
      if (!key || typeof link !== "string") {
        consumedLink = "";
        return;
      }
      if (consumedLink === link) return;
      if (!loadedPermissions.value || !settings.value) return;
      consumedLink = link;
      const item = {
        home: "home",
        assetList: "assetList",
        credentials: "credentials",
        tools: "tools",
        security: "security",
        sessions: "sessions",
        logins: "logins"
      } as const;
      if (Object.hasOwn(item, link)) {
        const name = item[link as keyof typeof item];
        void select(access[name] ? name : "home");
      } else {
        const target = taskTarget(link);
        if (target && access.tickets) void openTask(link);
        else void select("home");
      }
      const query = { ...route.query };
      delete query.workbench;
      void router.replace({ query });
    },
    { immediate: true }
  );
  async function select(item: keyof typeof workbenchIcons) {
    if (item === "files") {
      if (narrow.value) setCollapse(true);
      return openProfessional();
    }
    if (activeWorkspaceMode.value === "tools") await navigateTo(localePath({ path: "/" }));
    if (!allowed.value[item]) return;
    if (item === "home" && activeWorkspaceMode.value === "assets" && !landingRoute.value && !route.query.workbench) {
      await navigateTo(localePath({ path: "/" }));
    }
    if (item === "tickets") {
      const existing =
        tabs.value.find((tab) => tab.id === lastTicket.value) || tabs.value.find((tab) => tab.page === item);
      if (existing) return setActiveSession(existing.id);
      return openTask("/tickets/assigned-tickets");
    }
    if (narrow.value) setCollapse(true);
    openPage(item, labels.value[item]);
  }
  async function searchAssets() {
    setCollapse(false);
    await nextTick();
    useEventBus().emit("workspaceQuickSearch", undefined);
  }
  const workbench = {
    searchAssets,
    orgId,
    openTask,
    permissions,
    select,
    active,
    homeTab,
    showOverview,
    allowed,
    labels,
    openLina,
    openJobConsole: () => openSitePage(jobConsoleLink(orgId.value)),
    openMfa: () => openSitePage("/core/auth/profile/mfa/"),
    scope,
    settings
  };
  provide(workbenchKey, workbench);
  return workbench;
}

export function useOptionalWorkbench() {
  return inject(workbenchKey, null);
}

export function useWorkbench() {
  return useOptionalWorkbench()!;
}
