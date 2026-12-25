<script setup lang="ts">
import type { ConnectionDiagnosis, WorkspaceConnectionProgressStage } from "~/composables/workspaceConnectionProgress";
import AclPaneHost from "~/components/Workspace/aclPaneHost.vue";
import { isFaceLiveHostMessage } from "~/utils/faceLive";

const props = defineProps<{
  dismissible?: boolean;
  diagnosis?: ConnectionDiagnosis;
  error?: string;
  paneId?: string;
  stage: WorkspaceConnectionProgressStage;
}>();
const emit = defineEmits<{ cancel: []; edit: []; reconnect: [] }>();

const { t } = useI18n();
const { close, failFace, findScopeGroup, markFacePageReady, retryFace, submit } = useAclDialog();
const group = computed(() => findScopeGroup(props.paneId));
const { description, isReview } = useAclDialogPresentation(group);
const item = computed(() => group.value?.items[0]);
const waitingFace = computed(() => ["acl_face_verify", "acl_face_online"].includes(group.value?.code || ""));
const waiting = computed(() => {
  const current = item.value;
  if (!current || current.settled) return false;
  if (isReview.value) return ["ready", "submitting", "pending"].includes(current.status);
  if (waitingFace.value) return ["ready", "submitting", "verifying"].includes(current.status);
  return false;
});
const stageIndex = computed(() => ({ token: 0, session: 1, connected: 2 })[props.stage]);
const shownIndex = ref(0);
const overlayError = computed(() =>
  waiting.value ? undefined : props.error || (group.value ? description.value : undefined)
);
const failed = computed(() => Boolean(overlayError.value));
const detailReason = computed(() => {
  const detail = item.value?.detail;
  if (!detail) return "";
  return detail.startsWith("AclDialog.") ? t(detail) : detail;
});
const copy = computed(() => overlayError.value || (waiting.value ? description.value : "") || detailReason.value);
const diagnosticRows = computed(() => {
  const d = props.diagnosis;
  if (!d || !props.error || group.value) return [];
  const rows = [
    [t("SvncError.Code"), d.code],
    [t("SvncError.Stage"), t(`SvncError.${d.stage}`)],
    [t("SvncError.Time"), d.time]
  ];
  if (d.sessionId) rows.push([t("SvncError.Session"), d.sessionId]);
  return rows;
});
const diagnosisId = useId();
const expanded = ref(false);
const hint = computed(() => (props.diagnosis ? t(`SvncError.Hint.${props.diagnosis.code}`) : ""));
const copyStatus = ref("Copy");
watch(
  () => props.diagnosis,
  () => {
    expanded.value = false;
    copyStatus.value = "Copy";
    dismissed.value = false;
  }
);

async function copyDiagnostics() {
  const current = props.diagnosis;
  const text = ["JumpServer Web", props.error, hint.value, ...diagnosticRows.value.map((row) => row.join(": "))].join("\n");
  try {
    await navigator.clipboard.writeText(text);
    if (props.diagnosis === current) copyStatus.value = "Copied";
  } catch {
    if (props.diagnosis === current) copyStatus.value = "Manual";
  }
}

const showFaceStart = computed(
  () => waiting.value && waitingFace.value && ["ready", "failed"].includes(item.value?.status || "")
);
const faceFrame = ref<HTMLIFrameElement | null>(null);
const stageLabel = computed(() =>
  t(["ConnectionSetup.CreateToken", "ConnectionSetup.OpenSession", "ConnectionSetup.Connected"][stageIndex.value]!)
);

function iconColor(index: number) {
  if (failed.value && (index === 0 || stageIndex.value === index)) return "error";
  if (waiting.value && index === 0) return "warning";
  return index <= shownIndex.value ? "primary" : "neutral";
}

const settleStep3 = ref(false);
const dismissed = ref(false);
const playId = ref(0);
const wipeOn = ref(false);
const lateOn = ref(false);
let lateTimer: ReturnType<typeof setTimeout> | undefined;

function dismiss() {
  dismissed.value = true;
}

function replayWipe() {
  playId.value++;
  wipeOn.value = false;
  lateOn.value = false;
  if (lateTimer) clearTimeout(lateTimer);
  requestAnimationFrame(() => {
    wipeOn.value = shownIndex.value >= 1 || failed.value;
  });
  if (failed.value || shownIndex.value >= 2) {
    lateTimer = setTimeout(() => {
      lateOn.value = true;
    }, 760);
  }
}

function ringClass(index: number) {
  if (failed.value && (index === 0 || stageIndex.value === index)) return "is-failed";
  if (failed.value && index === 2 && lateOn.value) return "is-failed";
  if (waiting.value && index === 0) return "is-wait";
  if (index < stageIndex.value) return "is-done";
  if (index === 2 && settleStep3.value) return "is-done";
  return "is-spin";
}

