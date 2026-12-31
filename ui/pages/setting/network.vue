<script setup lang="ts">
import type {
  PrivateAction,
  PrivateDiagnostics,
  PrivateOptions,
  PrivateSnapshot,
  TunnelCounters
} from "~/shared/privateAccess";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { tunnelRate } from "~/shared/privateAccess";

definePageMeta({
  middleware: async () => {
    if (!isDesktopRuntime() || !(await desktopInvoke<boolean>("private_access_available").catch(() => false)))
      return navigateTo("/setting/appearance", { replace: true });
  }
});

const { t, locale } = useI18n();
const { closeSettings } = useSettingsWindow();
const toast = useToast();
const state = shallowRef<PrivateSnapshot>();
const live = computed(() => state.value?.status === "connected" || state.value?.status === "retrying");
const busy = ref("");
const loading = ref(true);
const checks = ref<PrivateDiagnostics>();
const eventsOpen = ref(false);
const latency = ref<number | null>();
interface Point {
  time: number;
  rx?: number;
  tx?: number;
  ms?: number;
}
const points = shallowRef<Point[]>([]);
const last = computed(() => points.value.at(-1));
let prior: { at: number; stats?: TunnelCounters } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;
let disposed = false;
const options = computed(
  () =>
    [
      { key: "auto", title: t("PrivateAccess.Auto"), hint: t("PrivateAccess.AutoNote") },
      { key: "retry", title: t("PrivateAccess.Retry"), hint: t("PrivateAccess.RetryNote") },
      { key: "direct", title: t("PrivateAccess.Direct"), hint: t("PrivateAccess.DirectNote") }
    ] as const
);
const eventNames = computed(() => ({
  opening: t("WorkspacePane.StatusConnecting"),
  up: t("PrivateAccess.Connected"),
  closed: t("RightPanel.SessionStatusDisconnected"),
  renew: t("PrivateAccess.Renewed"),
  retry: t("PrivateAccess.Retrying"),
  expired: t("PrivateAccess.Expired"),
  denied: t("PrivateAccess.Denied"),
  failed: t("WorkspacePane.StatusFailed")
}));
const title = computed(
  () =>
    ({
      connected: t("WorkspacePane.StatusConnected"),
      connecting: t("WorkspacePane.StatusConnecting"),
      offline: t("StatusFooter.Disconnected"),
      retrying: t("PrivateAccess.Retrying")
    })[state.value?.status || "offline"]
);
const log = computed(
  () => state.value?.events.map((e) => ({ time: time(e.at), text: eventNames.value[e.kind] })) || []
);
const diagnostics = computed(() => [
  { label: t("Common.LoginSite"), ok: checks.value?.public },
  { label: t("PrivateAccess.Helper"), ok: checks.value?.helper },
  { label: t("PrivateAccess.Gateway"), ok: live.value ? checks.value?.latency != null : undefined }
]);

