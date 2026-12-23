<script setup lang="ts">
import type {
  ConnectorSessionContext,
  FileTransferEndpoint,
  FileTransferEndpointRef
} from "@jumpserver/connectors-core";
import type { SftpFileSortColumn } from "#koko/composables/sftp/file-manager/filePresentation";
import type { BrowserUploadSelection } from "#koko/composables/sftp/file-manager/transfer";
import type {
  SftpTransferDropPayload,
  SftpTransferSourcePayload
} from "#koko/composables/sftp/file-manager/workspaceTypes";
import type { KokoFileAiContext, KokoFileAiTarget } from "#koko/composables/sftp/useFileAiSessions";
import type { SftpFileEntry } from "#koko/composables/sftp/useSftpFileManager";
import SftpPaneContextMenu from "#koko/components/FileManagement/pane/SftpPaneContextMenu.vue";
import SftpPaneDropOverlay from "#koko/components/FileManagement/pane/SftpPaneDropOverlay.vue";
import SftpPaneFileTable from "#koko/components/FileManagement/pane/SftpPaneFileTable.vue";
import SftpPaneSelectionBar from "#koko/components/FileManagement/pane/SftpPaneSelectionBar.vue";
import SftpPaneTableSkeleton from "#koko/components/FileManagement/pane/SftpPaneTableSkeleton.vue";
import SftpRemotePaneToolbar from "#koko/components/FileManagement/pane/SftpRemotePaneToolbar.vue";
import { sortFileEntries } from "#koko/composables/sftp/file-manager/filePresentation";
import {
  buildTransferSourcePayload,
  collectBrowserUploadSelection,
  hasTransferMimeType,
  isCrossEndpointTransferDrag,
  parseTransferDragPayload,
  transferEntriesFromSelection,
  writeTransferDragData
} from "#koko/composables/sftp/file-manager/transfer";
import { useSftpPaneSelection } from "#koko/composables/sftp/file-manager/useSftpPaneSelection";
import { useSftpRemotePaneActions } from "#koko/composables/sftp/file-manager/useSftpRemotePaneActions";
import { useSftpShowHiddenFiles } from "#koko/composables/sftp/file-manager/useSftpShowHiddenFiles";
import {
  connectKokoFileAiSession,
  createKokoFileAiMessageId,
  disconnectKokoFileAiSession,
  getKokoFileAiSession,
  handleKokoFileAiWireMessage,
  registerKokoFileAiSession,
  releaseKokoFileAiSession,
  setActiveKokoFileAiTarget,
  toKokoFileAiSelectedEntry,
  unregisterKokoFileAiSession,
  updateKokoFileAiContext
} from "#koko/composables/sftp/useFileAiSessions";
import { useSftpFileManager } from "#koko/composables/sftp/useSftpFileManager";
import { KeyboardKey } from "#koko/constants/keyboard";

const props = defineProps<{
  context: ConnectorSessionContext | null;
  title?: string;
  /** Host/asset caption for the unified toolbar. */
  contextLabel?: string;
  /** Session single-pane: show add-remote + tour in the toolbar. */
  showWorkbenchActions?: boolean;
  transferEndpoint?: FileTransferEndpointRef;
  compact?: boolean;
  highlightedNames?: string[];
  focused?: boolean;
  aiTarget?: KokoFileAiTarget;
  canSend?: boolean;
  sendPeerDirection?: "left" | "right";
}>();
const emit = defineEmits<{
  select: [entry: SftpFileEntry | null];
  send: [payload: SftpTransferSourcePayload];
  download: [payload: SftpTransferSourcePayload];
  transferDrop: [payload: SftpTransferDropPayload];
  transferEndpointMounted: [endpoint: FileTransferEndpoint];
  transferEndpointConnected: [];
  transferEndpointUnmounted: [endpoint: FileTransferEndpointRef];
  connectionChange: [connected: boolean];
  connectionFailure: [message: string, dismissible: boolean];
  focus: [];
  addRemote: [];
  startTour: [];
  browserUpload: [selection: BrowserUploadSelection];
}>();

