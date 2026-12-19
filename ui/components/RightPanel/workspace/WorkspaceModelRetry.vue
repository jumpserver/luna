<script setup lang="ts">
import type { AgentModelRetry } from "#koko/composables/agent/useAgentSession";
import { workspaceAssistantRunErrorText } from "~/composables/useWorkspaceAssistantSession";

const props = defineProps<{ retry: AgentModelRetry }>();
const { t } = useI18n();
const reason = computed(() =>
  props.retry.code === "model_invalid_request"
    ? t("RightPanel.AIModelRequestRejected")
    : workspaceAssistantRunErrorText(props.retry, t)
);
const label = computed(() => {
  const { attempt, maxRetries: total, httpStatus: status } = props.retry;
  return status
    ? t("RightPanel.AIModelRetryingHttp", { attempt, total, status })
    : t("RightPanel.AIModelRetrying", { attempt, total });
});
</script>

<template>
  <div role="status" aria-live="polite" class="flex items-center gap-2 text-xs text-muted">
    <UIcon name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin text-warning" />
    <span>
      {{ reason }}
      <span class="tabular-nums text-warning">{{ label }}</span>
    </span>
  </div>
</template>
