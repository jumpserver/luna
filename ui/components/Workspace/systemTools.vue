<script setup lang="ts">
import { useNow } from "@vueuse/core";
import { apiRequest } from "~/composables/useApiRequest";
import { withWebSitePrefix } from "~/utils/runtime";
const { t, locale } = useI18n();
const { openLina } = useWorkbench();
const now = useNow({ interval: 1000 });
const offset = ref<number>();
const desktop = isDesktopRuntime();
const target = ref("");
const output = ref("");
const running = ref(false);
const error = ref(false);
let socket: WebSocket | undefined;
const serverTime = computed(() =>
  offset.value === undefined
    ? "—"
    : new Date(now.value.getTime() + offset.value).toLocaleString(locale.value.replace("_", "-"))
);
async function loadTime() {
  try {
    const info = await apiRequest<{ CURRENT_TIME: string }>({ method: "GET", path: "/api/v1/settings/server-info/" });
    const timestamp = Date.parse(info.CURRENT_TIME);
    if (Number.isFinite(timestamp)) offset.value = timestamp - Date.now();
  } catch {
    offset.value = undefined;
  }
}
onMounted(loadTime);
function stop() {
  const current = socket;
  socket = undefined;
  current?.close();
  running.value = false;
}
onBeforeUnmount(stop);
function ping() {
  if (desktop || running.value || !target.value.trim()) return;
  error.value = false;
  output.value = "";
  const url = new URL(withWebSitePrefix("/ws/setting/tools/"), location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  try {
    const current = new WebSocket(url);
    socket = current;
    running.value = true;
    const host = target.value.trim();
    current.onopen = () => {
      if (socket === current) current.send(JSON.stringify({ tool_type: "ping", dest_ips: host }));
    };
    current.onmessage = (event) => {
      if (socket !== current) return;
      try {
        const message = JSON.parse(event.data).msg;
        if (typeof message === "string") output.value = (output.value + message).slice(-32768);
      } catch {
        error.value = true;
        stop();
      }
    };
    current.onclose = (event) => {
      if (socket === current) {
        error.value = event.code !== 1000;
        stop();
      }
    };
    current.onerror = () => {
      if (socket === current) {
        error.value = true;
        stop();
      }
    };
  } catch {
    error.value = true;
    stop();
  }
}
</script>
<template>
  <section class="workbench-section flex flex-wrap items-center gap-3">
    <UIcon name="i-lucide-clock" class="size-4 text-muted" />
    <h2 class="font-medium">{{ t("Workbench.ServerTime") }}</h2>
    <time class="ml-auto font-ui-mono">{{ serverTime }}</time>
    <UButton
      variant="ghost"
      color="neutral"
      icon="i-lucide-refresh-cw"
      :aria-label="t('Common.Refresh')"
      @click="loadTime"
    />
  </section>
  <section class="workbench-section space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="font-medium">{{ t("Workbench.Network") }}</h2>
      <UButton
        variant="outline"
        color="neutral"
        trailing-icon="i-lucide-arrow-up-right"
        :label="t('Workbench.Tools')"
        @click="openLina('/workbench/system-tools')"
      />
    </div>
    <form v-if="!desktop" class="flex flex-wrap gap-2" @submit.prevent="ping">
      <UInput
        v-model="target"
        icon="i-lucide-globe"
        class="min-w-36 flex-1"
        required
        :disabled="running"
        maxlength="253"
        pattern="[a-zA-Z0-9][a-zA-Z0-9.:\-]*"
        :aria-label="t('AssetCard.Address')"
        :placeholder="t('AssetCard.Address')"
      />
      <UButton
        v-if="running"
        type="button"
        icon="i-lucide-square"
        color="neutral"
        :label="t('Common.Cancel')"
        @click="stop"
      />
      <UButton v-else type="submit" icon="i-lucide-activity" :label="t('Workbench.Ping')" :disabled="!target.trim()" />
    </form>
    <p v-if="error" role="alert" class="text-error">{{ t("Common.OperationFailed") }}</p>
    <pre v-if="output" class="overflow-auto rounded-md bg-(--app-surface-input) p-3 font-ui-mono text-sm">{{
      output
    }}</pre>
  </section>
</template>