watch([stageIndex, failed, waiting], ([value, isFailed]) => {
  shownIndex.value = value;
  if (value >= 1 || isFailed) {
    requestAnimationFrame(() => {
      wipeOn.value = true;
    });
  }
  if (value === 2 && !isFailed && !waiting.value) {
    settleStep3.value = false;
    requestAnimationFrame(() => {
      settleStep3.value = true;
    });
    return;
  }
  settleStep3.value = false;
});
watch(failed, (isFailed, wasFailed) => {
  if (isFailed !== wasFailed) replayWipe();
});
watch([() => props.error, () => props.stage], () => {
  dismissed.value = false;
});
watch(
  () => [group.value?.id, group.value?.code, group.value?.submitted],
  () => {
    const current = group.value;
    if (current?.code === "acl_review" && !current.submitted) void submit(current);
  },
  { immediate: true }
);
onMounted(() => {
  requestAnimationFrame(() => {
    shownIndex.value = stageIndex.value;
    replayWipe();
  });
  window.addEventListener("message", handleFaceMessage);
});
onBeforeUnmount(() => {
  if (lateTimer) clearTimeout(lateTimer);
  window.removeEventListener("message", handleFaceMessage);
});

function handleFaceMessage(event: MessageEvent) {
  const current = group.value;
  if (!current || !isFaceLiveHostMessage(event.data) || !faceFrame.value) return;
  if (event.source !== faceFrame.value.contentWindow) return;
  const expectedOrigin = current.faceUrl ? new URL(current.faceUrl).origin : "";
  if (!expectedOrigin || event.origin !== expectedOrigin) return;
  if (event.data.event === "page_ready") markFacePageReady(current);
  if (event.data.event === "client_error") {
    failFace(current, String(event.data.message || "AclDialog.FacePageUnavailable"));
  }
  if (event.data.event === "retry_requested") void retryFace(current);
}

async function startFace() {
  const current = group.value;
  if (!current) return;
  if (item.value?.status === "failed") await retryFace(current);
  else await submit(current);
}

async function cancelWait() {
  if (group.value) await close(group.value);
  emit("cancel");
}

async function editConnection() {
  if (group.value) await close(group.value);
  emit("edit");
}

async function reconnect() {
  replayWipe();
  if (group.value) await close(group.value);
  emit("reconnect");
}
</script>

