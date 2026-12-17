<script setup lang="ts">
import type { WebProxySurfaceProps } from "./surface";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatWebProxyMessage, webProxyIpcErrorCode, webProxyMessages } from "./i18n";

interface WebProxyState {
  label: string;
  pages?: { id: number; title: string; url: string; favicon?: string; closable: boolean }[];
  activePageId?: number;
  url: string;
  title: string;
  loading: boolean;
  initialPageReady: boolean;
  error: string;
  navigationError?: string;
  autofillPending: boolean;
  autofillStartedAt: number;
  autofillPreviewFrozen: boolean;
  interactivePending?: boolean;
  interactiveCanComplete?: boolean;
  preview?: string;
}

interface WebProxyAutofillState {
  label: string;
  status: "ready" | "filling" | "filled" | "submitted" | "interactive" | "success" | "unavailable" | "error";
  message: string;
}

interface WebProxyRecordingState {
  label: string;
  status: "recording" | "paused" | "finishing" | "finished" | "error";
  frameCount: number;
}

const props = defineProps<WebProxySurfaceProps>();
const emit = defineEmits<{ reconnect: []; connected: []; fatal: [message: string] }>();
const { t } = useI18n({ useScope: "local", messages: webProxyMessages, fallbackLocale: "en" });
const formatMessage = (message: string) => formatWebProxyMessage(message, t);
const desktopWebProxy = props.bridge;
const pageStrip = ref<HTMLElement>();
const toolbarRef = ref<HTMLElement>();
const contentRef = ref<HTMLElement>();
const addressValue = ref("");
const pages = ref<NonNullable<WebProxyState["pages"]>>([]);
const activePageId = ref<number>();
const loading = ref(true);
const initialPageReady = ref(false);
const error = ref("");
const navigationError = ref("");
const autofillStatus = ref<WebProxyAutofillState["status"]>();
const autofillPending = ref(true);
const autofillPreviewFrozen = ref(false);
const autofillMessage = ref("WebProxy.EstablishingSecureLogin");
const preview = ref("");
const interactivePending = ref(false);
const contentStatusMessage = computed(() => {
  if (error.value) return error.value;
  if (interactivePending.value) return "";
  if (autofillPending.value && autofillPreviewFrozen.value) return autofillMessage.value;
  if (initialPageReady.value || navigationError.value) return "";
  return autofillPending.value ? autofillMessage.value : "WebProxy.Loading";
});
const interactiveCanComplete = ref(false);
const verificationCollapsed = ref(false);
const verificationCompletionError = ref("");
interface VerificationFrame {
  image: string;
  width: number;
  height: number;
  revision: number;
  text?: string;
  focusLabel?: string;
  editable?: boolean;
  cursor?: string;
}
const verificationFrame = ref<VerificationFrame | null>(null);
const verificationRenderedRevision = ref<number>();
const verificationHovering = ref(false);
const actionPending = ref(false);
const verificationCursor = computed(() =>
  verificationHovering.value && verificationFrame.value?.revision === verificationRenderedRevision.value
    ? verificationFrame.value?.cursor || "default"
    : "default"
);
const verificationWaitingMessage = computed(() =>
  actionPending.value || autofillStatus.value === "submitted"
    ? t("WebProxy.LoggingIn")
    : t("WebProxy.LoadingVerification")
);
const verificationInputRef = ref<HTMLTextAreaElement>();
let unlistenInteraction: (() => void) | undefined;
let dragging = false;
const waitingSeconds = ref(0);
let autofillStartedAt = Date.now();
let waitingTimer: ReturnType<typeof setInterval> | undefined;
let disposed = false;
const recordingStatus = ref<WebProxyRecordingState["status"]>();
const resizeObserver = ref<ResizeObserver>();
const overlayOpen = ref(false);
const viewLabel = `web-proxy-${globalThis.crypto?.randomUUID?.() || Date.now()}`;
const viewCreated = ref(false);
const navigationDisabled = computed(() => !viewCreated.value || autofillPending.value || Boolean(error.value));
let viewVisible = false;
let closePromise: Promise<boolean> | undefined;
let unlistenState: (() => void) | undefined;
let unlistenAutofillState: (() => void) | undefined;
let unlistenRecordingState: (() => void) | undefined;
let overlayObserver: MutationObserver | undefined;

