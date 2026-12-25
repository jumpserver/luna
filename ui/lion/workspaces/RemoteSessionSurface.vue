<script setup lang="ts">
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";

import { KokoBaseWorkspaceShell as BaseWorkspaceShell } from "#koko";
import type { GuacamoleConnectionErrorDetails } from "@/lion/utils/status";
import { svncDiagnosis } from "@/lion/utils/svncDiagnosis";
import ConnectView from "@/lion/views/ConnectView.vue";
import { useBaseWorkspaceSession } from "@/lion/workspaces/useBaseWorkspaceSession";
import LionProvider from "~/components/lion/LionProvider.vue";

const props = defineProps<{ tab: WorkspaceSessionTab }>();
const { t } = useI18n();
const tab = toRef(props, "tab");
const { context, error, loading, prepareSession, tokenId } = useBaseWorkspaceSession(tab);
const { markSessionConnected, markSessionDisconnected } = useWorkspaceTabs();

function handleConnected() {
  markSessionConnected(props.tab.id);
}

function handleDisconnected(message: string, details?: GuacamoleConnectionErrorDetails, dismissible = false) {
  const diagnosis = svncDiagnosis(props.tab.protocol, details);
  const reason = diagnosis ? t("SvncError." + diagnosis.code) : message;
  markSessionDisconnected(props.tab.id, reason, { dismissible, diagnosis });
}

watch(tokenId, () => void prepareSession(), { immediate: true });
</script>

<template>
  <LionProvider>
    <BaseWorkspaceShell
      :ready="Boolean(context) && !loading && !error"
      :loading="loading"
      :error="error"
      :loading-text="t('koko.workspace.preparingRemoteDesktop')"
    >
      <div class="relative h-full w-full min-h-0">
        <ConnectView :tab-id="tab.id" @connected="handleConnected" @disconnected="handleDisconnected" />
      </div>
    </BaseWorkspaceShell>
  </LionProvider>
</template>
