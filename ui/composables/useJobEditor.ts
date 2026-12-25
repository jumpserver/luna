import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { apiRequest } from "~/composables/useApiRequest";
import { registerWorkspaceSessionCloseGuard } from "~/composables/useWorkspaceTabs";
import { jobHeaders, spaceAllows, spaceRef } from "~/utils/workbenchRoutes";

interface Revisioned {
  id: string;
  name: string;
  latest_revision?: { version: number } | null;
  has_unpublished_changes?: boolean;
}

export function useJobEditor<T extends Revisioned, F extends object>(
  props: { route: { id: string; edit: boolean }; task: TaskTarget; space: JobSpace },
  config: {
    resource: "scripts" | "job-templates";
    title: Ref<string>;
    draft: (record?: T) => F;
    same: (previous: T, latest: T) => boolean;
    blockReload: Ref<boolean>;
    onSaved?: () => void;
  }
) {
  const script = config.resource === "scripts";
  const model = script ? "script" : "jobtemplate";
  const base = `/api/v1/ops/${config.resource}/`;
  const { t } = useI18n();
  const toast = useToast();
  const { addErrorToast } = useErrorToast();
  const { permissions, scope, spaceName, openTask, orgId } = useWorkbench();
  const { activeTab, tabs, closeSession, renameTabTitle } = useWorkspaceTabs();
  const tab = tabs.value.find((item) => item.task === props.task);
  const { id, edit } = props.route;
  const spaceKey = spaceRef(props.space);
  const options = { orgId: orgId.value, headers: jobHeaders(spaceKey) };
  const path = id ? `${base}${id}/` : base;
  const key = scope.value;
  let disposed = false;
  const current = () => !disposed && key === scope.value;
  const canChange = computed(
    () => spaceAllows(props.space, "edit") && permissions.value.has(`ops.${id ? "change" : "add"}_${model}`)
  );
  const allowed = computed(
    () => permissions.value.has(`ops.view_${model}`) && spaceAllows(props.space, "view") && (!edit || canChange.value)
  );

  const saved = shallowRef<T>();
  const form = ref(config.draft()) as Ref<F>;
  const original = computed(() => JSON.stringify(config.draft(saved.value)));
  const dirty = computed(() => edit && JSON.stringify(form.value) !== original.value);
  const failed = ref(false);
  const loading = ref(false);
  const busy = ref(false);

  const publishOpen = ref(false);

  const canPublish = computed(
    () => allowed.value && canChange.value && saved.value?.has_unpublished_changes && !dirty.value
  );

  watchEffect(() => {
    if (!tab) return;
    const label = saved.value
      ? [edit && t("Jobs.Edit"), saved.value.name].filter(Boolean).join(" · ")
      : config.title.value;
    renameTabTitle(tab.id, `${dirty.value ? "* " : ""}${label} · ${spaceName(spaceKey)}`);
  });

  function apply(record: T) {
    saved.value = record;
    form.value = config.draft(record);
  }

  const fetchRecord = () => apiRequest<T>({ ...options, method: "GET", path });

  async function checkDraft() {
    const latest = await fetchRecord();
    if (!current() || !allowed.value || !canChange.value || !saved.value) return false;
    if (config.same(saved.value, latest)) return true;
    publishOpen.value = false;
    if (!dirty.value) apply(latest);
    toast.add({ title: t(script ? "Jobs.ScriptChanged" : "Jobs.JobChanged"), color: "warning" });
    return false;
  }

  async function load() {
    if (
      !id ||
      !allowed.value ||
      loading.value ||
      busy.value ||
      dirty.value ||
      publishOpen.value ||
      config.blockReload.value
    )
      return;
    loading.value = true;
    failed.value = false;
    try {
      const record = await fetchRecord();
      if (current()) apply(record);
    } catch (error) {
      if (!current()) return;
      failed.value = true;
      addErrorToast({ title: t("Common.OperationFailed"), error });
    } finally {
      loading.value = false;
    }
  }

  watch(
    [allowed, () => activeTab.value?.task === props.task],
    ([access, active]) => {
      if (access && active) void load();
    },
    { immediate: true }
  );

  async function submit(payload: object) {
    if (!edit || !canChange.value || !allowed.value || !dirty.value || busy.value || loading.value || !current())
      return;
    busy.value = true;
    try {
      if (id && !(await checkDraft())) return;
      const record = await apiRequest<T>({
        ...options,
        method: id ? "PATCH" : "POST",
        path,
        body: payload
      });
      if (!current()) return;
      apply(record);
      toast.add({ title: t("Jobs.SaveSuccess"), color: "success" });
      config.onSaved?.();
      if (!id && tab) {
        if (activeTab.value === tab) await openTask(`/jobs/${config.resource}?workspace=${spaceKey}`);
        busy.value = false;
        await closeSession(tab.id);
      }
    } catch (error) {
      if (current()) addErrorToast({ title: t(script ? "Snippets.SaveFailed" : "Common.OperationFailed"), error });
    } finally {
      busy.value = false;
    }
  }

  async function publish(changelog: string) {
    if (!canPublish.value || !saved.value || busy.value || !current()) return;
    busy.value = true;
    try {
      if (!(await checkDraft())) return;
      const revision = await apiRequest<{ version: number }>({
        ...options,
        method: "POST",
        path: `${path}publish/`,
        body: { changelog: changelog.trim() }
      });
      if (!current()) return;
      saved.value = { ...saved.value, latest_revision: revision, has_unpublished_changes: false };
      publishOpen.value = false;

      toast.add({ title: t("Jobs.PublishedVersion", { version: `v${revision.version}` }), color: "success" });
    } catch (error) {
      if (current()) addErrorToast({ title: t("Common.OperationFailed"), error });
    } finally {
      busy.value = false;
    }
  }

  const discardOpen = ref(false);
  let resolveDiscard: ((accepted: boolean) => void) | undefined;
  function confirmDiscard() {
    if (!current()) return true;
    if (busy.value || discardOpen.value) return false;
    if (!dirty.value) return true;
    discardOpen.value = true;
    return new Promise<boolean>((resolve) => {
      resolveDiscard = resolve;
    });
  }
  function finishDiscard(accepted: boolean) {
    discardOpen.value = false;
    resolveDiscard?.(accepted);
    resolveDiscard = undefined;
  }
  const unregister = tab && edit ? registerWorkspaceSessionCloseGuard(tab.id, confirmDiscard) : undefined;
  onBeforeUnmount(() => {
    disposed = true;
    unregister?.();
    finishDiscard(false);
  });

  return {
    spaceKey,
    options,
    current,
    allowed,
    canChange,
    saved,
    form,
    dirty,
    failed,
    loading,
    busy,
    load,
    submit,
    canPublish,
    publishOpen,
    publish,
    discardOpen,
    finishDiscard
  };
}