// Nuxt UI teleports interactive overlays into the main webview, but desktop child
// webviews always render above that DOM. Custom floating panels opt in with
// data-native-view-overlay. Tooltips are intentionally excluded.
const OVERLAY_SELECTOR = [
  "[data-native-view-overlay]",
  '[role="menu"][data-state="open"]',
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
  '[data-reka-popper-content-wrapper] > [data-slot="content"][data-state="open"]:not([role="tooltip"])'
].join(",");

function syncOverlayState() {
  overlayOpen.value = Boolean(document.querySelector(OVERLAY_SELECTOR));
}

async function closeView() {
  if (closePromise) return closePromise;
  if (!viewCreated.value) return true;
  // Stop observers and concurrent close guards from using the view while recording finishes.
  viewCreated.value = false;
  viewVisible = false;
  closePromise = (async () => {
    await desktopWebProxy.setActive(viewLabel, false).catch(() => undefined);
    await desktopWebProxy.close(viewLabel);
    return true;
  })();
  return closePromise;
}

const request = computed(() => props.request);
const safeMode = computed(() => request.value?.safeMode === true);
const autofillLabel = computed(() => {
  switch (autofillStatus.value) {
    case "ready":
      return t("WebProxy.AwaitingAutofill");
    case "filling":
      return t("WebProxy.SecureLogin");
    case "filled":
      return t("WebProxy.AutofillCompleted");
    case "interactive":
      return t("WebProxy.AwaitingVerification");
    case "submitted":
      return t("WebProxy.LoginSubmitted");
    case "success":
      return t("WebProxy.LoginSuccess");
    case "unavailable":
      return t("WebProxy.AutofillNotConfigured");
    case "error":
      return t("WebProxy.AutofillFailed");
    default:
      return "";
  }
});
const recordingLabel = computed(() => {
  switch (recordingStatus.value) {
    case "recording":
      return t("WebProxy.Recording");
    case "paused":
      return t("WebProxy.RecordingPaused");
    case "finishing":
      return t("WebProxy.RecordingFinishing");
    case "finished":
      return t("WebProxy.RecordingFinished");
    case "error":
      return t("WebProxy.RecordingFailed");
    default:
      return "";
  }
});
const connectionStatus = computed(() => {
  if (error.value || (!initialPageReady.value && navigationError.value)) return t("WebProxy.ConnectionError");
  if (!initialPageReady.value || !viewCreated.value || loading.value)
    return t(props.browsable ? "WebProxy.Loading" : "WebProxy.Connecting");
  if (props.browsable) return t("WebProxy.LightweightBrowsing");
  return t(request.value?.proxyUrl ? "WebProxy.ConnectedThroughProxy" : "WebProxy.Connected");
});
const statusSummary = computed(() =>
  props.browsable
    ? connectionStatus.value
    : [
        connectionStatus.value,
        autofillStatus.value === "unavailable"
          ? t("WebProxy.CredentialAutofillNotConfigured")
          : t("WebProxy.AutofillStatus", { status: autofillLabel.value || t("WebProxy.AwaitingStatus") }),
        request.value?.recordingEnabled === false
          ? request.value?.proxyUrl
            ? request.value?.recordingSupported === false
              ? ""
              : t("WebProxy.RecordingDisabled")
            : t("WebProxy.RemoteSessionRecording")
          : recordingLabel.value || t("WebProxy.RecordingPreparing")
      ]
        .filter(Boolean)
        .join(" · ")
);

function viewBounds() {
  const rect = contentRef.value?.getBoundingClientRect();
  const toolbarBottom = toolbarRef.value?.getBoundingClientRect().bottom || 0;
  const top = Math.max(rect?.top || 0, toolbarBottom);
  const bottom = Math.max(rect?.bottom || top + 1, top + 1);
  return {
    x: rect?.left || 0,
    y: top,
    width: Math.max(rect?.width || 1, 1),
    height: bottom - top
  };
}

