<script setup lang="ts">
import type { ScriptAiProposal, ScriptAiSnapshot } from "~/composables/useScriptAiSessions";
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";
import type { SnippetVariableDefinition } from "~/utils/snippetVariables";
import {
  registerScriptAiSession,
  SCRIPT_AI_MODULES,
  unregisterScriptAiSession
} from "~/composables/useScriptAiSessions";
import {
  normalizeSnippetVariableDefinitions,
  secretDefaultsToClear,
  serializeSnippetVariableDefinitions,
  validSnippetDefinition
} from "~/utils/snippetVariables";

const props = defineProps<{ tab: WorkspaceSessionTab }>();
const { t } = useI18n();
const { addErrorToast } = useErrorToast();
const { save } = useSnippets();
const { getTabById, renameTabTitle } = useWorkspaceTabs();
const toast = useToast();
const name = shallowRef(String(props.tab.payload?.name || ""));
const args = shallowRef(String(props.tab.payload?.args || ""));
const module = shallowRef(String(props.tab.payload?.module || "shell"));
const comment = shallowRef(String(props.tab.payload?.comment || ""));
const variables = ref<SnippetVariableDefinition[]>(normalizeSnippetVariableDefinitions(props.tab.payload?.variable));
const savedVariables = shallowRef(variables.value);
const draftVariables = ref<SnippetVariableDefinition[]>([]);
const variablesChanged = computed(() => JSON.stringify(variables.value) !== JSON.stringify(savedVariables.value));
const affectedSecrets = computed(() => secretDefaultsToClear(savedVariables.value, variables.value));
const confirmSecretLoss = ref(false);
const savedSnapshot = shallowRef("");
const draftRevision = shallowRef(1);
const saving = shallowRef(false);
const detailsOpen = shallowRef(false);
const variablesOpen = shallowRef(false);
const discardModalOpen = shallowRef(false);
let resolveDiscard: ((discard: boolean) => void) | undefined;
const moduleItems = [
  { label: "Shell", value: "shell" },
  { label: "PowerShell", value: "win_shell" },
  { label: "Python", value: "python" },
  { label: "Raw", value: "raw" },
  { label: "MySQL", value: "mysql" },
  { label: "MariaDB", value: "mariadb" },
  { label: "PostgreSQL", value: "postgresql" },
  { label: "SQLServer", value: "sqlserver" },
  { label: "Oracle", value: "oracle" },
  { label: "Dameng", value: "dameng" }
];
const snapshot = computed(() => JSON.stringify([name.value, args.value, module.value, comment.value, variables.value]));
const dirty = computed(() => snapshot.value !== savedSnapshot.value);
function validateVariables(items: SnippetVariableDefinition[]) {
  const names = new Set<string>();
  return items.every((variable) => {
    const key = variable.varName.trim();
    if (!variable.name.trim() || !/^[a-z_]\w{0,63}$/i.test(key) || /^ansible_/i.test(key) || names.has(key))
      return false;
    names.add(key);
    return validSnippetDefinition(variable);
  });
}

function editVariables() {
  draftVariables.value = variables.value.map((variable) => ({
    ...variable,
    ...(variable.rules ? { rules: { ...variable.rules } } : {}),
    defaultValue: Array.isArray(variable.defaultValue) ? [...variable.defaultValue] : variable.defaultValue
  }));
  variablesOpen.value = true;
}

function applyVariables() {
  if (!validateVariables(draftVariables.value)) {
    toast.add({
      title: t("Snippets.VariableInvalid"),
      description: t("Snippets.VariableInvalidHint"),
      color: "warning"
    });
    return;
  }
  variables.value = draftVariables.value;
  variablesOpen.value = false;
}

savedSnapshot.value = snapshot.value;

watch(snapshot, () => {
  draftRevision.value += 1;
});

watch([dirty, name], ([hasChanges, currentName]) => {
  renameTabTitle(props.tab.id, `${hasChanges ? "● " : ""}${currentName.trim() || t("Snippets.Untitled")}`);
});

