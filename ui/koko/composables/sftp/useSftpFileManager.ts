import type { ConnectorSessionContext, FileTransferEndpointRef } from "@jumpserver/connectors-core";
import type { Ref } from "vue";
import type { SftpCapabilities, SftpFileEntry, SftpIncomingMessage } from "./protocol";

import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import { useKokoHostAdapter } from "#koko/host";
import { pickBrowserDownload } from "./file-manager/useBrowserDownloadTransferEndpoint";
import { isSftpDirectoryAffectedByTransfer } from "./file-manager/selectors";
import {
  isSftpDisconnectCause,
  parseSftpCapabilities,
  SftpMessageType,
  sftpOperationErrorMessage,
  SftpSocketFailureCode
} from "./protocol";
import { useSftpOperations } from "./useSftpOperations";
import { useSftpRetry } from "./useSftpRetry";
import { useSftpSocket } from "./useSftpSocket";
import { useSftpTransferEndpoint } from "./useSftpTransferEndpoint";

export type { SftpFileEntry } from "./protocol";

const entryNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base"
});

export function sortSftpEntries(items: SftpFileEntry[]) {
  return [...items]
    .filter((entry) => entry.name !== "..")
    .sort((left, right) => {
      if (left.is_dir !== right.is_dir) return left.is_dir ? -1 : 1;
      return entryNameCollator.compare(left.name, right.name);
    });
}

function errorMessage(code: SftpSocketFailureCode, t: (key: string) => string) {
  switch (code) {
    case SftpSocketFailureCode.ConnectionFailed:
      return t("koko.fileManagement.connectionFailed");
    case SftpSocketFailureCode.ConnectionClosed:
      return t("koko.fileManagement.connectionClosed");
    case SftpSocketFailureCode.ConnectionReset:
      return t("koko.fileManagement.connectionReset");
    default:
      return t("koko.fileManagement.sessionExpired");
  }
}

export function createSftpFileAiReadiness(currentPath: Ref<string>, loading: Ref<boolean>) {
  const protocolReady = ref(false);
  const canonicalPathReady = shallowRef(false);
  const ready = computed(() => protocolReady.value && canonicalPathReady.value);

  watch(
    [currentPath, loading],
    ([path, pending]) => {
      if (path && !pending) canonicalPathReady.value = true;
    },
    { immediate: true, flush: "sync" }
  );

  function handleMessage(message: SftpIncomingMessage) {
    if (message.type === SftpMessageType.Connect) {
      protocolReady.value = true;
      return;
    }
    if (
      message.type === SftpMessageType.Close ||
      message.type === SftpMessageType.Closed ||
      message.type === SftpMessageType.Error
    ) {
      protocolReady.value = false;
      canonicalPathReady.value = false;
    }
  }

  function reset() {
    protocolReady.value = false;
    canonicalPathReady.value = false;
  }

  return { ready, handleMessage, reset };
}