<template>
  <div
    v-if="group?.code === 'acl_controls' && paneId"
    class="absolute inset-0 z-20 bg-[var(--workspace-surface-background)]"
  >
    <AclPaneHost :scope-id="paneId" />
  </div>
  <div
    v-else
    v-show="!dismissed"
    :role="failed ? 'alert' : 'status'"
    aria-live="polite"
    class="connection-progress-overlay absolute inset-0 z-20 grid place-items-center overflow-y-auto"
    :class="[
      { 'connection-progress-overlay--face': group?.faceUrl },
      diagnosticRows.length
        ? 'grid-cols-1 bg-[var(--workspace-surface-background)] p-4'
        : 'bg-[color-mix(in_srgb,var(--workspace-surface-background)_80%,transparent)] p-6 backdrop-blur-sm'
    ]"
  >
    <div
      v-if="diagnosticRows.length"
      class="m-auto flex w-full max-w-sm min-w-0 flex-col items-center text-center"
    >
      <UButton
        v-if="dismissible"
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        :aria-label="t('Common.Close')"
        class="absolute top-2 right-2"
        @click="dismiss"
      />
      <span class="relative mb-4 flex text-(--app-text-secondary)" aria-hidden="true">
        <UIcon name="i-lucide-monitor" class="size-11" />
        <UIcon name="i-lucide-x" class="absolute right-0 bottom-0 size-5 bg-[var(--workspace-surface-background)] text-error" />
      </span>
      <h2 class="text-base font-semibold wrap-anywhere text-highlighted">{{ copy }}</h2>
      <p class="mt-1.5 text-sm leading-5 text-pretty wrap-anywhere text-(--app-text-secondary)">{{ hint }}</p>
      <div class="mt-5 flex flex-wrap justify-center gap-2.5">
        <UButton color="primary" icon="i-lucide-rotate-ccw" class="min-h-8 px-3 text-sm" @click="reconnect">
          {{ t("WorkspacePane.Reconnect") }}
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          class="min-h-8 px-3 text-sm"
          :trailing-icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :aria-controls="diagnosisId"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ t("SvncError.Title") }}
        </UButton>
        <UButton v-if="stageIndex === 0" color="neutral" variant="outline" @click="editConnection">
          {{ t("ConnectionSetup.BackToForm") }}
        </UButton>
      </div>
      <div v-show="expanded" :id="diagnosisId" class="mt-5 w-full max-w-[350px] border-t border-default pt-4 text-left text-xs">
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 leading-[18px] select-text">
          <template v-for="([label, value], index) in diagnosticRows" :key="label">
            <dt class="text-(--app-text-secondary)">{{ label }}</dt>
            <dd class="flex flex-wrap items-center justify-between gap-x-2 wrap-anywhere tabular-nums" :class="{ 'font-semibold': !index }">
              {{ value }}
              <UButton
                v-if="!index"
                class="-my-1.5 min-h-7 px-1.5 text-xs"
                icon="i-lucide-copy"
                :aria-label="t('SvncError.Copy')"
                variant="ghost"
                @click="copyDiagnostics"
              >
                {{ copyStatus === "Copied" ? t("SvncError.Copied") : t("Common.Copy") }}
              </UButton>
            </dd>
          </template>
        </dl>
        <p v-if="copyStatus === 'Manual'" class="mt-2 text-(--app-text-secondary)">{{ t("SvncError.Manual") }}</p>
      </div>
    </div>
    <div
      v-else
      class="relative m-auto w-full max-w-lg"
      :class="[
        { 'connection-progress-card--face': group?.faceUrl },
        failed && !group?.faceUrl
          ? 'rounded-xl border border-default bg-default p-5 shadow-[var(--theme-shadow-soft)]'
          : ''
      ]"
    >
      <div v-if="failed && !group?.faceUrl" class="flex items-center gap-2.5">
        <UIcon name="i-lucide-circle-alert" class="size-5 shrink-0 text-error" />
        <h2 class="min-w-0 flex-1 text-base font-semibold text-highlighted">{{ t("ConnectError.ConnectFailed") }}</h2>
        <UButton
          v-if="dismissible"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('Common.Close')"
          class="-my-1 -mr-1.5"
          @click="dismiss"
        />
      </div>
      <div v-show="!group?.faceUrl && !failed" class="flex w-full items-center gap-5" aria-hidden="true">
        <span class="relative shrink-0">
          <svg class="step-ring" :class="ringClass(0)" viewBox="0 0 52 52" aria-hidden="true">
            <circle cx="26" cy="26" r="24" pathLength="100" />
          </svg>
          <UButton
            as="span"
            :icon="failed ? 'i-lucide-circle-alert' : 'i-lucide-square-terminal'"
            variant="soft"
            square
            size="lg"
            :color="iconColor(0)"
            class="pointer-events-none !rounded-full"
          />
        </span>
        <span class="progress-line" :class="{ 'is-error': failed }">
          <span class="progress-line-fill" :class="{ 'is-on': shownIndex >= 1 || failed }" />
        </span>
        <span class="progress-label shrink-0 text-3xl font-semibold tracking-[0.08em]">
          JumpServer
          <span
            :key="playId"
            class="progress-label-wipe"
            :class="{ 'is-on': wipeOn && (shownIndex >= 1 || failed), 'is-error': failed }"
            aria-hidden="true"
          >
            JumpServer
          </span>
        </span>
        <span class="progress-line" :class="{ 'is-error': failed && lateOn }">
          <span
            class="progress-line-fill progress-line-fill--late"
            :class="{ 'is-on': shownIndex >= 2 || (failed && lateOn) }"
          />
        </span>
        <span class="relative shrink-0">
          <svg
            v-if="stageIndex === 2 || lateOn"
            class="step-ring"
            :class="ringClass(2)"
            viewBox="0 0 52 52"
            aria-hidden="true"
          >
            <circle cx="26" cy="26" r="24" pathLength="100" />
          </svg>
          <UButton
            as="span"
            :icon="failed && lateOn ? 'i-lucide-circle-x' : 'i-lucide-server'"
            variant="soft"
            square
            size="lg"
            :color="failed && lateOn ? 'error' : iconColor(2)"
            class="pointer-events-none !rounded-full"
          />
        </span>
      </div>
      <div
        class="flex flex-col items-center gap-4"
        :class="
          group?.faceUrl
            ? 'connection-progress-face-content'
            : failed
              ? 'mt-3 !items-stretch'
              : 'absolute inset-x-0 top-full mt-4'
        "
      >
        <p
          v-if="copy"
          :key="`copy-${playId}`"
          class="error-copy max-h-40 w-full max-w-lg overflow-y-auto text-sm whitespace-pre-wrap wrap-break-word"
          :class="
            failed
              ? 'rounded-lg bg-elevated px-3.5 py-3 text-left font-ui-mono text-xs leading-5 text-default'
              : 'text-center text-default'
          "
        >
          {{ copy }}
        </p>
        <p
          v-if="detailReason && detailReason !== copy"
          :key="`detail-${playId}`"
          class="error-copy max-w-lg text-center text-xs text-muted"
        >
          {{ detailReason }}
        </p>
        <p v-if="waiting && item?.assignees" class="error-copy text-center text-xs text-muted">
          {{ t("AclDialog.Assignees", { value: item.assignees }) }}
        </p>
        <iframe
          v-if="group?.faceUrl"
          ref="faceFrame"
          :src="group.faceUrl"
          allow="camera"
          class="error-copy connection-progress-face-frame w-full max-w-lg rounded-lg border-0 bg-default"
          sandbox="allow-scripts allow-same-origin"
          @error="group && failFace(group, 'AclDialog.FacePageUnavailable')"
        />
        <div v-if="waiting || failed" class="error-copy flex flex-wrap gap-2" :class="failed ? 'justify-end' : 'justify-center'">
          <UButton v-if="waiting" color="neutral" variant="soft" @click="cancelWait">
            {{ t("Common.Cancel") }}
          </UButton>
          <UButton v-else-if="stageIndex === 0" color="neutral" variant="outline" @click="editConnection">
            {{ t("ConnectionSetup.BackToForm") }}
          </UButton>
          <UButton v-if="showFaceStart" color="primary" variant="soft" @click="startFace">
            {{ t("ConnectionSetup.StartFaceVerify") }}
          </UButton>
          <UButton v-else-if="failed" color="primary" icon="i-lucide-rotate-cw" @click="reconnect">
            {{ t("WorkspacePane.Reconnect") }}
          </UButton>
        </div>
        <span v-else class="sr-only">{{ stageLabel }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
[data-pane-id]:has([data-pane-close-confirmation]) > .connection-progress-overlay {
  visibility: hidden;
}

.connection-progress-overlay--face {
  display: flex;
  overflow: auto;
}

.connection-progress-card--face {
  display: flex;
  flex-direction: column;
  max-height: 100%;
  margin: auto;
}

.connection-progress-face-content {
  flex: 1 1 auto;
  min-height: 0;
}

.connection-progress-face-frame {
  height: 520px;
  min-height: 400px;
  flex-shrink: 1;
}

.progress-line {
  position: relative;
  height: 2px;
  min-width: 1.5rem;
  flex: 1;
  overflow: hidden;
  border-radius: 999px;
  background: var(--app-border);
}

.progress-line-fill {
  position: absolute;
  inset: 0;
  transform: scaleX(0);
  transform-origin: left center;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--theme-accent) 25%, transparent),
    var(--theme-accent) 55%,
    color-mix(in srgb, var(--theme-accent) 0%, transparent)
  );
  transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
}