function shouldShowView() {
  const rect = contentRef.value?.getBoundingClientRect();
  return Boolean(
    viewCreated.value &&
    !error.value &&
    !verificationCollapsed.value &&
    props.active &&
    !overlayOpen.value &&
    document.visibilityState === "visible" &&
    rect &&
    rect.width > 1 &&
    rect.height > 1
  );
}

async function setViewVisible(visible: boolean) {
  if (!viewCreated.value || viewVisible === visible) return;
  viewVisible = visible;
  await desktopWebProxy.setActive(viewLabel, visible);
}

async function syncView() {
  const visible = shouldShowView();
  await setViewVisible(visible).catch((cause) => {
    error.value = webProxyIpcErrorCode(cause, "WebProxy.ConnectionFailed");
  });
  if (!visible || !viewCreated.value) return;
  await desktopWebProxy.setBounds(viewLabel, viewBounds()).catch((cause) => {
    error.value = webProxyIpcErrorCode(cause, "WebProxy.ConnectionFailed");
  });
}

function handleState(state: WebProxyState) {
  if (state.label !== viewLabel) return;
  pages.value = state.pages || [];
  activePageId.value = state.activePageId;
  if (state.url) addressValue.value = state.url;
  loading.value = state.loading;
  initialPageReady.value = state.initialPageReady;
  error.value = state.error;
  if (state.navigationError !== undefined) navigationError.value = state.navigationError;
  autofillPending.value = state.autofillPending;
  interactivePending.value = state.autofillPending && state.interactivePending === true;
  interactiveCanComplete.value = interactivePending.value && state.interactiveCanComplete === true;
  if (!state.autofillPending || state.error) verificationCollapsed.value = false;
  if (!interactivePending.value || state.error) {
    verificationFrame.value = null;
    verificationHovering.value = false;
  }
  autofillPreviewFrozen.value = state.autofillPreviewFrozen;
  autofillStartedAt = state.autofillStartedAt;
  if (state.preview) preview.value = state.preview;
  if (!state.autofillPending) {
    clearInterval(waitingTimer);
    if (!state.error) preview.value = "";
  }
  if (state.initialPageReady && !state.loading && !state.error && !state.autofillPending) emit("connected");
}

function scrollPages(event: WheelEvent) {
  const strip = pageStrip.value;
  if (!strip || strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
  event.preventDefault();
  strip.scrollLeft += event.deltaY;
}

watch(
  activePageId,
  () => pageStrip.value?.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" }),
  { flush: "post" }
);

async function pageAction(id: number, close = false) {
  if (navigationDisabled.value) return;
  try {
    if (close) await desktopWebProxy.closePage(viewLabel, id);
    else await desktopWebProxy.selectPage(viewLabel, id);
    await nextTick(syncView);
  } catch (cause) {
    navigationError.value = webProxyIpcErrorCode(cause, "WebProxy.OpenPageFailed");
  }
}

function history(direction: "back" | "forward") {
  if (navigationDisabled.value) return;
  void desktopWebProxy.history(viewLabel, direction);
}

function reload() {
  if (navigationDisabled.value) return;
  loading.value = true;
  void desktopWebProxy.reload(viewLabel);
}

async function navigate() {
  if (!props.browsable || navigationDisabled.value) return;
  const value = addressValue.value.trim();
  let target: URL;
  try {
    if (
      !value ||
      /^(?:about|data|file|javascript):/i.test(value) ||
      (/^[a-z][a-z\d+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value))
    )
      throw new Error();
    target = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!target.hostname || target.username || target.password) throw new Error();
  } catch {
    navigationError.value = "WebProxy.InvalidAddress";
    return;
  }
  navigationError.value = "";
  loading.value = true;
  try {
    await desktopWebProxy.navigate(viewLabel, target.toString());
  } catch (cause) {
    loading.value = false;
    if (!navigationError.value) navigationError.value = webProxyIpcErrorCode(cause, "WebProxy.OpenPageFailed");
  }
}

async function completeVerification() {
  if (actionPending.value || !interactiveCanComplete.value || verificationCollapsed.value) return;
  actionPending.value = true;
  verificationCompletionError.value = "";
  try {
    if (!(await desktopWebProxy.completeVerification(viewLabel))) {
      verificationCompletionError.value = "WebProxy.VerificationNotReady";
    }
  } catch {
    verificationCompletionError.value = "WebProxy.VerificationFailed";
  } finally {
    actionPending.value = false;
  }
}