async function submit(allowSecretLoss = false) {
  confirmSecretLoss.value = false;
  const nextName = name.value.trim();
  if (!props.tab.payload?.scriptId && !detailsOpen.value) {
    detailsOpen.value = true;
    return;
  }
  if (!nextName || !args.value.trim() || saving.value) return;
  if (variablesChanged.value && !validateVariables(variables.value)) {
    editVariables();
    toast.add({
      title: t("Snippets.VariableInvalid"),
      description: t("Snippets.VariableInvalidHint"),
      color: "warning",
      icon: "i-lucide-triangle-alert"
    });
    return;
  }
  if (!allowSecretLoss && variablesChanged.value && affectedSecrets.value.length) {
    confirmSecretLoss.value = true;
    return;
  }
  saving.value = true;
  try {
    const result = await save(
      {
        name: nextName,
        args: args.value,
        module: module.value,
        comment: comment.value.trim(),
        ...(!props.tab.payload?.scriptId || variablesChanged.value
          ? { variable: serializeSnippetVariableDefinitions(variables.value) }
          : {})
      },
      props.tab.payload
    );
    const response = result as Record<string, unknown> | null;
    const scriptId = String(response?.id || props.tab.payload?.scriptId || "");
    name.value = nextName;
    variables.value = normalizeSnippetVariableDefinitions(response?.variable ?? variables.value);
    savedVariables.value = variables.value;
    const nextPayload = {
      ...props.tab.payload,
      scriptId: scriptId || undefined,
      name: nextName,
      args: args.value,
      module: module.value,
      comment: comment.value.trim(),
      variable: variables.value
    };
    const workspaceTab = getTabById(props.tab.id);
    if (workspaceTab) {
      workspaceTab.payload = nextPayload;
      if (workspaceTab.panes[0]) workspaceTab.panes[0].payload = nextPayload;
    }
    renameTabTitle(props.tab.id, nextName);
    await nextTick();
    savedSnapshot.value = snapshot.value;
  } catch (error) {
    addErrorToast({ title: t("Snippets.SaveFailed"), error, icon: "i-lucide-circle-alert" });
  } finally {
    saving.value = false;
  }
}

function buildScriptAiSnapshot(): ScriptAiSnapshot {
  const nextModule = SCRIPT_AI_MODULES.includes(module.value as (typeof SCRIPT_AI_MODULES)[number])
    ? (module.value as ScriptAiSnapshot["module"])
    : "raw";
  return {
    paneId: props.tab.id,
    scriptId: String(props.tab.payload?.scriptId || ""),
    name: name.value.trim() || t("Snippets.Untitled"),
    content: args.value,
    module: nextModule,
    comment: comment.value,
    variables: variables.value.map(({ secretDefault: _secret, clearSecretDefault: _clear, ...variable }) => variable),
    revision: draftRevision.value
  };
}

function applyScriptAiProposal(proposal: ScriptAiProposal) {
  if (proposal.base.paneId !== props.tab.id) return { applied: false, reason: "invalid" as const };
  if (proposal.base.revision !== draftRevision.value) {
    toast.add({
      title: t("RightPanel.ScriptAIProposalStale"),
      color: "warning",
      icon: "i-lucide-triangle-alert"
    });
    return { applied: false, reason: "stale" as const };
  }
  name.value = proposal.name;
  args.value = proposal.content;
  module.value = proposal.module;
  comment.value = proposal.comment;
  variables.value = proposal.variables.map((variable) => {
    const local = variables.value.find((item) => item.varName === variable.varName);
    return local?.type === "secret" ? local : variable;
  });
  detailsOpen.value = true;
  toast.add({
    title: t("RightPanel.ScriptAIApplied"),
    description: t("RightPanel.ScriptAIAppliedHint"),
    color: "success",
    icon: "i-lucide-circle-check"
  });
  return { applied: true };
}

function confirmDiscard() {
  if (!dirty.value) return true;
  discardModalOpen.value = true;
  return new Promise<boolean>((resolve) => {
    resolveDiscard = resolve;
  });
}

