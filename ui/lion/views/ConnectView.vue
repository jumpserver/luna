<script lang="ts" setup>
import type { GuacamoleFile } from "@/lion/hooks/useGuacamoleClient";
import type { LionUploadCustomRequestOptions, LionUploadFileInfo } from "@/lion/types/upload";
import type { GuacamoleConnectionErrorDetails } from "@/lion/utils/status";
import type { WorkspacePane } from "~/composables/useWorkspaceTabs";
import type { ConnectorSessionContext } from "~/shared/connectors/types/session";
import { connectorSessionKey } from "@jumpserver/connectors-core";
import { useDebounceFn } from "@vueuse/core";
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSftpTransferUi } from "#koko/composables/sftp/useSftpTransferUi";
import { useGuacamoleClient } from "@/lion/hooks/useGuacamoleClient";
import { createLionConnectTicket } from "@/lion/hooks/useLionConnectTicket";
import { useLionEndpoint } from "@/lion/hooks/useLionEndpoint";
import { LUNA_MESSAGE_TYPE } from "@/lion/types/postmessage.type";
import { withLionWsUrl } from "@/lion/utils/base";
import { getCurrentConnectParams } from "@/lion/utils/common";
import { resolveKeyboardLayout } from "@/lion/utils/keyboard";
import { lunaCommunicator } from "@/lion/utils/lunaBus";
import { getUploadErrorMessage } from "@/lion/utils/status";
import { svncDiagnosis } from "@/lion/utils/svncDiagnosis";
import { useLionSessionShareAdapter } from "@/lion/workspaces/useLionSessionShareAdapter";
import {
  closeLionUploads,
  registerLionWorkspaceSession,
  useLionUploadHistory
} from "@/lion/workspaces/useLionWorkspaceSessionRegistry";
import { getLunaPreferences } from "~/composables/useApiRequest";
import { useSettingManager } from "~/composables/useSettingManager";
import { useUserInfoStore } from "~/store/modules/userInfo";

const props = defineProps<{ tabId?: string }>();

const emit = defineEmits<{
  connected: [];
  reconnect: [];
  disconnected: [message: string, details?: GuacamoleConnectionErrorDetails, dismissible?: boolean];
}>();

const { activePaneId, closePane, setActivePane, tabs } = useWorkspaceTabs();
const isInputActive = () => !props.tabId || activePaneId.value === props.tabId;
const activateInputPane = () => {
  if (props.tabId) setActivePane(props.tabId);
};

const toast = useToast();
const { addErrorToast } = useErrorToast();
const { t } = useI18n();
const { signalQueued } = useSftpTransferUi();
const displayRef = shallowRef<HTMLElement | null>(null);
const sessionContext = inject(connectorSessionKey, ref<ConnectorSessionContext | null>(null));
const endpointUrl = useLionEndpoint(() => unref(sessionContext)?.endpointUrl);
const activeToken = ref("");
const activeTicket = ref("");
let ticketCreatedAt = 0;
let ticketRefreshPromise: Promise<string> | null = null;

const {
  guaDisplay,
  computerUse,
  connectToGuacamole,
  connectStatus,
  disconnected,
  connectionError,
  connectionErrorDetails,
  connectStatusLabel,
  confirmationSeconds,
  screenOnly,
  onlineUsersMap,
  disconnectGuaclient,
  sendTextToRemote,
  sendKeyEvent,
  uploadFile,
  clientFileReceived,
  fitToViewport,
  sendGuaSize,
  autoFit,
  setScalePercentage,
  scale,
  handleFolderOpen,
  driverName,
  loading,
  registerMouseAndKeyboardHandler,
  sessionObject,
  sessionPaused,
  currentUser,
  currentFolder,
  currentFolderFiles,
  hasClipboardPermission,
  directoryState,
  currentGuacFsObject,
  enableShare,
  action_permission,
  remoteClipboardText,
  clipboardPasteTextLimit,
  sendInputActive
} = useGuacamoleClient(t, endpointUrl, () => ({ ticket: activeTicket.value, token: activeToken.value }));
const desktopLocked = computed(() => computerUse.isLocked());

const resolveVisibleContainerSize = () => {
  const rect = displayRef.value?.getBoundingClientRect();
  if (!rect || rect.width < 1 || rect.height < 1) return null;
  return { width: Math.floor(rect.width), height: Math.floor(rect.height) };
};

// The server's minimum resolution must not enlarge a smaller local viewport.
const remoteSize = (size: { width: number; height: number }) => ({
  width: Math.max(size.width, 640),
  height: Math.max(size.height, 480)
});

