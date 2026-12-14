<script lang="ts" setup>
import type { GuacamoleFile } from "@/lion/hooks/useGuacamoleClient";
import type { LionUploadCustomRequestOptions, LionUploadFileInfo } from "@/lion/types/upload";
import type { GuacamoleConnectionErrorDetails } from "@/lion/utils/status";
import type { ConnectorSessionContext } from "~/shared/connectors/types/session";
import { connectorSessionKey } from "@jumpserver/connectors-core";
import { useDebounceFn } from "@vueuse/core";
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSftpTransferUi } from "#koko/composables/sftp/useSftpTransferUi";
import Osk from "@/lion/components/Osk.vue";
import { useGuacamoleClient } from "@/lion/hooks/useGuacamoleClient";
import { createLionConnectTicket } from "@/lion/hooks/useLionConnectTicket";
import { useLionEndpoint } from "@/lion/hooks/useLionEndpoint";
import { LUNA_MESSAGE_TYPE } from "@/lion/types/postmessage.type";
import { withLionWsUrl } from "@/lion/utils/base";
import { getCurrentConnectParams } from "@/lion/utils/common";
import { resolveKeyboardLayout } from "@/lion/utils/keyboard";
import { lunaCommunicator } from "@/lion/utils/lunaBus";
import { getUploadErrorMessage } from "@/lion/utils/status";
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
  disconnected: [message: string, details?: GuacamoleConnectionErrorDetails, dismissible?: boolean];
}>();

const { activePaneId, setActivePane, tabs } = useWorkspaceTabs();
const isInputActive = () => !props.tabId || activePaneId.value === props.tabId;
const activateInputPane = () => {
  if (props.tabId) setActivePane(props.tabId);
};

const toast = useToast();
const { addErrorToast } = useErrorToast();
const { t } = useI18n();
const { signalQueued } = useSftpTransferUi();
const containerRef = shallowRef<HTMLElement | null>(null);
const displayRef = shallowRef<HTMLElement | null>(null);
const sessionContext = inject(connectorSessionKey, ref<ConnectorSessionContext | null>(null));
const endpointUrl = useLionEndpoint(() => unref(sessionContext)?.endpointUrl);
const activeToken = ref("");
const activeTicket = ref("");
let ticketCreatedAt = 0;
let ticketRefreshPromise: Promise<string> | null = null;

const {
  guaDisplay,
  connectToGuacamole,
  connectStatus,
  disconnected,
  connectionError,
  connectionErrorDetails,
  connectStatusLabel,
  onlineUsersMap,
  disconnectGuaclient,
  sendTextToRemote,
  sendKeyEvent,
  uploadFile,
  clientFileReceived,
  resizeGuaScale,
  sendGuaSize,
  scale,
  handleFolderOpen,
  driverName,
  loading,
  registerMouseAndKeyboardHandler,
  sessionObject,
  currentFolder,
  currentFolderFiles,
  hasClipboardPermission,
  debouncedSendClipboardToRemote,
  directoryState,
  currentGuacFsObject,
  enableShare,
  action_permission,
  remoteClipboardText,
  clipboardPasteTextLimit,
  sendInputActive
} = useGuacamoleClient(t, endpointUrl, () => ({ ticket: activeTicket.value, token: activeToken.value }));

const autoFit = ref<boolean>(true);

const resolveVisibleContainerSize = () => {
  const rect = containerRef.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  return {
    width: Math.max(Math.floor(rect.width), 640),
    height: Math.max(Math.floor(rect.height), 480)
  };
};

let remoteWidth = 0;
let remoteHeight = 0;

const debouncedResize = useDebounceFn(() => {
  const size = resolveVisibleContainerSize();
  if (!size) return;

  const { width, height } = size;
  resizeGuaScale(width, height);
  if (!autoFit.value || (width === remoteWidth && height === remoteHeight)) return;
  sendGuaSize(width, height);
  remoteWidth = width;
  remoteHeight = height;
}, 300);

let resizeObserver: ResizeObserver | null = null;

interface UploadItem {
  uploadOptions: LionUploadCustomRequestOptions;
  folder: GuacamoleFile;
}

const uploadingFiles = ref<Array<UploadItem>>([]);
const isUploading = ref(false);
const pane = tabs.value.flatMap((tab) => tab.panes).find((item) => item.id === props.tabId);
const displayUploadingFiles = useLionUploadHistory(pane);
const showOsk = ref<boolean>(false);
const clipboardDraft = ref("");
const showRemoteClipboard = ref(false);
let uploadSequence = 0;