async function collapseVerification() {
  if (actionPending.value || !interactivePending.value) return;
  sendVerificationInput({ type: "cancel" });
  dragging = false;
  verificationCollapsed.value = true;
  verificationHovering.value = false;
  await syncView();
}

async function resumeVerification() {
  verificationCollapsed.value = false;
  await syncView();
}

async function reconnect() {
  if (actionPending.value) return;
  actionPending.value = true;
  try {
    await closeView();
    emit("reconnect");
  } catch (cause) {
    error.value = webProxyIpcErrorCode(cause, "WebProxy.ConnectionFailed");
  } finally {
    actionPending.value = false;
  }
}

async function startRecording() {
  if (!request.value || !viewCreated.value || request.value.recordingEnabled === false) return;
  const bounds = viewBounds();
  try {
    await desktopWebProxy.startRecording({
      label: viewLabel,
      targetUrl: request.value.targetUrl,
      proxyUrl: request.value.proxyUrl,
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    });
  } catch {
    recordingStatus.value = "error";
    await closeView().catch(() => undefined);
    error.value = "WebProxy.RecordingStartFailedReconnect";
  }
}

function sendVerificationInput(input: Record<string, unknown>) {
  const frame = verificationFrame.value;
  if (
    !frame ||
    verificationRenderedRevision.value !== frame.revision ||
    !autofillPending.value ||
    overlayOpen.value ||
    verificationCollapsed.value
  )
    return;
  void desktopWebProxy.interactionInput(viewLabel, { ...input, revision: frame.revision }).catch(() => undefined);
}

function verificationPointer(event: PointerEvent, type: "mouseDown" | "mouseMove" | "mouseUp") {
  if (event.isPrimary === false || event.button > 0) return;
  const image = event.currentTarget as HTMLImageElement;
  const rect = image.getBoundingClientRect();
  const frame = verificationFrame.value;
  if (!frame) return;
  if (event.type === "pointercancel") {
    sendVerificationInput({ type: "cancel" });
    dragging = false;
    verificationHovering.value = false;
    return;
  }
  // object-contain can letterbox the image when the workspace is short.
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  const x = (event.clientX - rect.left - (rect.width - width) / 2) / width;
  const y = (event.clientY - rect.top - (rect.height - height) / 2) / height;
  verificationHovering.value = x >= 0 && y >= 0 && x < 1 && y < 1;
  if (type === "mouseDown") {
    if (x < 0 || y < 0 || x >= 1 || y >= 1) return;
    event.preventDefault();
    image.setPointerCapture(event.pointerId);
    verificationInputRef.value?.focus({ preventScroll: true });
    dragging = true;
  }
  if (x < 0 || y < 0 || x >= 1 || y >= 1) {
    if (dragging) sendVerificationInput({ type: "cancel" });
    dragging = false;
  } else {
    sendVerificationInput({ type, x, y });
  }
  if (type === "mouseUp") {
    dragging = false;
    if (image.hasPointerCapture(event.pointerId)) image.releasePointerCapture(event.pointerId);
  }
}