let remoteWidth = 0;
let remoteHeight = 0;

const sendRemoteSize = useDebounceFn(() => {
  const size = resolveVisibleContainerSize();
  if (!autoFit.value || !size) return;

  const { width, height } = remoteSize(size);
  if (width === remoteWidth && height === remoteHeight) return;
  sendGuaSize(width, height);
  remoteWidth = width;
  remoteHeight = height;
}, 300);

const resizeDisplay = () => {
  const size = resolveVisibleContainerSize();
  if (!autoFit.value || !size) return;
  fitToViewport(size.width, size.height);
  sendRemoteSize();
};

let resizeObserver: ResizeObserver | null = null;

interface UploadItem {
  uploadOptions: LionUploadCustomRequestOptions;
  folder: GuacamoleFile;
}

const uploadingFiles = ref<Array<UploadItem>>([]);
const isUploading = ref(false);
const pane = tabs.value.flatMap((tab) => tab.panes).find((item) => item.id === props.tabId);
const displayUploadingFiles = useLionUploadHistory(pane);
const clipboardDraft = ref("");
const showRemoteClipboard = ref(false);
let uploadSequence = 0;

const createUploadId = () => {
  uploadSequence += 1;
  return globalThis.crypto?.randomUUID?.() || `lion-drop-${Date.now()}-${uploadSequence}`;
};

const user = useUserInfoStore();
const { state: webSession } = useWebSessionLock();
const { keyboardLayout: localKeyboardLayout, hydrationPromise } = useSettingManager();

async function getKeyboardLayout() {
  await hydrationPromise.value;
  // A connection token can load a profile without a Web session for user preferences.
  if (user.loggedIn && !webSession.value.missingSession) {
    try {
      const preferences = await getLunaPreferences();
      return resolveKeyboardLayout(preferences.graphics?.keyboard_layout || localKeyboardLayout.value);
    } catch (error) {
      addErrorToast({ title: t("Common.OperationFailed"), error });
    }
  }
  return resolveKeyboardLayout(localKeyboardLayout.value);
}

const keyboardLayout = shallowRef("en-us-qwerty");

const refreshConnectTicket = async () => {
  if (!activeToken.value) return activeTicket.value;
  if (activeTicket.value && Date.now() - ticketCreatedAt < 25 * 60 * 1000) return activeTicket.value;
  const previousTicket = activeTicket.value;
  const previousTicketAge = Date.now() - ticketCreatedAt;
  if (!ticketRefreshPromise) {
    ticketRefreshPromise = createLionConnectTicket(endpointUrl.value, activeToken.value).finally(() => {
      ticketRefreshPromise = null;
    });
  }
  try {
    activeTicket.value = await ticketRefreshPromise;
    ticketCreatedAt = Date.now();
    return activeTicket.value;
  } catch (error) {
    if (previousTicket && previousTicketAge < 30 * 60 * 1000) return previousTicket;
    throw error;
  }
};

const handleUploadFile = async (options: LionUploadCustomRequestOptions, folder: any) => {
  if (disconnected.value) return;
  if (action_permission.value && !action_permission.value.enable_upload) {
    toast.add({ title: `${t("koko.actions.upload")} ${t("NoPermission")}`, color: "warning" });
    return;
  }
  if (!currentGuacFsObject.value) return;
  const item = { uploadOptions: options, folder: folder || currentFolder.value };
  options.file.destinationLabel = sessionObject.value?.asset?.name || driverName.value;
  options.file.destinationPath = item.folder?.streamName;
  options.file.createdAt = Date.now();
  displayUploadingFiles.value.push(options.file);
  uploadingFiles.value.push(item);
  signalQueued();
  if (isUploading.value) return;
  isUploading.value = true;
  await processUploadQueue();
  if (directoryState.value !== "unavailable") handleFolderOpen(currentFolder.value);
};

const handleRemoveFile = (file: LionUploadFileInfo) => {
  if (file.status === "uploading") return;
  if (file.status === "pending") {
    uploadingFiles.value = uploadingFiles.value.filter((item) => item.uploadOptions.file.id !== file.id);
  }
  displayUploadingFiles.value = displayUploadingFiles.value.filter((item) => item.id !== file.id);
};

function stopUploads() {
  uploadingFiles.value = [];
  closeLionUploads(displayUploadingFiles.value);
}

watch(
  disconnected,
  (closed) => {
    if (closed) stopUploads();
  },
  { flush: "sync" }
);
onBeforeUnmount(stopUploads);