.progress-line-fill--late {
  transition-delay: 0ms;
}

.progress-line-fill.is-on {
  transform: scaleX(1);
}

.progress-label {
  position: relative;
  color: var(--app-muted);
}

.progress-label-wipe {
  position: absolute;
  inset: 0;
  color: var(--theme-accent);
  clip-path: inset(0 100% 0 0);
  filter: drop-shadow(0 0 12px color-mix(in srgb, var(--theme-accent) 50%, transparent));
  transition:
    clip-path 420ms cubic-bezier(0.22, 1, 0.36, 1),
    color 420ms ease,
    filter 420ms ease;
  transition-delay: 380ms;
}

.progress-label-wipe.is-on {
  clip-path: inset(0 0 0 0);
}

.progress-label-wipe.is-error {
  color: var(--ui-error);
  filter: drop-shadow(0 0 12px color-mix(in srgb, var(--ui-error) 50%, transparent));
}

.progress-line.is-error {
  background: color-mix(in srgb, var(--ui-error) 28%, transparent);
}

.progress-line.is-error .progress-line-fill {
  background: var(--ui-error);
}

.step-ring {
  position: absolute;
  inset: -0.35rem;
  width: calc(100% + 0.7rem);
  height: calc(100% + 0.7rem);
  overflow: visible;
  pointer-events: none;
  transform: rotate(-90deg);
}

.step-ring circle {
  fill: none;
  stroke: var(--theme-accent);
  stroke-width: 2.25;
  stroke-linecap: round;
  stroke-dasharray: 28 72;
  transform-origin: 26px 26px;
  transition:
    stroke 420ms ease,
    stroke-dasharray 420ms cubic-bezier(0.22, 1, 0.36, 1);
}

.step-ring.is-spin circle {
  animation: server-spin 0.8s linear infinite;
}

.step-ring.is-wait circle {
  animation: server-spin 0.8s linear infinite;
  stroke: var(--ui-warning);
}

.step-ring.is-done circle {
  animation: none;
  stroke-dasharray: 100 0;
}

.step-ring.is-failed circle {
  animation: none;
  stroke: var(--ui-error);
  stroke-dasharray: 100 0;
}

.error-copy {
  animation: error-copy-in 420ms ease both;
}

@keyframes server-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes error-copy-in {
  from {
    opacity: 0;
    clip-path: inset(0 100% 0 0);
  }
  to {
    opacity: 1;
    clip-path: inset(0 0 0 0);
  }
}
</style>