const createUploadId = () => {
  uploadSequence += 1;
  return globalThis.crypto?.randomUUID?.() || `lion-drop-${Date.now()}-${uploadSequence}`;
};

const user = useUserInfoStore();
const { keyboardLayout: localKeyboardLayout, hydrationPromise } = useSettingManager();

async function getKeyboardLayout() {
  await hydrationPromise.value;
  if (user.loggedIn) {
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
const shouldEnableScroll = ref(false);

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
      const msg = getUploadErrorMessage(error, t);
      uploadOptions.file.error = msg;
      addErrorToast({ title: msg });
    }
  }
  isUploading.value = false;
}

const fileDrop = (event: DragEvent) => {
  event.stopPropagation();
  event.preventDefault();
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
  const initialSize = resolveVisibleContainerSize();
  const width = initialSize?.width || Math.max(window.innerWidth, 640);
  const height = initialSize?.height || Math.max(window.innerHeight, 480);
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

  if (containerRef.value) {
    resizeObserver = new ResizeObserver(() => debouncedResize());
    resizeObserver.observe(containerRef.value);
    debouncedResize();
  }

  displayEl.addEventListener("dragenter", preventDefault, false);
  displayEl.addEventListener("dragover", preventDefault, false);
  displayEl.addEventListener("drop", fileDrop, false);
  displayEl.addEventListener("contextmenu", preventDefault, false);

  registerMouseAndKeyboardHandler(isInputActive);
  window.addEventListener("focus", debouncedSendClipboardToRemote);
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
  window.removeEventListener("focus", debouncedSendClipboardToRemote);
});

const handleScreenKeyboard = (name: "keydown" | "keyup", keysym: number) => {
  if (name === "keydown") sendKeyEvent(1, keysym);
  else if (name === "keyup") sendKeyEvent(0, keysym);
};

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

const fitPercentage = computed(() => Math.floor(scale.value * 100));

watch([connectStatus, connectionError], ([status]) => {
  if (status === 3) emit("connected");
  else if (status === 5 && !disposed) {
    emit("disconnected", connectionError.value || t("GuacamoleErrDisconnected"), connectionErrorDetails.value, true);
  }
});

watch(
  autoFit,
  () => {
    if (autoFit.value) debouncedResize();
  },
  { immediate: true }
);

const handleCombineKeys = (keys: string[]) => {
  const keysyms = keys.map(Number);
  keysyms.forEach((keysym) => sendKeyEvent(1, keysym));
  setTimeout(() => keysyms.forEach((keysym) => sendKeyEvent(0, keysym)), 100);
};

const scaleGuaDisplay = (value: number) => {
  if (value <= 0 || !guaDisplay.value) return;
  const newScale = value / 100;
  if (newScale > scale.value) shouldEnableScroll.value = true;
  else if (newScale <= 1) shouldEnableScroll.value = false;
  guaDisplay.value.scale(newScale);
  scale.value = newScale;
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

const controller = {
  actionPermission: action_permission,
  disconnected,
  autoFit,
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
  virtualKeyboardOpen: showOsk,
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
  setScalePercentage: (value: number) => {
    autoFit.value = false;
    scaleGuaDisplay(value);
  },
  uploadFile: handleUploadFile
};

watch(
  () => props.tabId,
  (tabId, _previous, onCleanup) => {
    onCleanup(registerLionWorkspaceSession(tabId || createUploadId(), controller));
  },
  { immediate: true }
);
</script>

<template>
  <div ref="containerRef" class="relative flex h-full w-full min-h-0 flex-col">
    <div v-if="loading" class="absolute inset-0 z-10 flex items-center justify-center bg-default/80">
      <div class="flex flex-col items-center gap-2 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" />
        <span>{{ connectStatusLabel }}</span>
      </div>
    </div>

    <div
      ref="displayRef"
      class="relative flex h-full w-full min-h-0 justify-center"
      :class="[shouldEnableScroll ? 'overflow-auto' : 'overflow-hidden']"
      @pointerdown.capture="activateInputPane"
    />

    <Osk v-if="showOsk" :keyboard="keyboardLayout" @keyboard-change="handleScreenKeyboard" />
  </div>
</template>