async function processUploadQueue() {
  while (isUploading.value && uploadingFiles.value.length > 0) {
    const uploadItem = uploadingFiles.value.shift();
    if (!uploadItem?.uploadOptions) continue;
    const { uploadOptions, folder } = uploadItem;

    try {
      uploadOptions.file.status = "uploading";
      await refreshConnectTicket();
      if (!currentGuacFsObject.value) break;
      await uploadFile(uploadOptions, folder);
      if (!currentGuacFsObject.value) break;
      uploadOptions.file.status = "finished";
    } catch (error) {
      if (!currentGuacFsObject.value) break;
      uploadOptions.file.status = "error";
      const msg = getUploadErrorMessage(error, t, String(sessionObject.value?.protocol || ""));
      uploadOptions.file.error = msg;
      addErrorToast({ title: msg });
    }
  }
  isUploading.value = false;
}

const fileDrop = (event: DragEvent) => {
  event.stopPropagation();
  event.preventDefault();
  if (desktopLocked.value) return;
  const files = event.dataTransfer?.files;
  if (!files?.length) return;

  Array.from(files).forEach((fileObj) => {
    const id = createUploadId();
    handleUploadFile(
      {
        file: {
          id,
          name: fileObj.name,
          batchId: id,
          percentage: 0,
          type: fileObj.type,
          status: "pending",
          file: fileObj
        }
      },
      currentFolder.value
    );
  });
};

const getBrowserTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (error) {
    console.debug("Unable to detect browser timezone", error);
    return "";
  }
};

const preventDefault = (event: Event) => {
  event.stopPropagation();
  event.preventDefault();
};

let displayElement: HTMLElement | null = null;
let disposed = false;

const handleLunaInputActive = () => {
  nextTick(() => sendInputActive());
};

const resolveConnectConfig = async () => {
  const ctx = unref(sessionContext);
  if (ctx?.tokenId) {
    return {
      // Lion 同时保留 TOKEN_ID 协议参数和 Koko 票据绑定所需的 token 参数。
      ws: withLionWsUrl("/ws/connect/", ctx.endpointUrl),
      token: ctx.tokenId,
      ticket: ctx.ticket || (await createLionConnectTicket(ctx.endpointUrl, ctx.tokenId))
    };
  }

  const params = getCurrentConnectParams();
  const token = params.data.token || params.data.TOKEN_ID || "";
  return {
    ws: withLionWsUrl("/ws/connect/", endpointUrl.value),
    token,
    ticket: await createLionConnectTicket(endpointUrl.value, token)
  };
};

onMounted(async () => {
  loading.value = true;
  await nextTick();
  if (disposed) return;

  lunaCommunicator.onLuna(LUNA_MESSAGE_TYPE.INPUT_ACTIVE, handleLunaInputActive);

  let connectConfig: Awaited<ReturnType<typeof resolveConnectConfig>>;
  try {
    // RDP chooses its keymap at connection time; keep the soft keyboard on that same layout.
    keyboardLayout.value = await getKeyboardLayout();
    if (disposed) return;
    connectConfig = await resolveConnectConfig();
  } catch (error) {
    if (disposed) return;
    loading.value = false;
    const message = error instanceof Error ? error.message : String(error);
    addErrorToast({ title: message });
    emit("disconnected", message, undefined, false);
    return;
  }
  if (disposed) return;
  const { ws, token, ticket } = connectConfig;
  activeToken.value = token;
  activeTicket.value = ticket;
  ticketCreatedAt = ticket ? Date.now() : 0;
  const { width, height } = remoteSize(
    resolveVisibleContainerSize() ?? {
      width: window.innerWidth,
      height: window.innerHeight
    }
  );
  connectToGuacamole(
    ws,
    {
      TOKEN_ID: token,
      token,
      ...(ticket ? { ticket } : {}),
      GUAC_KEYBOARD: keyboardLayout.value,
      GUAC_TIMEZONE: getBrowserTimezone()
    },
    width,
    height,
    true
  );

  const displayEl = displayRef.value;
  if (!displayEl || !guaDisplay.value) {
    loading.value = false;
    disconnectGuaclient();
    return;
  }
  displayElement = displayEl;
  displayEl.appendChild(guaDisplay.value.getElement());

  resizeObserver = new ResizeObserver(resizeDisplay);
  resizeObserver.observe(displayEl);
  resizeDisplay();

  displayEl.addEventListener("dragenter", preventDefault, false);
  displayEl.addEventListener("dragover", preventDefault, false);
  displayEl.addEventListener("drop", fileDrop, false);
  displayEl.addEventListener("contextmenu", preventDefault, false);

  registerMouseAndKeyboardHandler(isInputActive);
});

