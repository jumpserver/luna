<script setup lang="ts">
import type { TaskTarget } from "~/utils/workbenchRoutes";
import { desktopOpener } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { editorLink } from "~/utils/workbenchRoutes";
const props = defineProps<{ task: TaskTarget }>();
const { t } = useI18n();
const { openTask } = useWorkbench();
const user = useUserInfoStore();
const { siteLink } = useShareLink();
const desktop = isDesktopRuntime();
const link = new URL(props.task.path, "https://luna.invalid");
const detail = link.pathname.split("/").length > 3 || link.searchParams.has("drawer");
const editor = shallowRef<TaskTarget | null>(detail ? props.task : null);
const orgId = user.orgId;
const source = computed(() => (editor.value ? siteLink(editorLink(editor.value, orgId)) : ""));
const title = computed(() => t("Workbench.Tickets"));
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
  <div v-if="editor" class="flex h-full flex-col">
    <div class="flex items-center gap-2 border-b border-default px-3 py-2">
      <UButton
        variant="ghost"
        color="neutral"
        icon="i-lucide-arrow-left"
        :label="title"
        @click="detail ? openTask('/tickets/assigned-tickets') : (editor = null)"
      />
    </div>
    <div v-if="desktop" class="workbench-empty flex-1">
      <UButton icon="i-lucide-external-link" :label="t('TicketCenter.Open')" @click="launch" />
    </div>
    <iframe v-else class="min-h-0 w-full flex-1 border-0" :title="title" :src="source" />
  </div>
  <div v-if="!detail" v-show="!editor" class="workbench-content">
    <header class="workbench-header">
      <UIcon :name="workbenchIcons.tickets" class="size-4 shrink-0 text-muted" />
      <h1 class="truncate font-semibold">{{ title }}</h1>
      <span class="max-w-1/3 truncate text-xs text-muted">
        {{ user.currentUser?.org?.name }}
      </span>
      <UButton
        class="ml-auto shrink-0"
        color="neutral"
        variant="outline"
        icon="i-lucide-settings-2"
        :label="t('TicketCenter.Advanced')"
        @click="expand(task)"
      />
    </header>
    <WorkspaceTaskList :task="task" @expand="expand" />
  </div>
</template>