const { t } = useI18n();
const toast = useToast();
const manager = useSftpFileManager(
  computed(() => props.context),
  props.transferEndpoint
);
const canTransferFiles = computed(() => Boolean(props.transferEndpoint) && !props.compact);
const activeTransferDragSourceId = useState<string | null>("sftp-active-transfer-drag-source", () => null);
const search = ref("");
const sortBy = shallowRef<SftpFileSortColumn>("name");
const sortDirection = shallowRef<"asc" | "desc">("asc");
const contextMenuVisible = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const contextEntry = ref<SftpFileEntry | null>(null);
const { filterHiddenEntries } = useSftpShowHiddenFiles();
const visibleEntries = computed(() => {
  const query = search.value.toLowerCase();
  return sortFileEntries(
    filterHiddenEntries(manager.entries.value).filter((entry) => entry.name.toLowerCase().includes(query)),
    sortBy.value,
    sortDirection.value
  );
});
let transferEndpointReady = false;
const selection = useSftpPaneSelection<SftpFileEntry>({ visibleEntries });
const {
  selectedEntries,
  selectedEntry,
  selectionRevision,
  selectAllState,
  clearSelection,
  updateSelection,
  isSelected,
  moveSelection,
  moveSelectionToBoundary,
  selectEntry,
  toggleEntry,
  toggleAllVisible
} = selection;
const pathSegments = computed(() => manager.currentPath.value.split("/").filter(Boolean));
const transferableEntries = computed(() => transferEntriesFromSelection(selectedEntries.value));
const fallbackAiTargetId = createKokoFileAiMessageId("file-target");
const aiTargetId = computed(() => props.aiTarget?.targetId || props.context?.tabId || fallbackAiTargetId);
const aiOwnerId = computed(() => props.aiTarget?.ownerId || aiTargetId.value);
const aiContext = computed<KokoFileAiContext>(() => ({
  targetId: aiTargetId.value,
  assetId: props.aiTarget?.assetId || "",
  assetName: props.aiTarget?.assetName || props.contextLabel || props.title || "",
  ...(props.aiTarget?.account ? { account: props.aiTarget.account } : {}),
  currentPath: manager.currentPath.value || "/",
  selectedEntries: selectedEntries.value
    .filter((entry) => entry.name !== "..")
    .map((entry) => toKokoFileAiSelectedEntry(manager.currentPath.value, entry)),
  connected: manager.ai.ready.value
}));
const transferDropActive = computed(
  () =>
    canTransferFiles.value &&
    Boolean(props.transferEndpoint?.id) &&
    isCrossEndpointTransferDrag(activeTransferDragSourceId.value, props.transferEndpoint?.id || "")
);
const transferDropBlocked = computed(
  () =>
    canTransferFiles.value &&
    Boolean(props.transferEndpoint?.id) &&
    activeTransferDragSourceId.value === props.transferEndpoint?.id
);

function changeSort(column: SftpFileSortColumn, direction: "asc" | "desc"): void {
  sortBy.value = column;
  sortDirection.value = direction;
  selection.resetSelectionAnchor();
}

function hideContextMenu(): void {
  contextMenuVisible.value = false;
  contextEntry.value = null;
}

function transferSourcePayload(): SftpTransferSourcePayload | null {
  return buildTransferSourcePayload({
    sourceEndpoint: props.transferEndpoint,
    sourcePath: manager.currentPath.value,
    sourceSelectionRevision: selectionRevision.value,
    entries: transferableEntries.value
  });
}

function requestSend(): void {
  if (!canTransferFiles.value) return;
  const payload = transferSourcePayload();
  if (!payload) return;
  hideContextMenu();
  emit("send", payload);
}

function requestDownload(): void {
  const payload = transferSourcePayload();
  if (!payload) return;
  hideContextMenu();
  emit("download", payload);
}

const actions = useSftpRemotePaneActions({
  manager,
  selectedEntries,
  selectedEntry,
  contextEntry,
  canTransferFiles,
  transferableCount: () => transferableEntries.value.length,
  clearSelection,
  updateSelection,
  hideContextMenu,
  requestSend,
  requestDownload,
  sendPeerDirection: () => props.sendPeerDirection,
  translate: (key, params) => String(params ? t(key, params) : t(key))
});
const {
  promptOpen,
  promptName,
  promptTitle,
  promptConfirmLabel,
  promptError,
  promptDisabled,
  alertOpen,
  alertTarget,
  alertTitle,
  alertDescription,
  archive,
  contextMenuItems,
  createFolder,
  createFile,
  requestDelete,
  downloadSelected,
  submitPrompt,
  confirmAlert,
  refreshCurrentDirectory
} = actions;

function navigateToPath(segmentIndex: number): void {
  const path = segmentIndex < 0 ? "/" : `/${pathSegments.value.slice(0, segmentIndex + 1).join("/")}`;
  if (path !== manager.currentPath.value) void manager.loadCurrentDirectory(path);
}

