import type { FileTransferEndpoint } from "@jumpserver/connectors-core";
import type { Ref } from "vue";
import type {
  SftpDataMessage,
  SftpFileEntry,
  SftpFileOperations,
  SftpIncomingMessage,
  SftpSocketFailure
} from "./protocol";
import type { SftpSocketClient } from "./useSftpSocket";

import { computed, ref } from "vue";
import { finalizeFileTransferChecksum } from "#koko/utils/file-transfer/checksum";
import { copyTransferChunks } from "#koko/utils/file-transfer/copy";
import { sha256Hex } from "#koko/utils/file-transfer/sha256";
import { safeLocalDownloadName } from "./file-manager/selectors";
import { readBrowserChunk } from "./file-manager/useBrowserUploadTransferEndpoint";
import { createSftpMessageId, joinSftpPath, sftpBinaryPayloadMax } from "./core/codec";
import { rejectPendingRequests } from "./core/pending";
import { createSerialTaskQueue } from "./core/queues";
import {
  classifySftpWireError,
  SFTP_CONNECTION_LOST_ERROR,
  SFTP_FILE_CONFLICT_ERROR,
  SFTP_OPERATION_UNSUPPORTED_ERROR,
  SFTP_PATH_NOT_FOUND_ERROR,
  SFTP_PERMISSION_DENIED_ERROR,
  SFTP_REQUEST_TIMEOUT_ERROR,
  SftpCommand,
  SftpMessageType
} from "./protocol";

