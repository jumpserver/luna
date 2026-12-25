<script setup lang="ts">
import type { TaskTarget } from "~/utils/workbenchRoutes";
import { desktopOpener } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { scriptRoute } from "~/utils/jobScript";
import { jobEditorRoute } from "~/utils/jobTemplate";
import { editorLink, jobSections, taskSection } from "~/utils/workbenchRoutes";
const props = defineProps<{ task: TaskTarget }>();
const { t } = useI18n();
const { openTask, spaceName, spaceError, findSpace, reloadSpaces, spaces, sections, allowed } = useWorkbench();
const user = useUserInfoStore();
const { siteLink } = useShareLink();
const desktop = isDesktopRuntime();
const section = taskSection(props.task.path);
const parentSection =
  section === "projects" ? "scripts" : ["credentials", "variable-sets"].includes(section) ? "inventories" : section;
const space = computed(() => findSpace(props.task.space));
const link = new URL(props.task.path, "https://luna.invalid");
const execution = link.pathname.match(/^\/jobs\/executions\/([\da-f-]{36})$/i)?.[1];
const script = scriptRoute(link);
const job = jobEditorRoute(link);
const detail =
  !job && !script && ((!execution && link.pathname.split("/").length > 3) || link.searchParams.has("drawer"));
const editor = shallowRef<TaskTarget | null>(detail ? props.task : null);
const orgId = user.orgId;
const source = computed(() => (editor.value ? siteLink(editorLink(editor.value, orgId)) : ""));
const title = computed(
  () =>
    jobSections(t).find(([key]) => key === parentSection)?.[2] ||
    (props.task.space ? t("Workbench.Jobs") : t("Workbench.Tickets"))
);
const shortcuts = computed(() =>
  sections.value.filter(
    ([key]) => key !== "overview" && (key !== "quick-job" || space.value?.capabilities?.ops?.quick_run)
  )
);
function expand(target: TaskTarget) {
  editor.value = target;
}
const { addErrorToast } = useErrorToast();
async function launch() {
  try {
    await desktopOpener.openUrl(source.value);
  } catch (error) {
    addErrorToast({ title: t("Common.OperationFailed"), error });
  }
}
</script>
<template>
  <div v-if="task.space && !space" class="workbench-empty h-full gap-3">
    <UButton
      v-if="spaceError || spaces.length"
      :label="t('UserProfile.Retry')"
      icon="i-lucide-refresh-cw"
      @click="reloadSpaces()"
    />
    <AppLoadingDots v-else />
  </div>
  <div v-else-if="editor" class="flex h-full flex-col">
    <div class="flex items-center gap-2 border-b border-default px-3 py-2">
      <UButton
        variant="ghost"
        color="neutral"
        icon="i-lucide-arrow-left"
        :label="title"
        @click="
          detail ? openTask(task.space ? `/jobs/${parentSection}` : '/tickets/assigned-tickets') : (editor = null)
        "
      />
      <span v-if="task.space" class="text-xs text-muted">{{ spaceName(task.space) }}</span>
    </div>
    <div v-if="desktop" class="workbench-empty flex-1">
      <UButton icon="i-lucide-external-link" :label="t('Jobs.Open')" @click="launch" />
    </div>
    <iframe v-else class="min-h-0 w-full flex-1 border-0" :title="title" :src="source" />
  </div>
  <LazyWorkspaceJobTemplate
    v-else-if="job && space"
    :route="job"
    :task="task"
    :space="space"
    @expand="expand({ ...task, path: link.pathname })"
  />
  <LazyWorkspaceJobScript
    v-else-if="script && space"
    :route="script"
    :task="task"
    :space="space"
    @expand="expand(task)"
  />
  <div v-if="(!task.space || space) && !detail && !script && !job" v-show="!editor" class="workbench-content">
    <header class="workbench-header">
      <UIcon :name="task.space ? workbenchIcons.jobs : workbenchIcons.tickets" class="size-4 shrink-0 text-muted" />
      <h1 class="truncate font-semibold">{{ title }}</h1>
      <span class="max-w-1/3 truncate text-xs text-muted">
        {{ task.space ? spaceName(task.space) : user.currentUser?.org?.name }}
      </span>
      <UButton
        class="ml-auto shrink-0"
        color="neutral"
        variant="outline"
        icon="i-lucide-settings-2"
        :label="t('Jobs.Advanced')"
        @click="expand(task)"
      />
    </header>
    <template v-if="section === 'overview'">
      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="[key, icon, label] in shortcuts"
          :key="key"
          :icon="icon"
          :label="label"
          :variant="key === 'quick-job' ? 'solid' : 'outline'"
          :color="key === 'quick-job' ? 'primary' : 'neutral'"
          @click="openTask(`/jobs/${key}`)"
        />
      </div>
      <WorkspaceWorkbenchActivity v-if="allowed.history" kind="jobs" :space="task.space" />
    </template>
    <WorkspaceQuickRun v-else-if="section === 'quick-job' && space" :task="task" :space="space" @expand="expand" />
    <WorkspaceExecution v-else-if="execution" :id="execution" :task="task" />
    <WorkspaceMarket v-else-if="section === 'library' && space" :space="space" @expand="expand" />
    <WorkspaceTaskList v-else :task="task" :space="space" @expand="expand" />
  </div>
</template>