export function useSftpFileManager(ctx: Ref<ConnectorSessionContext | null>, transferRef?: FileTransferEndpointRef) {
  const { t } = useI18n();

  const error = ref("");
  const fatalError = ref(false);
  const capabilities = shallowRef<SftpCapabilities | null>(null);
  const capabilitiesKnown = ref(false);
  const currentPath = ref("");
  const initialPath = ref("");
  const loading = ref(true);

  const entries = ref<SftpFileEntry[]>([]);
  const activeContext = ref<ConnectorSessionContext | null>(null);
  const navigationHistory = ref<string[]>([]);
  const navigationIndex = ref(-1);
  const canGoBack = computed(() => navigationIndex.value > 0);
  const canGoForward = computed(
    () => navigationIndex.value >= 0 && navigationIndex.value < navigationHistory.value.length - 1
  );
  const canGoHome = computed(() => Boolean(initialPath.value) && currentPath.value !== initialPath.value);

  const socket = useSftpSocket();
  const fileAiReadiness = createSftpFileAiReadiness(currentPath, loading);
  const transfer = useSftpTransferEndpoint(
    socket,
    transferRef ?? { id: "sftp:ide", label: "" },
    async ({ targetPath, targetPaths = [targetPath] }) => {
      const displayedDirectory = currentPath.value.replace(/\/+$/, "") || "/";
      if (!targetPaths.some((path) => isSftpDirectoryAffectedByTransfer(displayedDirectory, path))) return;
      await loadCurrentDirectory(currentPath.value, undefined, false);
    }
  );
  const operationClient = useSftpOperations(
    currentPath,
    socket,
    transfer,
    useKokoHostAdapter().isDesktopRuntime?.() ? undefined : pickBrowserDownload
  );
  const retryClient = useSftpRetry(activeContext, socket, {
    beforeReconnect: () => operationClient.rejectPending(SftpSocketFailureCode.ConnectionReset)
  });

  async function reconnect() {
    error.value = "";
    fatalError.value = false;
    loading.value = true;
    fileAiReadiness.reset();
    capabilities.value = null;
    capabilitiesKnown.value = false;
    try {
      await retryClient.reconnect();
    } catch (cause) {
      error.value = sftpOperationErrorMessage(cause, t);
      fatalError.value = true;
      loading.value = false;
    }
  }

  function setList(items: SftpFileEntry[]) {
    const sortedItems = sortSftpEntries(items);
    const atRoot = !currentPath.value || currentPath.value === "/";
    entries.value = atRoot
      ? sortedItems
      : [{ name: "..", size: "", perm: "", mod_time: "", type: "", is_dir: true }, ...sortedItems];
    loading.value = false;
  }

  function recordNavigation(path: string) {
    if (!path) return;
    if (navigationHistory.value[navigationIndex.value] === path) return;
    navigationHistory.value = [...navigationHistory.value.slice(0, navigationIndex.value + 1), path];
    navigationIndex.value = navigationHistory.value.length - 1;
  }

  async function loadCurrentDirectory(path = currentPath.value, messageId?: string, record = true) {
    loading.value = true;
    error.value = "";
    try {
      await operationClient.operations.listDirectory(path, { messageId });
      if (record) recordNavigation(currentPath.value || path);
      return true;
    } catch (cause) {
      error.value = sftpOperationErrorMessage(cause, t);
      loading.value = false;
      if (isSftpDisconnectCause(cause)) fatalError.value = true;
      return false;
    }
  }

  function changeDirectory(entry: SftpFileEntry) {
    const path =
      entry.name === ".."
        ? currentPath.value.replace(/\/?[^/]+\/?$/, "") || "/"
        : `${currentPath.value.replace(/\/$/, "")}/${entry.name}`;
    void loadCurrentDirectory(path);
  }

  async function goBack() {
    if (!canGoBack.value) return false;
    const index = navigationIndex.value - 1;
    const path = navigationHistory.value[index];
    if (!path || !(await loadCurrentDirectory(path, undefined, false))) return false;
    navigationIndex.value = index;
    return true;
  }

  async function goForward() {
    if (!canGoForward.value) return false;
    const index = navigationIndex.value + 1;
    const path = navigationHistory.value[index];
    if (!path || !(await loadCurrentDirectory(path, undefined, false))) return false;
    navigationIndex.value = index;
    return true;
  }

  function goHome() {
    if (!canGoHome.value) return false;

    return loadCurrentDirectory(initialPath.value);
  }

  const stopListListener = operationClient.onList(({ entries: nextEntries, currentPath: nextPath, background }) => {
    if (background) return;
    if (nextPath !== undefined) {
      currentPath.value = nextPath;
      if (!initialPath.value) initialPath.value = nextPath;
    }

    setList(nextEntries);
  });

  const stopErrorListener = operationClient.onError((cause) => {
    error.value = sftpOperationErrorMessage(cause, t);
    loading.value = false;
  });

  const stopMessageListener = socket.onMessage((message) => {
    fileAiReadiness.handleMessage(message);
    if (message.type === SftpMessageType.Connect) {
      capabilities.value = parseSftpCapabilities(message.data);
      capabilitiesKnown.value = true;
      void loadCurrentDirectory(currentPath.value || "", message.id);
    } else if (
      message.type === SftpMessageType.Close ||
      message.type === SftpMessageType.Closed ||
      message.type === SftpMessageType.Error
    ) {
      const serverError = message.err || message.error_code || message.data;
      error.value = serverError
        ? sftpOperationErrorMessage(serverError, t)
        : errorMessage(SftpSocketFailureCode.ConnectionClosed, t);
      fatalError.value = true;
      capabilities.value = null;
      capabilitiesKnown.value = false;
    }
  });

  const stopFailureListener = socket.onFailure((failure) => {
    const serverError = fatalError.value ? error.value : "";
    fatalError.value = true;
    fileAiReadiness.reset();
    capabilities.value = null;
    capabilitiesKnown.value = false;
    error.value = serverError || errorMessage(failure.code, t);
    loading.value = false;
  });

  watch(
    ctx,
    (context) => {
      fileAiReadiness.reset();
      capabilities.value = null;
      capabilitiesKnown.value = false;
      operationClient.rejectPending(SftpSocketFailureCode.ConnectionReset);
      activeContext.value = context ? { ...context } : null;
      entries.value = [];
      currentPath.value = "";
      initialPath.value = "";
      navigationHistory.value = [];
      navigationIndex.value = -1;
      error.value = "";
      fatalError.value = false;
      loading.value = Boolean(context);

      if (activeContext.value) socket.connect(activeContext.value);
      else socket.close();
    },
    { immediate: true }
  );

  onUnmounted(() => {
    stopListListener();
    stopErrorListener();
    stopMessageListener();
    stopFailureListener();
  });

  return {
    entries,
    capabilities,
    capabilitiesKnown,
    currentPath,
    loading,
    error,
    fatalError,
    hasConnected: socket.hasConnected,
    connected: computed(() => socket.connected.value && !fatalError.value),
    ready: computed(() => capabilitiesKnown.value && socket.connected.value && !fatalError.value),
    uploadTasks: operationClient.uploadTasks,
    uploadProgress: operationClient.uploadProgress,
    currentUploadName: operationClient.currentUploadName,
    queuedUploadCount: operationClient.queuedUploadCount,
    canGoBack,
    canGoForward,
    canGoHome,
    operations: operationClient.operations,
    ai: {
      socket: socket.socket,
      ready: fileAiReadiness.ready,
      onMessage: socket.onMcp
    },
    transferEndpoint: transferRef ? transfer : null,
    retry: { reconnect },
    loadCurrentDirectory,
    changeDirectory,
    goBack,
    goForward,
    goHome
  };
}