interface PendingList {
  background: boolean;
  requestedPath: string;
  resolve: (entries: SftpFileEntry[]) => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

interface PendingDownload {
  parts: Uint8Array[];
  saveAs: boolean;
  received?: number;
  onProgress?: (receivedBytes: number) => void;
  /** Streams chunks out instead of buffering; `writes` keeps them ordered. */
  write?: (chunk: Uint8Array) => Promise<void>;
  writes?: Promise<void>;
  resolve: (blob: Blob, name: string) => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

interface PendingMutation {
  resolve: () => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

interface PendingSave {
  resolve: (entry: SftpFileEntry) => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

export class SftpFileConflictError extends Error {
  constructor() {
    super(SFTP_FILE_CONFLICT_ERROR);
    this.name = "SftpFileConflictError";
  }
}

export class SftpPathNotFoundError extends Error {
  constructor() {
    super(SFTP_PATH_NOT_FOUND_ERROR);
    this.name = "SftpPathNotFoundError";
  }
}

export class SftpPermissionDeniedError extends Error {
  constructor() {
    super(SFTP_PERMISSION_DENIED_ERROR);
    this.name = "SftpPermissionDeniedError";
  }
}

function errorFromSftpMessage(message: { error_code?: string; err?: string }) {
  switch (classifySftpWireError(message)) {
    case "permission_denied":
      return new SftpPermissionDeniedError();
    case "path_not_found":
      return new SftpPathNotFoundError();
    case "conflict":
      return new SftpFileConflictError();
    case "unsupported":
      return new Error(SFTP_OPERATION_UNSUPPORTED_ERROR);
    case "connection_lost":
      return new Error(SFTP_CONNECTION_LOST_ERROR);
    default:
      return message.err ? new Error(message.err) : null;
  }
}

export interface SftpUploadTask {
  id: string;
  name: string;
  progress: number;
  status: "queued" | "uploading";
}

const requestTimeoutMs = 30_000;
const downloadIdleTimeoutMs = 120_000;
const saveRequestTimeoutMs = 120_000;
const transferCommands = new Set<SftpCommand>([
  SftpCommand.TransferPrepare,
  SftpCommand.TransferRead,
  SftpCommand.TransferWrite,
  SftpCommand.TransferStatus,
  SftpCommand.TransferCommit,
  SftpCommand.TransferCancel
]);

export function useSftpOperations(
  currentPath: Ref<string>,
  socket: SftpSocketClient,
  transfer: FileTransferEndpoint,
  pickDownload?: (name: string) => Promise<FileSystemFileHandle | undefined>
) {
  const uploadTasks = ref<SftpUploadTask[]>([]);

  function patchUploadTask(id: string, patch: Partial<SftpUploadTask>) {
    uploadTasks.value = uploadTasks.value.map((task) => (task.id === id ? { ...task, ...patch } : task));
  }

  const uploadProgress = computed(() => {
    const active = uploadTasks.value.find((task) => task.status === "uploading") || uploadTasks.value[0];
    return active?.progress || 0;
  });
  const currentUploadName = computed(() => {
    const active = uploadTasks.value.find((task) => task.status === "uploading") || uploadTasks.value[0];
    return active?.name || "";
  });
  const queuedUploadCount = computed(() => uploadTasks.value.filter((task) => task.status === "queued").length);

  const pendingLists = new Map<string, PendingList>();
  const pendingDownloads = new Map<string, PendingDownload>();
  const pendingMutations = new Map<string, PendingMutation>();
  const pendingSaves = new Map<string, PendingSave>();
  const listListeners = new Set<
    (result: { entries: SftpFileEntry[]; currentPath?: string; background: boolean }) => void
  >();
  const errorListeners = new Set<(error: Error) => void>();

  const navigationQueue = createSerialTaskQueue();
  const mutationQueue = createSerialTaskQueue();
  const uploadQueue = createSerialTaskQueue();

  const emitError = (error: Error) => {
    for (const listener of errorListeners) listener(error);
  };

  function armDownloadTimeout(id: string, pending: PendingDownload) {
    clearTimeout(pending.timeout);
    pending.timeout = setTimeout(() => {
      if (pendingDownloads.get(id) !== pending) return;
      pendingDownloads.delete(id);
      pending.reject(new Error(SFTP_REQUEST_TIMEOUT_ERROR));
    }, downloadIdleTimeoutMs);
  }

  function rejectPending(message: string) {
    const error = new Error(message);
    rejectPendingRequests(pendingLists.values(), error);
    rejectPendingRequests(pendingDownloads.values(), error);
    rejectPendingRequests(pendingMutations.values(), error);
    rejectPendingRequests(pendingSaves.values(), error);
    pendingLists.clear();
    pendingDownloads.clear();
    pendingMutations.clear();
    pendingSaves.clear();
    uploadTasks.value = [];
  }

  function send(command: SftpCommand, data: Record<string, unknown>, id: string, raw?: Uint8Array) {
    socket.send({ id, type: SftpMessageType.Data, cmd: command, data: JSON.stringify(data), raw });
  }

  function handleList(message: SftpDataMessage) {
    const pending = pendingLists.get(message.id);
    if (!pending) return;
    pendingLists.delete(message.id);
    clearTimeout(pending.timeout);
    const listError = errorFromSftpMessage(message);
    if (listError) {
      pending.reject(listError);
      return;
    }
    try {
      const entries = JSON.parse(message.data || "[]") as SftpFileEntry[];
      pending.resolve(entries);
      for (const listener of listListeners) {
        listener({
          entries,
          currentPath: message.current_path || pending.requestedPath,
          background: pending.background
        });
      }
    } catch (cause) {
      pending.reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  }

  function handleDownload(message: SftpDataMessage) {
    const pending = pendingDownloads.get(message.id);
    if (!pending) return;
    pendingDownloads.delete(message.id);
    clearTimeout(pending.timeout);
    const downloadError = errorFromSftpMessage(message);
    if (downloadError) {
      pending.reject(downloadError);
      return;
    }
    if (pending.write) {
      // Resolve only after every chunk reached the sink.
      (pending.writes || Promise.resolve()).then(
        () => pending.resolve(new Blob(), message.data || ""),
        (cause) => pending.reject(cause instanceof Error ? cause : new Error(String(cause)))
      );
      return;
    }
    const parts = pending.parts.map((part) =>
      part.buffer instanceof ArrayBuffer ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength) : part.slice()
    );
    const blob = new Blob(parts, { type: "application/octet-stream" });
    if (pending.saveAs && message.data) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = message.data;
      link.click();
      URL.revokeObjectURL(link.href);
    }
    pending.resolve(blob, message.data || "");
  }

