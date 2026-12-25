<script setup lang="ts">
import type { JobSpace, TaskTarget } from "~/utils/workbenchRoutes";
import { sameScriptDraft, scriptDraft, scriptModules, scriptPayload } from "~/utils/jobScript";
import { validScriptVariables } from "~/utils/snippetVariables";
import { spaceAllows } from "~/utils/workbenchRoutes";
const props = defineProps<{ route: { id: string; edit: boolean }; task: TaskTarget; space: JobSpace }>();
const emit = defineEmits<{ expand: [] }>();
const { t } = useI18n();
const toast = useToast();
const { permissions, spaceName, openTask } = useWorkbench();
const { load: refreshSnippets } = useSnippets();
const { id, edit } = props.route;
const variablesOpen = ref(false);
const title = computed(() => (!id ? t("Snippets.Create") : edit ? t("Snippets.Edit") : t("Jobs.ScriptDetail")));

const {
  spaceKey,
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
} = useJobEditor(props, {
  resource: "scripts",
  title,
  draft: scriptDraft,
  same: sameScriptDraft,
  blockReload: variablesOpen,
  onSaved() {
    if (spaceKey === "personal") void refreshSnippets().catch(() => {});
  }
});
const canSave = computed(
  () =>
    allowed.value &&
    dirty.value &&
    form.value.name.trim() &&
    form.value.args.trim() &&
    form.value.args.length <= 65536 &&
    scriptModules.includes(form.value.module)
);
async function save() {
  if (!canSave.value || busy.value || loading.value) return;
  const payload = scriptPayload(form.value, saved.value);
  if (payload.variable && form.value.variables && !validScriptVariables(form.value.variables)) {
    toast.add({ title: t("Snippets.VariableInvalid"), description: t("Snippets.VariableInvalidHint"), color: "error" });
    variablesOpen.value = true;
    return;
  }

  await submit(payload);
}
</script>

<template>
  <div v-if="!allowed" class="workbench-empty h-full">{{ t("AccountOverview.NoPermission") }}</div>
  <div v-else-if="failed" class="workbench-empty h-full">
    <UButton :label="t('UserProfile.Retry')" icon="i-lucide-refresh-cw" @click="load" />
  </div>
  <div v-else-if="loading || (id && !saved)" class="workbench-empty h-full"><AppLoadingDots /></div>
  <div v-else class="workbench-content h-full min-h-96">
    <header class="workbench-header flex-wrap">
      <UIcon name="i-lucide-file-code" class="size-4 shrink-0 text-muted" />
      <h1 class="truncate font-semibold">{{ title }}</h1>
      <span class="max-w-1/3 truncate text-xs text-muted">{{ spaceName(spaceKey) }}</span>
      <UBadge
        v-if="saved?.latest_revision"
        color="neutral"
        variant="subtle"
        :label="t('Jobs.PublishedVersion', { version: `v${saved.latest_revision.version}` })"
      />
      <UBadge v-if="saved?.has_unpublished_changes" color="warning" variant="subtle" :label="t('Jobs.Unpublished')" />
      <UButton
        class="ml-auto"
        color="neutral"
        variant="outline"
        icon="i-lucide-settings-2"
        :label="t('Jobs.Advanced')"
        :disabled="dirty || busy"
        @click="emit('expand')"
      />
    </header>
    <div v-if="edit" class="flex flex-wrap gap-2">
      <UFormField class="min-w-36 flex-1" :label="t('Snippets.Name')" required>
        <UInput v-model="form.name" :maxlength="128" class="w-full" :disabled="busy" />
      </UFormField>
      <UFormField :label="t('Jobs.Module')">
        <USelect v-model="form.module" :items="scriptModules" class="w-36" :disabled="busy" />
      </UFormField>
      <UFormField class="min-w-44 flex-1" :label="t('Snippets.Comment')">
        <UInput v-model="form.comment" :maxlength="1024" class="w-full" :disabled="busy" />
      </UFormField>
    </div>
    <div v-else class="flex flex-wrap items-center gap-2 wrap-anywhere">
      <strong>{{ form.name }}</strong>
      <UBadge color="neutral" variant="subtle" :label="form.module" />
      <span class="whitespace-pre-wrap text-muted">{{ form.comment }}</span>
    </div>
    <div class="min-h-48 flex-1 overflow-hidden rounded-md border border-default">
      <ScriptEditor v-model="form.args" :module="form.module" :read-only="!edit || busy" @save="save" />
    </div>
    <footer class="flex flex-wrap items-center gap-2">
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-braces"
        :label="t('Snippets.VariablesCount', { count: form.variables?.length ?? saved?.variable?.length ?? 0 })"
        :disabled="busy || (!edit && !saved?.variable?.length)"
        @click="variablesOpen = true"
      />
      <span v-if="edit" class="text-xs tabular-nums" :class="form.args.length > 65536 ? 'text-error' : 'text-muted'">
        {{ form.args.length }} / 65536
      </span>
      <div class="ml-auto flex flex-wrap gap-2">
        <UButton
          v-if="
            id &&
            !dirty &&
            !saved?.has_unpublished_changes &&
            permissions.has('ops.add_jobtemplate') &&
            permissions.has('ops.view_jobtemplate') &&
            spaceAllows(space, 'edit')
          "
          variant="outline"
          icon="i-lucide-plus"
          :label="t('Jobs.CreateJob')"
          @click="openTask(`/jobs/job-templates/create?script=${id}&workspace=${spaceKey}`)"
        />
        <UButton
          v-if="edit"
          icon="i-lucide-save"
          :label="id ? t('Jobs.SaveDraft') : t('Jobs.CreatePublish')"
          :disabled="!canSave || busy"
          :loading="busy && !publishOpen"
          @click="save"
        />
        <UButton
          v-else-if="canChange"
          icon="i-lucide-pencil"
          :label="t('Jobs.Edit')"
          @click="openTask(`/jobs/scripts/${id}/update?workspace=${spaceKey}`)"
        />
        <UButton
          v-if="canChange && saved?.has_unpublished_changes"
          icon="i-lucide-upload"
          :label="t('Jobs.Publish')"
          :disabled="!canPublish || busy"
          @click="publishOpen = true"
        />
      </div>
    </footer>
    <UModal v-model:open="variablesOpen" :title="t('Snippets.VariableEditorTitle')" :ui="{ content: 'max-w-3xl' }">
      <template #body>
        <ScriptVariableEditor v-if="edit && form.variables" v-model="form.variables" />
        <div v-else class="space-y-2">
          <div v-for="field in saved?.variable" :key="field.var_name" class="flex flex-wrap gap-2">
            <span>{{ field.name }}</span>
            <code>jms_{{ field.var_name }}</code>
            <span class="text-muted">
              {{ typeof field.type === "string" ? field.type : field.type.label || field.type.value }}
            </span>
          </div>
          <UButton
            v-if="edit"
            variant="outline"
            :label="t('Jobs.Advanced')"
            :disabled="dirty"
            @click="emit('expand')"
          />
        </div>
      </template>
      <template #footer><UButton :label="t('Common.Confirm')" @click="variablesOpen = false" /></template>
    </UModal>
  </div>
  <WorkspaceJobEditorDialogs
    v-model:publish-open="publishOpen"
    :name="`${form.name} · ${spaceName(spaceKey)}`"
    :busy="busy"
    :discard-open="discardOpen"
    :discard-message="t('Snippets.DiscardChanges')"
    @discard="finishDiscard"
    @publish="publish"
  />
</template>