function finishDiscard(discard: boolean) {
  discardModalOpen.value = false;
  resolveDiscard?.(discard);
  resolveDiscard = undefined;
}

const unregisterCloseGuard = registerWorkspaceSessionCloseGuard(props.tab.id, confirmDiscard);
onMounted(() => {
  registerScriptAiSession(props.tab.id, buildScriptAiSnapshot, applyScriptAiProposal);
});
onBeforeUnmount(() => {
  unregisterCloseGuard();
  unregisterScriptAiSession(props.tab.id);
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-[var(--workspace-surface-background)]" :inert="saving">
    <ScriptEditor v-model="args" :module="module" class="min-h-0 flex-1" @save="submit()" />
    <footer class="flex h-10 shrink-0 items-center gap-1.5 border-t border-[var(--app-border)] px-2.5">
      <template v-if="detailsOpen">
        <UInput v-model="name" autofocus size="xs" class="min-w-32 max-w-52 flex-1" :placeholder="t('Snippets.Name')" />
        <USelect v-model="module" size="xs" class="w-32" :items="moduleItems" />
        <UInput v-model="comment" size="xs" class="min-w-32 max-w-64 flex-1" :placeholder="t('Snippets.Comment')" />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-braces"
          :label="t('Snippets.VariablesCount', { count: variables.length })"
          @click="editVariables"
        />
      </template>
      <div class="flex-1" />
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-ellipsis"
        :label="t('Snippets.More')"
        @click="detailsOpen = !detailsOpen"
      />
      <UButton
        size="xs"
        icon="i-lucide-save"
        :label="t('Snippets.Save')"
        :loading="saving"
        :disabled="!dirty || !args.trim()"
        @click="submit()"
      />
    </footer>
  </div>

  <Modal
    :open="discardModalOpen"
    :title="t('Snippets.DiscardTitle')"
    :description="t('Snippets.DiscardChanges')"
    confirm-color="error"
    :confirm-label="t('Snippets.Discard')"
    @confirm="finishDiscard(true)"
    @update:open="finishDiscard(false)"
  />

  <UModal
    v-model:open="confirmSecretLoss"
    :ui="{
      content: 'max-w-md divide-y-0',
      header: 'min-h-0 py-3.5 ps-5 sm:ps-5',
      title: 'flex items-center gap-2',
      close: 'top-3 end-3',
      body: 'px-5 pt-0 pb-4 sm:px-5 sm:pt-0 sm:pb-4',
      footer: 'flex-wrap justify-end gap-2 border-t border-default px-5 py-3 sm:px-5'
    }"
  >
    <template #title>
      <UIcon name="i-lucide-triangle-alert" class="size-5 shrink-0 text-warning" />
      {{ t("Snippets.SecretClearTitle") }}
    </template>
    <template #body>
      <ul class="divide-y divide-default rounded-md bg-elevated px-3">
        <li
          v-for="variable in affectedSecrets"
          :key="variable.id"
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 break-all"
        >
          <span>{{ variable.name }}</span>
          <code class="font-ui-mono text-xs text-toned" dir="ltr">jms_{{ variable.varName }}</code>
        </li>
      </ul>
      <p class="mt-3 text-sm leading-relaxed text-toned">{{ t("Snippets.SecretRemoveWarning") }}</p>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" :label="t('Common.Cancel')" @click="confirmSecretLoss = false" />
      <UButton color="error" :label="t('Snippets.SecretClearAndSave')" @click="submit(true)" />
    </template>
  </UModal>

  <UModal
    v-model:open="variablesOpen"
    :title="t('Snippets.VariableEditorTitle')"
    :ui="{ content: 'max-w-3xl', footer: 'justify-end gap-2' }"
    @after:leave="draftVariables = []"
  >
    <template #body>
      <ScriptVariableEditor v-model="draftVariables" />
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="variablesOpen = false" />
      <UButton color="primary" :label="t('Common.Confirm')" @click="applyVariables" />
    </template>
  </UModal>
</template>