function time(ms?: number) {
  return ms ? new Date(ms).toLocaleTimeString(locale.value.replace("_", "-"), { hour12: false }) : "—";
}
function rate(value?: number) {
  if (value === undefined) return "—";
  const step = value >= 1048576 ? 2 : value >= 1024 ? 1 : 0;
  return `${(value / 1024 ** step).toFixed(step ? 1 : 0)} ${["B/s", "KiB/s", "MiB/s"][step]}`;
}
const scales = computed(() => ({
  speed: Math.max(1, ...points.value.flatMap((p) => [p.tx || 0, p.rx || 0])),
  delay: Math.max(1, ...points.value.map((p) => p.ms || 0))
}));
function path(field: "rx" | "tx" | "ms") {
  const end = last.value?.time || 0;
  let gap = true;
  return points.value
    .map((p) => {
      const val = p[field];
      if (val === undefined) {
        gap = true;
        return "";
      }
      const x = 300 - (end - p.time) / 200;
      const y = 49 - (44 * val) / (field === "ms" ? scales.value.delay : scales.value.speed);
      const mark = gap ? "M" : "L";
      gap = false;
      return `${mark + x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}
function reset() {
  prior = undefined;
  points.value = [];
  latency.value = undefined;
  checks.value = undefined;
}
async function update() {
  clearTimeout(timer);
  const id = ++revision;
  if (disposed || document.hidden || !isDesktopRuntime()) return;
  try {
    const s = await desktopInvoke<PrivateSnapshot | undefined>("private_access_status");
    if (id !== revision) return;
    if (
      state.value?.issuer !== s?.issuer ||
      state.value?.started !== s?.started ||
      (prior && performance.now() - prior.at > 10000)
    )
      reset();
    state.value = s;
    if (!live.value || !s) return;
    const now = performance.now();
    const speeds = tunnelRate(prior?.stats, s.counters, now - (prior?.at || now));
    prior = { at: now, stats: s.counters };
    const result = await desktopInvoke<{ milliseconds: number | null } | undefined>("private_access_latency");
    if (id !== revision) return;
    latency.value = result?.milliseconds;
    points.value = [
      ...points.value.filter((p) => p.time > now - 60000).slice(-39),
      { time: now, ...speeds, ms: latency.value ?? undefined }
    ];
  } catch {
    if (id === revision) {
      state.value = undefined;
      reset();
    }
  } finally {
    if (id === revision) {
      loading.value = false;
      timer = setTimeout(update, live.value ? 2000 : 5000);
    }
  }
}
function start() {
  disposed = false;
  document.addEventListener("visibilitychange", update);
  void update();
}
function stop() {
  disposed = true;
  revision++;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", update);
  reset();
  state.value = undefined;
  loading.value = true;
}
onMounted(start);
onActivated(() => {
  if (disposed) start();
});
onDeactivated(stop);
onBeforeUnmount(stop);
async function run(task: PrivateAction | "diagnose" | "option", name?: keyof PrivateOptions, enabled?: boolean) {
  if (busy.value || !state.value) return;
  busy.value = task;
  try {
    if (task === "diagnose") {
      const prev = state.value;
      const result = await desktopInvoke<PrivateDiagnostics>("private_access_diagnose");
      if (state.value?.issuer === prev.issuer && state.value?.started === prev.started) checks.value = result;
    } else if (task === "option") {
      await desktopInvoke("private_access_option", { name, enabled });
    } else {
      const ok = await desktopInvoke<boolean>("private_access_action", { action: task });
      if (ok && (task === "connect" || task === "reauth")) await closeSettings();
      if (ok && task === "repair" && state.value?.managed)
        toast.add({ title: t("PrivateAccess.Repaired"), color: "success" });
    }
  } catch {
    toast.add({ title: t("PrivateAccess.Failure"), color: "error" });
  } finally {
    busy.value = "";
    void update();
  }
}
async function copyEvents() {
  try {
    await navigator.clipboard.writeText(log.value.map((e) => `${e.time}  ${e.text}`).join("\n"));
    toast.add({ title: t("Setting.LogsCopied"), color: "success" });
  } catch {
    toast.add({ title: t("Common.CopyFailed"), color: "error" });
  }
}
</script>

<template>
  <div class="space-y-6 pb-3">
    <USkeleton v-if="loading" class="h-36" />
    <UAlert
      v-else-if="!state"
      color="neutral"
      variant="soft"
      icon="i-lucide-unplug"
      :title="t('PrivateAccess.Name')"
      :description="t('PrivateAccess.Offline')"
    />
    <template v-else>
      <SettingsSection :title="t('PrivateAccess.Name')">
        <template #title-suffix>
          <UBadge
            :label="title"
            :color="state.status === 'retrying' ? 'warning' : live ? 'success' : 'neutral'"
            variant="subtle"
            size="sm"
          />
        </template>
        <template #actions>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-scan-line"
            :loading="busy === 'diagnose'"
            :disabled="!!busy"
            :label="t('PrivateAccess.Diagnose')"
            @click="run('diagnose')"
          />
        </template>
        <SettingsGroup>
          <div class="flex flex-wrap items-center gap-3 p-4">
            <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-(--app-surface-canvas)">
              <UIcon
                :name="live ? 'i-lucide-shield-check' : 'i-lucide-shield'"
                class="size-6"
                :class="live ? 'text-success' : 'text-muted'"
              />
            </div>
            <div class="min-w-0 grow">
              <p class="font-semibold text-highlighted">{{ state.issuer.replace("https://", "") }}</p>
              <p class="mt-0.5 text-xs break-all text-muted">WireGuard · {{ state.endpoint }} / UDP</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton
                v-if="live"
                :label="t('PrivateAccess.OpenChrome')"
                icon="i-lucide-external-link"
                size="sm"
                :disabled="!!busy"
                @click="run('chrome')"
              />
              <UButton
                :label="live ? t('PrivateAccess.Disconnect') : t('Common.Connect')"
                :color="live ? 'neutral' : 'primary'"
                :variant="live ? 'outline' : 'solid'"
                size="sm"
                :icon="live ? 'i-lucide-unplug' : 'i-lucide-plug'"
                :disabled="!!busy || !state.available"
                @click="run(live ? 'disconnect' : 'connect')"
              />
            </div>
          </div>
          <dl class="grid grid-cols-2 gap-4 p-4 text-xs @2xl/settings:grid-cols-4">
            <div
              v-for="item in [
                [t('PrivateAccess.Gateway'), state.origin.replace('https://', '')],
                [t('PrivateAccess.Address'), state.address || '—'],
                [t('PrivateAccess.Handshake'), time((state.counters?.handshake || 0) * 1000)],
                [t('PrivateAccess.Lease'), live ? `${state.remaining} s` : '—']
              ]"
              :key="item[0]"
            >
              <dt class="mb-1 text-muted">{{ item[0] }}</dt>
              <dd class="font-mono text-sm font-medium text-highlighted tabular-nums">{{ item[1] }}</dd>
            </div>
          </dl>
          <div v-if="!live" class="px-4 py-3 text-xs text-muted">
            {{ state.available ? t("PrivateAccess.Offline") : t("PrivateAccess.Busy") }}
          </div>
          <div v-if="checks" class="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-xs">
            <div v-for="item in diagnostics" :key="item.label" class="flex items-center gap-1.5">
              <UIcon
                :name="
                  item.ok == null
                    ? 'i-lucide-circle-minus'
                    : item.ok
                      ? 'i-lucide-circle-check'
                      : 'i-lucide-circle-alert'
                "
                :class="item.ok == null ? 'text-muted' : item.ok ? 'text-success' : 'text-error'"
                class="size-4"
              />
              {{ item.label }} ·
              {{ item.ok == null ? "—" : item.ok ? t("UserProfile.Valid") : t("UserProfile.Invalid") }}
            </div>
          </div>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection v-if="live" :title="t('PrivateAccess.Trend')">
        <SettingsGroup padded :divided="false" body-class="grid gap-4 sm:grid-cols-2 sm:gap-6">
          <div class="min-w-0">
            <p class="text-xs text-muted">{{ t("PrivateAccess.Latency") }} · HTTPS</p>
            <p class="mt-1 text-xl font-semibold text-highlighted tabular-nums">
              {{ latency == null ? "—" : `${latency} ms` }}
            </p>
            <svg
              class="mt-2 h-14 w-full text-primary"
              aria-hidden="true"
              viewBox="0 0 300 54"
              preserveAspectRatio="none"
            >
              <path d="M0 5H300M0 27H300M0 49H300" stroke="var(--app-border-soft)" stroke-dasharray="2 3" />
              <path
                :d="path('ms')"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                vector-effect="non-scaling-stroke"
              />
            </svg>
          </div>
          <div class="min-w-0">
            <p class="text-xs text-muted">{{ t("PrivateAccess.Speed") }}</p>
            <div class="mt-1 flex flex-wrap gap-x-4 text-sm leading-7 font-semibold tabular-nums">
              <span class="flex items-center gap-1 text-primary">
                <UIcon name="i-lucide-arrow-down" />
                {{ rate(last?.rx) }}
              </span>
              <span class="flex items-center gap-1 text-success">
                <UIcon name="i-lucide-arrow-up" />
                {{ rate(last?.tx) }}
              </span>
            </div>
            <svg class="mt-2 h-14 w-full" aria-hidden="true" viewBox="0 0 300 54" preserveAspectRatio="none">
              <path d="M0 5H300M0 27H300M0 49H300" stroke="var(--app-border-soft)" stroke-dasharray="2 3" />
              <path
                v-for="k in ['rx', 'tx'] as const"
                :key="k"
                :d="path(k)"
                :class="k === 'rx' ? 'text-primary' : 'text-success'"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                vector-effect="non-scaling-stroke"
              />
            </svg>
          </div>
          <p v-if="!state.counters" class="text-xs text-muted sm:col-span-2">{{ t("PrivateAccess.Upgrade") }}</p>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection :title="t('Common.ConnectionSettings')">
        <SettingsGroup>
          <SettingsRow v-for="option in options" :key="option.key" :title="option.title" :description="option.hint">
            <USwitch
              :model-value="state.options[option.key]"
              :aria-label="option.title"
              :disabled="!!busy || !state.available"
              @update:model-value="run('option', option.key, $event)"
            />
            <template v-if="option.key === 'direct' && live && state.options.direct !== state.direct" #feedback>
              <p class="text-xs text-warning">{{ t("PrivateAccess.Next") }}</p>
            </template>
          </SettingsRow>
          <SettingsRow v-if="live" :title="t('PrivateAccess.Reauth')" :description="t('PrivateAccess.ReauthNote')">
            <UButton
              size="sm"
              variant="outline"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :disabled="!!busy"
              :label="t('Login.SignInAgain')"
              @click="run('reauth')"
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsGroup>
        <div class="flex items-center justify-between gap-3 px-3 py-2">
          <UButton
            :aria-expanded="eventsOpen"
            :icon="eventsOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            variant="ghost"
            color="neutral"
            :label="t('PrivateAccess.Events')"
            @click="eventsOpen = !eventsOpen"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="link"
            icon="i-lucide-copy"
            :disabled="!log.length"
            :label="t('Setting.CopyLogs')"
            @click="copyEvents"
          />
        </div>
        <ol v-if="eventsOpen" class="max-h-48 space-y-2 overflow-y-auto p-4 text-xs">
          <li v-if="!log.length" class="text-muted">{{ t("Setting.LogsEmpty") }}</li>
          <li v-for="(row, i) in log" :key="i" class="flex gap-4">
            <span class="font-mono text-muted">{{ row.time }}</span>
            {{ row.text }}
          </li>
        </ol>
        <SettingsRow
          :title="t('PrivateAccess.Helper')"
          :description="
            live
              ? t('PrivateAccess.Maintenance')
              : state.managed
                ? t('PrivateAccess.RepairNote')
                : t('PrivateAccess.Preview')
          "
        >
          <div class="flex flex-wrap gap-2">
            <UButton
              :label="state.managed ? t('PrivateAccess.Repair') : t('Setting.DownloadClient')"
              variant="outline"
              color="neutral"
              size="sm"
              :disabled="!!busy || live || !state.available"
              @click="run('repair')"
            />
            <UButton
              :label="t('PrivateAccess.Remove')"
              variant="soft"
              color="error"
              size="sm"
              :disabled="!!busy || live || !state.available"
              @click="run('remove')"
            />
          </div>
        </SettingsRow>
      </SettingsGroup>
    </template>
  </div>
</template>