function verificationKey(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === " " && verificationFrame.value?.editable === false) {
    event.preventDefault();
    sendVerificationInput({ type: "key", key: "Space" });
    return;
  }
  if (event.key === "Escape") {
    verificationInputRef.value?.blur();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    // Paste is handled through the local textarea's input event; browser/menu
    // shortcuts are never forwarded to the target website.
    if (!((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v")) event.preventDefault();
    return;
  }
  if (
    [
      "Tab",
      "Enter",
      "Backspace",
      "Delete",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "Escape"
    ].includes(event.key)
  ) {
    event.preventDefault();
    sendVerificationInput({ type: "key", key: event.key, shift: event.shiftKey });
  }
}

function verificationText(event: Event) {
  if ((event as InputEvent).isComposing) return;
  const input = event.target as HTMLTextAreaElement;
  if (input.value) sendVerificationInput({ type: "text", text: input.value.slice(0, 256) });
  input.value = "";
}

function focus() {
  if (shouldShowView()) void setViewVisible(true);
}

watch(error, (message) => {
  if (message && !disposed) emit("fatal", formatMessage(message));
});
watch([() => props.active, overlayOpen, error, verificationCollapsed], () => nextTick(syncView));
watch([() => props.colorScheme, viewCreated], async ([colorScheme, created]) => {
  if (!created) return;
  // Also sync after creation in case the theme changed while its IPC was pending.
  await desktopWebProxy.setColorScheme(viewLabel, colorScheme).catch(() => {
    console.warn("Web Proxy color scheme sync failed");
  });
});

onMounted(async () => {
  if (!props.supported) {
    error.value = "WebProxy.DesktopOnly";
    loading.value = false;
    return;
  }
  if (!request.value) {
    error.value = "WebProxy.IncompleteSessionParameters";
    loading.value = false;
    return;
  }

  overlayObserver = new MutationObserver(syncOverlayState);
  overlayObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-state", "role"],
    childList: true,
    subtree: true
  });
  syncOverlayState();

  addressValue.value = request.value.targetUrl;
  unlistenState = await desktopWebProxy.onState<WebProxyState>(({ payload }) => {
    handleState(payload);
  });
  unlistenAutofillState = await desktopWebProxy.onAutofillState<WebProxyAutofillState>(({ payload }) => {
    if (payload.label !== viewLabel) return;
    autofillStatus.value = payload.status;
    autofillMessage.value = payload.message;
  });
  unlistenInteraction = await desktopWebProxy.onInteraction<{ label: string; frame: VerificationFrame | null }>(
    ({ payload }) => {
      if (payload.label !== viewLabel || !autofillPending.value || error.value) return;
      verificationFrame.value = payload.frame;
      if (!payload.frame) {
        dragging = false;
        verificationHovering.value = false;
      }
    }
  );
  unlistenRecordingState = await desktopWebProxy.onRecordingState<WebProxyRecordingState>(({ payload }) => {
    if (payload.label !== viewLabel) return;
    recordingStatus.value = payload.status;
    if (props.recordingRequired && payload.status === "error") emit("fatal", t("WebProxy.RecordingInterrupted"));
  });
  if (disposed) {
    unlistenState?.();
    unlistenAutofillState?.();
    unlistenRecordingState?.();
    unlistenInteraction?.();
    return;
  }
  resizeObserver.value = new ResizeObserver(() => void syncView());
  if (contentRef.value) resizeObserver.value.observe(contentRef.value);
  document.addEventListener("visibilitychange", syncView);
  waitingTimer = setInterval(() => {
    if (autofillPending.value && !error.value)
      waitingSeconds.value = Math.max(0, Math.floor((Date.now() - autofillStartedAt) / 1000));
  }, 1000);

  await nextTick();
  if (disposed) return;
  try {
    await desktopWebProxy.create({
      label: viewLabel,
      targetUrl: request.value.targetUrl,
      proxyUrl: request.value.proxyUrl,
      tokenId: String(request.value.tokenId || ""),
      tokenValue: String(request.value.tokenValue || ""),
      ticket: String(request.value.ticket || ""),
      successSelector: request.value.successSelector,
      interactiveSelector: request.value.interactiveSelector,
      safeMode: safeMode.value,
      colorScheme: props.colorScheme,
      // Session props are reactive; Electron IPC cannot clone a Vue proxy array.
      allowedUrls: toRaw(request.value.allowedUrls),
      applet: request.value.applet === true,
      ...viewBounds()
    });
    viewCreated.value = true;
    if (disposed) {
      await closeView();
      return;
    }
    viewVisible = false;
    await syncView();
    requestAnimationFrame(() => void syncView());
    await startRecording();
  } catch (cause) {
    clearInterval(waitingTimer);
    loading.value = false;
    error.value = webProxyIpcErrorCode(cause, "WebProxy.ConnectionFailed");
  }
});