onUnmounted(() => {
  disposed = true;
  resizeObserver?.disconnect();
  resizeObserver = null;
  displayElement?.removeEventListener("dragenter", preventDefault, false);
  displayElement?.removeEventListener("dragover", preventDefault, false);
  displayElement?.removeEventListener("drop", fileDrop, false);
  displayElement?.removeEventListener("contextmenu", preventDefault, false);
  displayElement = null;
  disconnectGuaclient();
  lunaCommunicator.offLuna(LUNA_MESSAGE_TYPE.INPUT_ACTIVE, handleLunaInputActive);
  lunaCommunicator.sendLuna(LUNA_MESSAGE_TYPE.CLOSE, "");
});

const handleDownloadFile = async (file: { name: string; streamName?: GuacamoleFile["streamName"] }) => {
  if (!currentGuacFsObject.value || !file?.streamName) return;
  if (action_permission.value && !action_permission.value.enable_download) {
    toast.add({ title: t("FileDownloadDenied"), color: "warning" });
    return;
  }
  try {
    await refreshConnectTicket();
  } catch (error) {
    addErrorToast({ title: error instanceof Error ? error.message : String(error) });
    return;
  }
  currentGuacFsObject.value?.requestInputStream(file.streamName, (stream, mimetype) => {
    clientFileReceived(stream, mimetype, file.name);
  });
};

const fitPercentage = computed(() => Math.round(scale.value * 100));
const confirmationCancelled = ref(false);

watch([connectStatus, connectionError], ([status]) => {
  if (status === 3) emit("connected");
  else if (status === 5 && !disposed && !confirmationCancelled.value) {
    emit("disconnected", connectionError.value || t("GuacamoleErrDisconnected"), connectionErrorDetails.value, true);
  }
});

watch(autoFit, resizeDisplay, { flush: "post" });

const handleCombineKeys = (keys: string[]) => {
  if (desktopLocked.value) return;
  const keysyms = keys.map(Number);
  keysyms.forEach((keysym) => sendKeyEvent(1, keysym));
  setTimeout(() => keysyms.forEach((keysym) => sendKeyEvent(0, keysym)), 100);
};

const isRemoteApp = computed(() => Boolean(sessionObject.value?.remote_app));
const shareAdapter = useLionSessionShareAdapter({
  endpointUrl,
  enableShare,
  onlineUsersMap,
  sessionObject,
  ticket: activeTicket,
  tokenId: activeToken,
  refreshTicket: refreshConnectTicket
});

const confirmationAsset = computed(() => {
  const asset = sessionObject.value?.asset;
  return (typeof asset === "string" ? asset : asset?.name) || pane?.assetName;
});

function cancelConfirmation() {
  if (props.tabId) {
    void closePane(props.tabId);
    return;
  }
  confirmationCancelled.value = true;
  disconnectGuaclient();
  connectionErrorDetails.value = undefined;
  connectStatus.value = 5;
}

const controller = {
  confirmationSeconds,
  computerUse,
  actionPermission: action_permission,
  disconnected,
  autoFit,
  canSendKeys: computed(
    () =>
      connectStatus.value === 3 &&
      isInputActive() &&
      !confirmationSeconds.value &&
      !desktopLocked.value &&
      !sessionPaused.value &&
      currentUser.value.writable !== false
  ),
  clipboardDraft,
  clipboardPasteTextLimit,
  currentFolder,
  currentFolderFiles,
  displayUploadingFiles,
  driverName,
  directoryState,
  fitPercentage,
  hasClipboardPermission,
  isRemoteApp,
  keyboardLayout,
  remoteClipboardText,
  share: shareAdapter,
  showRemoteClipboard,
  downloadFile: handleDownloadFile,
  openFolder: handleFolderOpen,
  removeUploadFile: handleRemoveFile,
  sendClipboardText: (text: string) => {
    if (text) sendTextToRemote(text);
  },
  sendCombinationKeys: handleCombineKeys,
  sendKeyEvent,
  setAutoFit: (value: boolean) => {
    autoFit.value = value;
  },
  setScalePercentage,
  uploadFile: handleUploadFile
};

const standaloneDiagnosis = computed(() => {
  if (props.tabId || connectStatus.value !== 5) return undefined;
  return svncDiagnosis(String(sessionObject.value?.protocol || ""), connectionErrorDetails.value);
});
const standaloneId = useId();
const sessionId = computed(() => props.tabId || standaloneId);
const standaloneSession = computed<Pick<WorkspacePane, "id" | "assetName" | "protocol" | "status">>(() => ({
  id: sessionId.value,
  assetName: sessionObject.value?.asset?.name || "",
  protocol: String(sessionObject.value?.protocol || ""),
  status: disconnected.value ? "disconnected" : connectStatus.value === 3 ? "connected" : "connecting"
}));