  function receiveDownloadChunk(id: string, pending: PendingDownload, bytes: Uint8Array) {
    pending.received = (pending.received || 0) + bytes.byteLength;
    pending.onProgress?.(pending.received);
    const write = pending.write;
    if (!write) {
      pending.parts.push(bytes);
      return;
    }
    pending.writes = (pending.writes || Promise.resolve()).then(() => write(bytes));
    pending.writes.catch((cause) => {
      if (pendingDownloads.get(id) !== pending) return;
      pendingDownloads.delete(id);
      clearTimeout(pending.timeout);
      pending.reject(cause instanceof Error ? cause : new Error(String(cause)));
    });
  }

  function handleSave(message: SftpDataMessage) {
    const pending = pendingSaves.get(message.id);
    if (!pending) return;
    pendingSaves.delete(message.id);
    clearTimeout(pending.timeout);
    const saveError = errorFromSftpMessage(message);
    if (saveError) {
      pending.reject(saveError);
      return;
    }
    try {
      pending.resolve(JSON.parse(message.data || "{}") as SftpFileEntry);
    } catch (cause) {
      pending.reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  }

  function handleMutation(message: SftpDataMessage) {
    const pending = pendingMutations.get(message.id);
    if (!pending) return;
    pendingMutations.delete(message.id);
    clearTimeout(pending.timeout);
    const mutationError = errorFromSftpMessage(message);
    if (mutationError) pending.reject(mutationError);
    else pending.resolve();
  }

  function handleMessage(message: SftpIncomingMessage) {
    if (message.type === SftpMessageType.Binary) {
      const pending = pendingDownloads.get(message.id);
      if (pending) {
        receiveDownloadChunk(message.id, pending, message.raw);
        armDownloadTimeout(message.id, pending);
      }
      return;
    }
    if (
      message.type === SftpMessageType.Error ||
      message.type === SftpMessageType.Close ||
      message.type === SftpMessageType.Closed
    ) {
      const error = new Error(message.err || message.type);
      emitError(error);
      rejectPending(error.message);
      return;
    }
    if (message.type !== SftpMessageType.Data) return;
    if (
      message.err &&
      !transferCommands.has(message.cmd) &&
      !pendingLists.has(message.id) &&
      !pendingDownloads.has(message.id) &&
      !pendingMutations.has(message.id) &&
      !pendingSaves.has(message.id)
    ) {
      emitError(new Error(message.err));
    }

    switch (message.cmd) {
      case SftpCommand.List:
        handleList(message);
        break;
      case SftpCommand.Download:
        handleDownload(message);
        break;
      case SftpCommand.Save:
        handleSave(message);
        break;
      case SftpCommand.MakeDirectory:
      case SftpCommand.Rename:
      case SftpCommand.Remove:
        handleMutation(message);
        break;
    }
  }

  socket.onMessage(handleMessage);
  socket.onFailure((failure: SftpSocketFailure) => {
    rejectPending(failure.message);
  });

  const listDirectory = (path: string, options: { background?: boolean; messageId?: string } = {}) => {
    const request = () =>
      new Promise<SftpFileEntry[]>((resolve, reject) => {
        const id = options.messageId || createSftpMessageId();
        const pending: PendingList = {
          background: Boolean(options.background),
          requestedPath: path,
          resolve,
          reject
        };
        pending.timeout = setTimeout(() => {
          if (pendingLists.get(id) !== pending) return;
          pendingLists.delete(id);
          reject(new Error(SFTP_REQUEST_TIMEOUT_ERROR));
        }, requestTimeoutMs);
        pendingLists.set(id, pending);
        try {
          send(SftpCommand.List, { path }, id);
        } catch (cause) {
          pendingLists.delete(id);
          clearTimeout(pending.timeout);
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });

    return options.background ? Promise.resolve().then(request) : navigationQueue.enqueue(request);
  };

  const mutatePath = (
    command: SftpCommand.MakeDirectory | SftpCommand.Rename | SftpCommand.Remove,
    path: string,
    extra = {}
  ) =>
    mutationQueue.enqueue(
      () =>
        new Promise<void>((resolve, reject) => {
          const id = createSftpMessageId();
          const pending: PendingMutation = { resolve, reject };
          pending.timeout = setTimeout(() => {
            if (pendingMutations.get(id) !== pending) return;
            pendingMutations.delete(id);
            reject(new Error(SFTP_REQUEST_TIMEOUT_ERROR));
          }, requestTimeoutMs);
          pendingMutations.set(id, pending);
          try {
            send(command, { path, ...extra }, id);
          } catch (cause) {
            pendingMutations.delete(id);
            clearTimeout(pending.timeout);
            reject(cause instanceof Error ? cause : new Error(String(cause)));
          }
        })
    );

  const requestDownload = (data: Record<string, unknown>, pending: PendingDownload) => {
    const id = createSftpMessageId();
    pendingDownloads.set(id, pending);
    armDownloadTimeout(id, pending);
    try {
      send(SftpCommand.Download, data, id);
    } catch (cause) {
      pendingDownloads.delete(id);
      clearTimeout(pending.timeout);
      pending.reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  };

  const readPath = (path: string, saveAs: boolean, isDir = false) =>
    new Promise<Blob>((resolve, reject) =>
      requestDownload({ path, is_dir: isDir }, { parts: [], saveAs, resolve, reject })
    );

  const downloadPath: SftpFileOperations["downloadPath"] = async (path, isDir) => {
    const handle = !isDir && (await pickDownload?.(safeLocalDownloadName(path.split("/").pop() || "")));
    if (!handle) {
      await readPath(path, true, isDir);
      return;
    }
    const writer = await handle.createWritable();
    try {
      // Pull the next chunk only after the browser has accepted this one.
      const transferId = createSftpMessageId();
      let offset = 0;
      for (;;) {
        const chunk = await transfer.readChunk({ transferId, path, offset, length: sftpBinaryPayloadMax });
        if (
          chunk.offset !== offset ||
          (!chunk.eof && !chunk.data.length) ||
          (await sha256Hex(chunk.data)) !== chunk.sha256
        )
          throw new Error("Invalid SFTP download chunk");
        if (chunk.data.length) await writer.write(chunk.data as Uint8Array<ArrayBuffer>);
        if (chunk.eof) break;
        offset += chunk.data.length;
      }
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => undefined);
      throw error;
    }
  };

  const downloadArchive: SftpFileOperations["downloadArchive"] = (paths, options = {}) =>
    new Promise<string>((resolve, reject) =>
      requestDownload(
        { paths },
        { parts: [], saveAs: !options.write, ...options, resolve: (_blob, name) => resolve(name), reject }
      )
    );

  const uploadFile = (file: File, targetPath = joinSftpPath(currentPath.value, file.name)) => {
    const id = createSftpMessageId().replaceAll(".", "-");
    uploadTasks.value = [...uploadTasks.value, { id, name: file.name, progress: 0, status: "queued" }];
    return uploadQueue.enqueue(async () => {
      const request = { transferId: id, targetPath, conflictPolicy: "session" as const };
      let discard = false;
      try {
        patchUploadTask(id, { status: "uploading" });
        const prepared = await transfer.prepareTransfer({ ...request, size: file.size, fileName: file.name });
        if (prepared.state !== "ready" || prepared.committedBytes !== 0 || prepared.totalBytes !== file.size) {
          throw new Error("Invalid IDE upload stage");
        }
        discard = true;
        const state = await copyTransferChunks({
          source: {
            isAvailable: () => true,
            localChunkChecksums: true,
            readChunk: ({ offset, length }) => readBrowserChunk(file, offset, length)
          },
          destination: transfer,
          transferId: id,
          targetPath,
          sourcePath: file.name,
          size: file.size,
          acknowledged: (bytes) => patchUploadTask(id, { progress: Math.round((bytes / file.size) * 100) })
        });
        await transfer.commitTransfer({
          ...request,
          totalBytes: file.size,
          sha256: finalizeFileTransferChecksum(state)
        });
      } catch (error) {
        await transfer.cancelTransfer({ transferId: id, targetPath, discard }).catch(() => undefined);
        throw error;
      } finally {
        uploadTasks.value = uploadTasks.value.filter((item) => item.id !== id);
      }
    });
  };

  const saveFile = (path: string, bytes: Uint8Array, options: { expectedVersion?: string; force?: boolean } = {}) =>
    uploadQueue.enqueue(
      () =>
        new Promise<SftpFileEntry>((resolve, reject) => {
          const id = createSftpMessageId();
          const pending: PendingSave = { resolve, reject };
          pending.timeout = setTimeout(() => {
            if (pendingSaves.get(id) !== pending) return;
            pendingSaves.delete(id);
            reject(new Error(SFTP_REQUEST_TIMEOUT_ERROR));
          }, saveRequestTimeoutMs);
          pendingSaves.set(id, pending);
          try {
            send(
              SftpCommand.Save,
              {
                path,
                size: bytes.byteLength,
                expected_version: options.expectedVersion,
                force: Boolean(options.force)
              },
              id,
              bytes
            );
          } catch (cause) {
            pendingSaves.delete(id);
            clearTimeout(pending.timeout);
            reject(cause instanceof Error ? cause : new Error(String(cause)));
          }
        })
    );

  const operations: SftpFileOperations = {
    listDirectory,
    createDirectory: (name) => mutatePath(SftpCommand.MakeDirectory, joinSftpPath(currentPath.value, name)),
    createDirectoryAt: (path) => mutatePath(SftpCommand.MakeDirectory, path),
    createFileAt: (path) => saveFile(path, new Uint8Array(), { expectedVersion: "absent" }).then(() => undefined),
    renameEntry: (entry, name) =>
      mutatePath(SftpCommand.Rename, joinSftpPath(currentPath.value, entry.name), { new_name: name }),
    renamePath: (path, name) => mutatePath(SftpCommand.Rename, path, { new_name: name }),
    removeEntry: (entry) => mutatePath(SftpCommand.Remove, joinSftpPath(currentPath.value, entry.name)),
    removePath: (path) => mutatePath(SftpCommand.Remove, path),
    downloadEntry: (entry) => downloadPath(joinSftpPath(currentPath.value, entry.name), entry.is_dir),
    downloadPath,
    downloadArchive,
    readFile: (entry, targetPath) => readPath(targetPath || joinSftpPath(currentPath.value, entry.name), false),
    uploadFile,
    uploadBlob: async (fileName, blob, targetPath) => {
      const file =
        blob instanceof File ? blob : new File([blob], fileName, { type: blob.type || "application/octet-stream" });

      await uploadFile(file, targetPath || joinSftpPath(currentPath.value, fileName));
    },
    saveFile
  };

  function onList(listener: (result: { entries: SftpFileEntry[]; currentPath?: string; background: boolean }) => void) {
    listListeners.add(listener);
    return () => listListeners.delete(listener);
  }

  function onError(listener: (error: Error) => void) {
    errorListeners.add(listener);
    return () => errorListeners.delete(listener);
  }

  return {
    operations,
    uploadTasks,
    uploadProgress,
    currentUploadName,
    queuedUploadCount,
    onError,
    onList,
    rejectPending
  };
}