onBeforeUnmount(() => {
  disposed = true;
  clearInterval(waitingTimer);
  unlistenState?.();
  unlistenAutofillState?.();
  unlistenRecordingState?.();
  unlistenInteraction?.();
  resizeObserver.value?.disconnect();
  overlayObserver?.disconnect();
  document.removeEventListener("visibilitychange", syncView);
  if (viewCreated.value) void closeView().catch(() => undefined);
});

defineExpose({ focus, close: closeView });
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden bg-default">
    <div
      v-if="pages.length > 1"
      data-desktop-drag-region
      class="shrink-0 bg-(--app-selected-soft) pt-1.5"
      :class="{ 'pl-20': props.macInset }"
    >
      <div
        ref="pageStrip"
        data-testid="web-proxy-pages"
        role="group"
        class="flex gap-1.5 overflow-x-auto px-2 [scrollbar-width:none]"
        :aria-label="t('WebProxy.Pages')"
        @wheel="scrollPages"
      >
        <div
          v-for="page in pages"
          :key="page.id"
          class="web-proxy-tab relative flex h-8 w-[220px] min-w-[100px] items-center rounded-t-[10px]"
          :class="
            page.id === activePageId
              ? 'is-active z-10 bg-default'
              : !navigationDisabled && 'hover:rounded-b-[10px] hover:bg-default/50'
          "
        >
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            class="h-full min-w-0 flex-1 cursor-default gap-2 rounded-full pr-2.5 pl-3 text-xs font-normal hover:bg-transparent active:bg-transparent"
            :title="page.title || page.url || t('WebProxy.NewPage')"
            :aria-pressed="page.id === activePageId"
            :disabled="navigationDisabled"
            @click="pageAction(page.id)"
          >
            <img v-if="page.favicon" :src="page.favicon" alt="" class="size-4 shrink-0" draggable="false" />
            <UIcon v-else name="i-lucide-globe" class="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="truncate">{{ page.title || page.url || t("WebProxy.NewPage") }}</span>
          </UButton>
          <UButton
            v-if="page.closable"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            class="mr-1.5 size-5 shrink-0 cursor-default justify-center rounded-full p-0 hover:bg-(--app-hover-strong)"
            :aria-label="t('WebProxy.ClosePage')"
            :disabled="navigationDisabled"
            @click="pageAction(page.id, true)"
          />
        </div>
      </div>
    </div>

    <div
      ref="toolbarRef"
      data-desktop-drag-region
      class="flex h-[var(--workspace-toolbar-height)] shrink-0 items-center gap-1.5 border-b border-default bg-default px-2"
      :class="props.macInset && pages.length <= 1 ? 'pl-22' : ''"
    >
      <UButton
        icon="i-lucide-arrow-left"
        class="rounded-full"
        color="neutral"
        variant="ghost"
        size="sm"
        :disabled="navigationDisabled"
        :aria-label="t('WebProxy.Back')"
        @click="history('back')"
      />
      <UButton
        icon="i-lucide-arrow-right"
        class="rounded-full"
        color="neutral"
        variant="ghost"
        size="sm"
        :disabled="navigationDisabled"
        :aria-label="t('WebProxy.Forward')"
        @click="history('forward')"
      />
      <UButton
        icon="i-lucide-rotate-cw"
        class="rounded-full"
        color="neutral"
        variant="ghost"
        size="sm"
        :loading="loading"
        :disabled="navigationDisabled"
        :aria-label="t('WebProxy.Refresh')"
        @click="reload"
      />
      <form class="relative min-w-0 flex-1" @submit.prevent="navigate">
        <UInput
          v-model="addressValue"
          :ui="{ base: 'rounded-full bg-(--app-selected-soft)/55 ring-0 focus-visible:bg-default' }"
          :icon="props.browsable ? 'i-lucide-globe-2' : 'i-lucide-lock-keyhole'"
          size="sm"
          class="w-full"
          :class="{ invisible: autofillPending && !error }"
          autocomplete="off"
          spellcheck="false"
          :disabled="navigationDisabled"
          :readonly="!props.browsable"
          :aria-label="props.browsable ? t('WebProxy.AddressBar') : t('WebProxy.AddressBarReadOnly')"
          :title="props.browsable ? t('WebProxy.EnterAddressHint') : t('WebProxy.ManualAddressUnsupported')"
        />
        <div
          v-if="autofillPending && !error"
          class="absolute inset-0 flex min-w-0 items-center gap-2 rounded-full bg-(--app-selected-soft)/55 px-3 text-xs text-muted"
          data-desktop-drag-region="false"
        >
          <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
          <span role="status" class="min-w-0 flex-1 truncate">{{ formatMessage(autofillMessage) }}</span>
          <span class="shrink-0 tabular-nums">
            {{ t("WebProxy.WaitedSeconds", { seconds: waitingSeconds }) }}
          </span>
          <UButton
            v-if="interactiveCanComplete && !verificationCollapsed"
            size="xs"
            :loading="actionPending"
            @click="completeVerification"
          >
            {{ t("WebProxy.FinishInteraction") }}
          </UButton>
          <UButton v-if="verificationCollapsed" size="xs" @click="resumeVerification">
            {{ t("WebProxy.ResumeVerification") }}
          </UButton>
          <UButton
            v-if="interactivePending && !verificationCollapsed"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="actionPending"
            @click="collapseVerification"
          >
            {{ t("WebProxy.Return") }}
          </UButton>
        </div>
      </form>
      <!-- Keep the tooltip inside the toolbar, above the native desktop webview. -->
      <UTooltip
        :text="statusSummary"
        :content="{ side: 'left', sideOffset: 8, avoidCollisions: false }"
        :ui="{ content: 'h-7 max-w-none whitespace-nowrap' }"
      >
        <UButton
          icon="i-lucide-info"
          color="neutral"
          variant="ghost"
          size="sm"
          class="size-7 shrink-0 cursor-help justify-center rounded-full"
          data-testid="web-proxy-session-status"
          :data-status="autofillStatus || 'pending'"
          :aria-label="t('WebProxy.SessionStatus', { status: statusSummary })"
        />
      </UTooltip>
    </div>

    <UAlert
      v-if="navigationError && !error"
      role="alert"
      color="warning"
      variant="subtle"
      :description="formatMessage(navigationError)"
      :ui="{ root: 'rounded-none py-2', description: 'text-xs' }"
      class="shrink-0"
    />

    <div ref="contentRef" class="relative min-h-0 flex-1 bg-default">
      <!-- The native view is hidden before credentials are released. The frozen
           preview lets the user see the form without exposing the filled values. -->
      <img
        v-if="preview && (!interactivePending || verificationCollapsed)"
        :src="preview"
        alt=""
        aria-hidden="true"
        draggable="false"
        class="pointer-events-none absolute inset-0 h-full w-full select-none object-fill"
      />
      <div
        v-if="contentStatusMessage"
        class="web-proxy-login-overlay absolute inset-0 flex flex-col overflow-auto p-6 text-center"
        :aria-busy="!error"
      >
        <div
          class="m-auto flex min-w-0 shrink-0 flex-col items-center justify-center gap-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-overlay)] text-sm text-[var(--app-fg)] shadow-[var(--theme-shadow-soft)]"
          :class="error ? 'min-h-56 w-full max-w-2xl px-8 py-8' : 'max-w-lg px-6 py-5'"
        >
          <UIcon
            :name="error ? 'i-lucide-circle-alert' : 'i-lucide-loader-circle'"
            class="size-7 text-muted"
            :class="{ 'animate-spin motion-reduce:animate-none': !error }"
          />
          <p v-if="error" class="text-base font-medium">{{ t("WebProxy.ConnectionFailed") }}</p>
          <p
            :role="error ? 'alert' : 'status'"
            aria-live="polite"
            class="max-h-[40vh] w-full overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
            :class="error ? 'leading-6' : ''"
          >
            {{ formatMessage(contentStatusMessage) }}
          </p>
          <p v-if="autofillPending && !error" class="text-xs text-muted">
            {{ t("WebProxy.WaitedSeconds", { seconds: waitingSeconds }) }}
          </p>
          <p v-if="preview && !error" class="text-xs text-muted">{{ t("WebProxy.SecureLoginPreview") }}</p>
          <div class="flex items-center gap-2">
            <UButton
              v-if="error && request && props.reconnectable"
              icon="i-lucide-rotate-cw"
              :loading="actionPending"
              @click="reconnect"
            >
              {{ t("WebProxy.Reconnect") }}
            </UButton>
          </div>
        </div>
      </div>

      <div v-if="verificationCollapsed && !error" class="absolute inset-0 grid place-items-center p-6 text-center">
        <p class="rounded-lg border border-default bg-default px-4 py-3 text-sm text-muted" role="status">
          {{ t("WebProxy.VerificationCollapsed") }}
        </p>
      </div>
      <div
        v-if="interactivePending && !verificationCollapsed && !error"
        class="absolute inset-0 flex min-h-0 flex-col items-center justify-center gap-3 p-4"
      >
        <p v-if="verificationCompletionError" class="shrink-0 text-xs text-error" role="alert">
          {{ formatMessage(verificationCompletionError) }}
        </p>
        <img
          v-if="verificationFrame && !overlayOpen"
          :key="verificationFrame.revision"
          :src="verificationFrame.image"
          :width="verificationFrame.width"
          :height="verificationFrame.height"
          :alt="t('WebProxy.VerificationArea')"
          draggable="false"
          class="min-h-0 max-w-full touch-none select-none object-contain"
          :style="{ cursor: verificationCursor }"
          @load="verificationRenderedRevision = verificationFrame.revision"
          @pointerenter="verificationPointer($event, 'mouseMove')"
          @pointerleave="verificationHovering = false"
          @pointerdown="verificationPointer($event, 'mouseDown')"
          @pointermove="verificationPointer($event, 'mouseMove')"
          @pointerup="verificationPointer($event, 'mouseUp')"
          @pointercancel="verificationPointer($event, 'mouseUp')"
          @contextmenu.prevent
        />
        <div v-else class="flex items-center gap-2 text-sm text-muted" role="status">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin motion-reduce:animate-none" />
          <span>{{ verificationWaitingMessage }}</span>
        </div>
        <p class="sr-only" aria-live="polite">{{ verificationFrame?.text }}</p>
        <textarea
          ref="verificationInputRef"
          class="sr-only"
          :aria-label="verificationFrame?.focusLabel || t('WebProxy.VerificationKeyboardHint')"
          autocomplete="off"
          autocapitalize="off"
          :spellcheck="false"
          @keydown="verificationKey"
          @input="verificationText"
          @compositionend="(event) => nextTick(() => verificationText(event))"
        />
      </div>

      <div
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 grid place-items-center bg-[var(--workspace-surface-background)] transition-opacity duration-150"
        :class="overlayOpen ? 'opacity-100' : 'opacity-0'"
      >
        <div
          class="flex items-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-overlay)] px-3 py-2 text-xs text-[var(--app-muted)] shadow-[var(--theme-shadow-soft)]"
        >
          <UIcon name="i-lucide-panels-top-left" class="size-4" />
          <span>{{ t("WebProxy.SessionInBackground") }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.web-proxy-tab:not(.is-active, :hover) + .web-proxy-tab:not(.is-active, :hover)::before {
  content: "";
  width: 1px;
  height: 16px;
  position: absolute;
  left: -3px;
  background: var(--app-border-strong);
}

/* Join the active page to the toolbar without covering adjacent click targets. */
.web-proxy-tab.is-active::before,
.web-proxy-tab.is-active::after {
  content: "";
  position: absolute;
  bottom: 0;
  width: 8px;
  height: 8px;
  pointer-events: none;
  background: radial-gradient(circle at top left, transparent 7.5px, var(--ui-bg) 8px);
}

.web-proxy-tab.is-active::before {
  right: 100%;
}

.web-proxy-tab.is-active::after {
  left: 100%;
  transform: scaleX(-1);
}

.web-proxy-login-overlay {
  background: color-mix(in srgb, var(--workspace-surface-background) 35%, transparent);
}

[data-desktop-drag-region] {
  -webkit-app-region: drag;
}

[data-desktop-drag-region] :deep(button),
[data-desktop-drag-region] :deep([role="button"]),
[data-desktop-drag-region] :deep(input) {
  -webkit-app-region: no-drag;
}
</style>