async function goToAbsolutePath(path: string): Promise<void> {
  const normalized = path.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  if (normalized === manager.currentPath.value || (await manager.loadCurrentDirectory(normalized))) return;
  toast.add({ title: manager.error.value, color: "error" });
}

const toolbarRef = ref<{ focusPathEdit?: () => void; focusSearch?: () => void } | null>(null);

function openDirectory(entry: SftpFileEntry): void {
  manager.changeDirectory(entry);
}

function clearTransferredSelection(names: string[], sourcePath: string, revision: number): void {
  selection.clearTransferredSelection(names, sourcePath, revision, manager.currentPath.value);
}

function onDragStart(event: DragEvent, entry: SftpFileEntry): void {
  if (entry.name === ".." || !canTransferFiles.value || !props.transferEndpoint) {
    event.preventDefault();
    return;
  }
  if (!isSelected(entry)) selectEntry(entry);
  const payload = transferSourcePayload();
  if (!payload) return event.preventDefault();
  writeTransferDragData(event, payload, activeTransferDragSourceId);
}

function canAcceptTransferDrag(event: DragEvent): boolean {
  return Boolean(
    canTransferFiles.value &&
    props.transferEndpoint?.id &&
    isCrossEndpointTransferDrag(activeTransferDragSourceId.value, props.transferEndpoint.id) &&
    hasTransferMimeType(event)
  );
}

function hasNativeFileDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes("Files");
}

function onTransferDragOver(event: DragEvent): void {
  if (hasNativeFileDrag(event) || canAcceptTransferDrag(event)) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }
}

function clearTransferDragState(): void {
  activeTransferDragSourceId.value = null;
}

function emitBrowserUpload(selection: BrowserUploadSelection): void {
  if (selection.items.length) emit("browserUpload", selection);
  if (selection.failures.length) toast.add({ title: t("koko.fileManagement.operationFailed"), color: "warning" });
}

async function onUpload(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  emitBrowserUpload(await collectBrowserUploadSelection(files));
}

async function onTransferDrop(event: DragEvent): Promise<void> {
  const files = event.dataTransfer?.files;
  const items = event.dataTransfer?.items;
  if (files?.length || Array.from(items || []).some((item) => item.kind === "file")) {
    event.preventDefault();
    emitBrowserUpload(await collectBrowserUploadSelection(files || [], items));
    return;
  }
  const payload = parseTransferDragPayload(event, props.transferEndpoint?.id);
  clearTransferDragState();
  if (!payload) return;
  event.preventDefault();
  emit("transferDrop", { ...payload, destinationPath: manager.currentPath.value });
}

function openContextMenu(entry: SftpFileEntry, event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  if (entry.name === "..") return;
  if (!isSelected(entry)) updateSelection([entry]);
  contextEntry.value = entry;
  contextMenuPosition.value = { x: event.clientX, y: event.clientY };
  contextMenuVisible.value = true;
}

function onKeydown(event: KeyboardEvent): void {
  if (
    !props.focused ||
    props.compact ||
    (event.target as HTMLElement | null)?.closest("input, textarea, [contenteditable='true']")
  )
    return;
  if (event.key.toLowerCase() === KeyboardKey.A && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    return toggleAllVisible(true);
  }
  if (event.key.toLowerCase() === KeyboardKey.L && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    return toolbarRef.value?.focusPathEdit?.();
  }
  if (event.key.toLowerCase() === KeyboardKey.F && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    return toolbarRef.value?.focusSearch?.();
  }
  if (event.key === KeyboardKey.ArrowUp || event.key === KeyboardKey.ArrowDown) {
    event.preventDefault();
    return moveSelection(event.key === KeyboardKey.ArrowUp ? -1 : 1, event.shiftKey);
  }
  if (event.key === KeyboardKey.Home || event.key === KeyboardKey.End) {
    event.preventDefault();
    return moveSelectionToBoundary(event.key === KeyboardKey.Home ? "start" : "end", event.shiftKey);
  }
  if (event.key === KeyboardKey.Escape) {
    clearSelection();
    return hideContextMenu();
  }
  if (event.key === KeyboardKey.F5 || (event.key.toLowerCase() === KeyboardKey.R && (event.metaKey || event.ctrlKey))) {
    event.preventDefault();
    return void manager.loadCurrentDirectory();
  }
  if ((event.key === KeyboardKey.Delete || event.key === KeyboardKey.Backspace) && selectedEntries.value.length) {
    event.preventDefault();
    return requestDelete();
  }
  if (event.key === KeyboardKey.Enter && selectedEntry.value?.is_dir) {
    event.preventDefault();
    void manager.changeDirectory(selectedEntry.value);
  }
}

