import type { TaskTarget } from "~/utils/workbenchRoutes";
import { getUserPermissions } from "~/composables/useApiRequest";
import { useJobSpaces } from "~/composables/useJobSpaces";
import { workspacePublicSettings as settings } from "~/composables/useWorkspaceFeatures";
import { desktopOpener } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { commandAccess, jobAccess, jobSections, taskSection, taskTarget } from "~/utils/workbenchRoutes";

export const workbenchIcons = {
  home: "i-lucide-house",
  assets: "i-lucide-house",
  files: "i-lucide-folder-kanban",
  jobs: "i-lucide-square-terminal",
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
  const { openPage, activeTab, closeSession, tabs, setActiveSession } = useWorkspaceTabs();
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
    const jobs = currentUser.value?.commandExecutionEnabled && has("rbac.view_workbench");
    const quick = jobs && (has("rbac.view_filemanager") || commandAccess(permissions.value));
    const history = jobs && has("ops.view_jobexecution");
    return {
      home: true,
      assetList: has("perms.view_myassets"),
      credentials: has("perms.view_myassets") && !currentUser.value?.org?.is_root,
      security: true,
      logins: true,
      sessions: true,
      console: has("rbac.view_console"),
      jobs: Boolean(jobs && jobSections(t).some(([, , , rule]) => rule && jobAccess(permissions.value, rule))),
      history: Boolean(history),
      quick: Boolean(quick),
      tickets: Boolean(canRequestConnection.value && has("tickets.view_ticket")),
      tools: Boolean(settings.value?.TOOL_USER_ENABLED && has("rbac.view_systemtools") && has("rbac.view_workbench"))
    };
  });
  // Changing accounts or organizations invalidates these pages. Locking the desktop only pauses requests.
  watch(context, () => {
    for (const tab of [...tabs.value]) {
      if (tab.page && tab.page !== "home") void closeSession(tab.id);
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
        loadedPermissions.value = true;
      }
    },
    { immediate: true }
  );

  const labels = computed(() => ({
    home: t("Workbench.Home"),
    assets: t("Menu.MyAssets"),
    files: t("FileTransfer.Title"),
    jobs: t("Workbench.Jobs"),
    tickets: t("Workbench.Tickets"),
    tools: t("Workbench.Tools"),
    assetList: t("Workbench.AssetList"),
    credentials: t("Account.PersonalCredential"),
    security: t("PersonalSecurity.Title"),
    logins: t("Workbench.Logins"),
    sessions: t("Workbench.Sessions")
  }));
  const lastSession = ref("");
  watch(
    activeTab,
    (tab) => {
      if (tab && !tab.page) lastSession.value = tab.id;
    },
    { immediate: true }
  );
  const active = computed(() => {
    if (activeWorkspaceMode.value === "files") return "files";
    const page = activeTab.value?.page;
    return page === "assetList" ? "assets" : page || "assets";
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
  const openLina = (path: string) => {
    if (path.startsWith("/jobs/") && orgId.value)
      path += `${path.includes("?") ? "&" : "?"}oid=${encodeURIComponent(orgId.value)}`;
    return openSitePage(path.startsWith("/workbench/") ? `/ui/?surface=luna#${path}` : `/ui/#${path}`);
  };
  const jobSpaces = useJobSpaces(
    scope,
    computed(() => allowed.value.jobs),
    orgId
  );
  const lastTasks = { jobs: "", tickets: "" };
  const currentTask = computed(() => activeTab.value?.task);
  watch([() => currentTask.value?.space, jobSpaces.spaces], ([id]) => {
    if (id) void jobSpaces.resolveSpace(id);
  });
  const sections = computed(() => jobSections(t).filter(([, , , rules]) => jobAccess(permissions.value, rules)));
  const spaceName = (id: string) =>
    id === "personal" ? t("Jobs.Personal") : jobSpaces.findSpace(id)?.name || t("Jobs.Space");
  watch(activeTab, (tab) => {
    if (tab?.page === "jobs" || tab?.page === "tickets") lastTasks[tab.page] = tab.id;
  });
  async function openTask(path: string, assets?: TaskTarget["assets"]) {
    const target = taskTarget(path, currentTask.value?.space);
    if (!target) return;
    const page = target.space ? "jobs" : "tickets";
    if (!allowed.value[page]) return;
    if (assets?.length) target.assets = assets.map(({ id, name, address }) => ({ id, name, address }));
    if (activeWorkspaceMode.value !== "assets") await navigateTo(localePath({ path: "/" }));
    if (page === "jobs") setCollapse(narrow.value);
    const label = target.path.startsWith("/tickets/tickets/")
      ? target.path.split("?")[0]?.endsWith("/create")
        ? t("Jobs.OpenTicket")
        : t("Jobs.TicketDetail")
      : jobSections(t).find(([key]) => key === taskSection(target.path))?.[2];
    const title = label || labels.value[page];
    openPage(
      page,
      target.space && target.space !== "personal" ? `${title} · ${spaceName(target.space)}` : title,
      target
    );
  }
  const route = useRoute();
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
      const oid = route.query.oid;
      if (taskTarget(link)?.space && typeof oid === "string" && oid && oid !== orgId.value) {
        const destination = user.currentOrganizations.find((org) => org.id === oid);
        if (destination && currentUser.value?.xpackLicenseValid !== false) {
          user.setCurrentOrg(destination);
        } else {
          consumedLink = link;
          addErrorToast({ title: t("Common.OperationFailed") });
          void router.replace({ query: {} });
          void select("home");
        }
        return;
      }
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
        if (target && access[target.space ? "jobs" : "tickets"]) void openTask(link);
        else void select("home");
      }
      const query = { ...route.query };
      delete query.workbench;
      void router.replace({ query });
    },
    { immediate: true }
  );
  async function select(item: keyof typeof workbenchIcons) {
    if (item === "files") return openProfessional();
    if (activeWorkspaceMode.value !== "assets") await navigateTo(localePath({ path: "/" }));
    if (item === "assets") {
      setCollapse(false);
      const last = tabs.value.find((tab) => tab.id === lastSession.value) || tabs.value.find((tab) => !tab.page);
      if (last) setActiveSession(last.id);
      else if (allowed.value.assetList) {
        if (narrow.value) setCollapse(true);
        openPage("assetList", labels.value.assetList);
      } else {
        if (activeTab.value?.page && activeTab.value.page !== "home") openPage("home", labels.value.home);
        await nextTick();
        useEventBus().emit("workspaceQuickSearch", undefined);
      }
      return;
    }
    if (!allowed.value[item]) return;
    if (item === "jobs" || item === "tickets") {
      const existing =
        tabs.value.find((tab) => tab.id === lastTasks[item]) || tabs.value.find((tab) => tab.page === item);
      if (existing) {
        if (item === "jobs") setCollapse(narrow.value);
        return setActiveSession(existing.id);
      }
      return openTask(item === "jobs" ? "/jobs/overview" : "/tickets/assigned-tickets");
    }
    if (narrow.value) setCollapse(true);
    openPage(item, labels.value[item]);
  }
  const workbench = {
    ...jobSpaces,
    orgId,
    openTask,
    currentTask,
    spaceName,
    sections,
    permissions,
    select,
    active,
    allowed,
    labels,
    openLina,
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