watch(
  sessionId,
  (id, _previous, onCleanup) => {
    onCleanup(registerLionWorkspaceSession(id, controller));
  },
  { immediate: true }
);
</script>

<template>
  <div class="relative flex h-full w-full min-h-0 flex-col">
    <div v-if="loading && confirmationSeconds" class="absolute inset-0 z-10 overflow-auto">
      <div class="screen-lock-surface svnc-confirmation grid-cols-1" :class="{ 'p-4!': props.tabId }">
        <template v-if="!props.tabId">
          <div class="screen-lock-brand">
            <BrandLogo class="screen-lock-brand-mark" />
            <span>JumpServer</span>
          </div>
          <div class="screen-lock-security-indicator">{{ t("SvncError.Confirmation") }}</div>
        </template>
        <div class="screen-lock-content">
          <UCard :ui="{ root: 'screen-lock-form-card ring-0', body: 'p-5 sm:p-7' }">
            <div class="screen-lock-stack">
              <div class="screen-lock-heading" role="status">
                <UIcon name="i-lucide-clock-3" class="screen-lock-status-icon" />
                <h1>{{ t("SvncError.Waiting") }}</h1>
              </div>
              <dl v-if="confirmationAsset" class="screen-lock-user">
                <dt class="screen-lock-label">{{ t("RightPanel.SessionAsset") }}</dt>
                <dd class="screen-lock-user-value line-clamp-2" :title="confirmationAsset">{{ confirmationAsset }}</dd>
              </dl>
              <p role="timer" class="screen-lock-description tabular-nums">
                {{ t("SvncError.Countdown", { seconds: confirmationSeconds }) }}
              </p>
              <UButton block class="screen-lock-unlock-button" @click="cancelConfirmation">
                {{ t("SvncError.Cancel") }}
              </UButton>
            </div>
          </UCard>
        </div>
      </div>
    </div>
    <div v-else-if="loading" class="absolute inset-0 z-10 flex items-center justify-center bg-default/80">
      <div class="flex flex-col items-center gap-2 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" />
        <span>{{ connectStatusLabel }}</span>
      </div>
    </div>

    <div
      ref="displayRef"
      :inert="desktopLocked"
      class="relative flex h-full w-full min-h-0 *:m-auto *:shrink-0 *:overflow-clip"
      :class="autoFit ? 'overflow-hidden' : 'overflow-auto'"
      @pointerdown.capture="activateInputPane"
    />
    <div
      v-if="desktopLocked"
      class="absolute inset-0 z-10 flex touch-none items-start justify-center overflow-hidden p-2 select-none"
      @pointerdown.stop="activateInputPane"
      @contextmenu.prevent
      @wheel.prevent
      @dragover.prevent
      @drop.stop.prevent
    >
      <UButton
        icon="i-lucide-lock-keyhole"
        color="neutral"
        size="sm"
        class="max-w-full rounded-full shadow-md"
        :title="t('RightPanel.LunaAiDesktopLocked')"
        :label="t('RightPanel.LunaAiDesktopTakeOver')"
        @click.stop="computerUse.takeOver()"
      />
    </div>

    <UBadge
      v-if="screenOnly && connectStatus === 3"
      class="pointer-events-none absolute top-2 right-2 z-10"
      color="neutral"
      variant="subtle"
      icon="i-lucide-eye"
    >
      {{ t("SvncError.ViewOnly") }}
    </UBadge>
    <WorkspaceConnectionProgressOverlay
      v-if="standaloneDiagnosis"
      stage="session"
      :diagnosis="standaloneDiagnosis"
      :error="t(`SvncError.${standaloneDiagnosis.code}`)"
      @reconnect="emit('reconnect')"
    />
    <div
      v-else-if="confirmationCancelled && connectStatus === 5"
      class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-default text-sm text-muted"
    >
      <span role="status">{{ t("SvncError.Cancelled") }}</span>
      <UButton icon="i-lucide-rotate-ccw" @click="emit('reconnect')">
        {{ t("WorkspacePane.Reconnect") }}
      </UButton>
    </div>
    <slot name="footer" :session="standaloneSession" />
  </div>
</template>

<style scoped>
.svnc-confirmation {
  min-height: 100%;
  background: var(--app-surface-canvas);
}
.svnc-confirmation :deep(.screen-lock-form-card) {
  background: var(--app-surface-card);
  border-color: var(--app-border-card);
}
</style>

<style src="~/assets/css/screen-lock.css" />