function focusPane(): void {
  if (props.context) setActiveKokoFileAiTarget(aiTargetId.value, aiOwnerId.value);
  emit("focus");
}

let registeredAiTargetId = "";
let registeredAiSocket: WebSocket | null = null;

function unregisterAiTarget(defer = false): void {
  if (!registeredAiTargetId) return;
  if (defer) releaseKokoFileAiSession(registeredAiTargetId, registeredAiSocket);
  else unregisterKokoFileAiSession(registeredAiTargetId, registeredAiSocket);
  registeredAiTargetId = "";
  registeredAiSocket = null;
}

const stopAiMessageListener = manager.ai.onMessage((message) => {
  if (!registeredAiTargetId || !registeredAiSocket || manager.ai.socket.value !== registeredAiSocket) return;
  handleKokoFileAiWireMessage(registeredAiTargetId, message);
});
watch(
  () => getKokoFileAiSession(aiTargetId.value)?.mutationEpoch || 0,
  (epoch, previous) => {
    if (!epoch || epoch === previous) return;
    if (aiTargetId.value !== registeredAiTargetId) return;
    clearSelection();
    void manager.loadCurrentDirectory(manager.currentPath.value, undefined, false);
  }
);

watch(
  [aiTargetId, manager.ai.socket, () => props.context],
  ([targetId, socket, context]) => {
    if (!context || (registeredAiTargetId && registeredAiTargetId !== targetId)) unregisterAiTarget();
    if (!context) return;
    if (!socket) {
      if (registeredAiTargetId) disconnectKokoFileAiSession(registeredAiTargetId, registeredAiSocket);
      return;
    }
    registerKokoFileAiSession(targetId, socket, aiContext.value);
    registeredAiTargetId = targetId;
    registeredAiSocket = socket;
  },
  { immediate: true }
);
watch(
  [aiTargetId, manager.ai.socket, manager.ai.ready],
  ([targetId, socket, ready]) => {
    if (!socket) return;
    if (ready) connectKokoFileAiSession(targetId, socket);
    else disconnectKokoFileAiSession(targetId, socket);
  },
  { immediate: true }
);
watch(aiContext, (context) => updateKokoFileAiContext(context.targetId, context), { immediate: true });
watch(selectedEntry, (entry) => emit("select", entry));
watch(manager.currentPath, () => {
  hideContextMenu();
  clearSelection();
});
watch(manager.ready, (ready) => emit("connectionChange", Boolean(ready)), { immediate: true });
watch(manager.fatalError, (fatalError) => {
  if (fatalError) {
    emit("connectionFailure", manager.error.value || t("koko.fileManagement.expired"), manager.hasConnected.value);
  }
});
watch([manager.connected, manager.loading, manager.fatalError], ([connected, loading, fatalError]) => {
  if (!connected || fatalError) {
    transferEndpointReady = false;
    return;
  }
  if (loading || transferEndpointReady || !manager.transferEndpoint) return;
  transferEndpointReady = true;
  emit("transferEndpointConnected");
});
onMounted(() => {
  if (manager.transferEndpoint) emit("transferEndpointMounted", manager.transferEndpoint);
  document.addEventListener("dragend", clearTransferDragState);
  document.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  emit("connectionChange", false);
  stopAiMessageListener();
  unregisterAiTarget(true);
  document.removeEventListener("dragend", clearTransferDragState);
  document.removeEventListener("keydown", onKeydown);
  if (props.transferEndpoint) emit("transferEndpointUnmounted", props.transferEndpoint);
});

defineExpose({
  manager,
  selectedEntry,
  selectedEntries,
  clearSelection,
  clearTransferredSelection,
  transferSourcePayload,
  focusPane,
  refresh: refreshCurrentDirectory
});
</script>

