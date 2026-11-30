<script setup lang="ts">
import type { DesktopModelCheckResult } from "~/shared/desktopModelCheck";
import { checkDesktopModel } from "#koko/composables/agent/agentClient";

const props = defineProps<{ site: string; accountId: string; organizationId: string }>();
const { t } = useI18n();
const result = ref<DesktopModelCheckResult | null>(null);
const pending = shallowRef<AbortController | null>(null);
onScopeDispose(() => pending.value?.abort());

async function check() {
  if (pending.value) return;
  const request = new AbortController();
  pending.value = request;
  result.value = null;
  try {
    const outcome = await checkDesktopModel(
      { site: props.site, accountId: props.accountId, organizationId: props.organizationId },
      request.signal
    );
    if (!request.signal.aborted) result.value = outcome;
  } catch {
    if (!request.signal.aborted) result.value = "desktop_model_check_unavailable";
  } finally {
    pending.value = null;
  }
}
</script>

<template>
  <div class="space-y-1 text-xs">
    <div class="flex flex-wrap items-center gap-x-2">
      <UButton
        icon="i-lucide-scan-eye"
        size="xs"
        color="neutral"
        variant="ghost"
        :loading="Boolean(pending)"
        :disabled="Boolean(pending)"
        @click="check"
      >
        {{ t(pending ? "RightPanel.DesktopModelCheck.checking" : "RightPanel.DesktopModelCheck.check") }}
      </UButton>
      <span class="text-muted">{{ t("RightPanel.DesktopModelCheck.test_image") }}</span>
    </div>
    <p role="status" aria-live="polite" :class="result === 'desktop_model_ready' ? 'text-success' : 'text-warning'">
      {{ result ? t(`RightPanel.DesktopModelCheck.${result}`) : "" }}
    </p>
  </div>
</template>