<template>
  <div
    v-if="manager.fatalError.value"
    class="grid h-full place-items-center bg-(--app-main-bg) p-4 text-sm text-(--app-muted)"
  >
    <div class="flex flex-col items-center gap-2 text-center">
      <UIcon name="i-lucide-circle-alert" class="size-6" />
      <p>{{ manager.error.value }}</p>
    </div>
  </div>
  <div
    v-else
    class="sftp-file-management relative flex h-full min-h-0 flex-col bg-(--app-main-bg) text-(--app-fg) outline-none"
    :class="{ 'sftp-file-management--compact': compact }"
    tabindex="0"
    @mousedown="focusPane"
    @dragenter="onTransferDragOver"
    @dragover="onTransferDragOver"
    @drop="onTransferDrop"
  >
    <SftpRemotePaneToolbar
      ref="toolbarRef"
      v-model:search="search"
      :manager="manager"
      :title="title"
      :context-label="contextLabel"
      :show-workbench-actions="showWorkbenchActions && !compact"
      :path-segments="pathSegments"
      @navigate="navigateToPath"
      @go-to-path="goToAbsolutePath"
      @create-folder="createFolder"
      @create-file="createFile"
      @upload="onUpload"
      @add-remote="emit('addRemote')"
      @start-tour="emit('startTour')"
    />
    <SftpPaneTableSkeleton
      v-if="manager.loading.value && !manager.entries.value.length"
      class="min-h-0 flex-1"
      :compact="compact"
    />
    <div v-else class="relative flex min-h-0 flex-1 flex-col bg-(--app-main-bg)">
      <div
        v-if="manager.loading.value && manager.entries.value.length"
        class="sftp-file-table__refresh-bar"
        aria-hidden="true"
      />
      <SftpPaneFileTable
        class="min-h-0 flex-1"
        :entries="visibleEntries"
        :sort-by="sortBy"
        :sort-direction="sortDirection"
        :selected-names="selectedEntries.map((entry) => entry.name)"
        :highlighted-names="highlightedNames"
        :select-all-state="selectAllState"
        :draggable="canTransferFiles"
        :compact="compact"
        :list-key="manager.currentPath.value"
        :refreshing="manager.loading.value && manager.entries.value.length > 0"
        show-status-bar
        @sort="changeSort"
        @select="selectEntry"
        @toggle="toggleEntry"
        @toggle-all="toggleAllVisible"
        @open="openDirectory"
        @context="openContextMenu"
        @drag-start="onDragStart"
      >
        <template #status>
          <SftpPaneSelectionBar
            :selected-count="selectedEntries.length"
            :transferable-count="transferableEntries.length"
            :can-send="canTransferFiles && canSend"
            :can-download="
              Boolean(transferableEntries.length || (selectedEntries.length === 1 && selectedEntry?.is_dir))
            "
            :send-peer-direction="sendPeerDirection"
            @send="requestSend"
            @download="downloadSelected"
            @remove="requestDelete()"
            @clear="clearSelection"
          />
        </template>
      </SftpPaneFileTable>
    </div>
    <SftpPaneDropOverlay
      :active="transferDropActive"
      :blocked="transferDropBlocked"
      icon="i-lucide-send"
      :endpoint-label="transferEndpoint?.label || ''"
      :path="manager.currentPath.value"
      release-hint
    />
    <SftpPaneContextMenu
      :open="contextMenuVisible"
      :items="contextMenuItems"
      :position="contextMenuPosition"
      @update-open="(open) => (open ? (contextMenuVisible = true) : hideContextMenu())"
    />
    <ModalPromptDialog
      v-model:open="promptOpen"
      v-model="promptName"
      :title="promptTitle"
      :error="promptError"
      :confirm-label="promptConfirmLabel"
      :disabled="promptDisabled"
      @confirm="submitPrompt"
    />
    <ModalAlertDialog
      v-model:open="alertOpen"
      :title="alertTitle"
      :description="alertDescription"
      :confirm-label="alertTitle"
      :confirm-color="alertTarget?.kind === 'delete' ? 'error' : 'primary'"
      @confirm="confirmAlert"
    >
      <template v-if="alertTarget?.kind === 'archive' && archive.desktop" #body>
        <div class="flex flex-col gap-3 text-sm">
          <UFormField :label="t('koko.fileManagement.archiveDestination')">
            <div class="flex min-w-0 items-center gap-2">
              <UInput :model-value="archive.destination.value" readonly class="min-w-0 flex-1" size="sm" />
              <UButton
                icon="i-lucide-folder-open"
                color="neutral"
                variant="outline"
                size="sm"
                :label="t('koko.localFile.chooseFolder')"
                @click="archive.chooseDestination"
              />
            </div>
          </UFormField>
          <UCheckbox
            v-model="archive.extract.value"
            :label="t('koko.fileManagement.archiveExtract')"
            @update:model-value="archive.conflicts.value = []"
          />
          <p v-if="archive.conflicts.value.length" class="break-all text-error">
            {{ t("koko.fileManagement.archiveConflict", { names: archive.conflicts.value.join(", ") }) }}
          </p>
        </div>
      </template>
    </ModalAlertDialog>
  </div>
</template>
