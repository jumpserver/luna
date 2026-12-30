import type {
  CreateFileTransferTaskInput,
  FileTransferBatch,
  FileTransferEndpoint,
  FileTransferEndpointRef,
  FileTransferStatus,
  FileTransferTask
} from "@jumpserver/connectors-core";
import { FileTransferUnavailableError, getFileTransferEndpoint } from "@jumpserver/connectors-core";
import { defineStore } from "pinia";
import { WEB_DOWNLOAD_ENDPOINT_ID } from "#koko/composables/sftp/file-manager/useBrowserDownloadTransferEndpoint";
import { finalizeFileTransferChecksum, isFileTransferChecksumState } from "#koko/utils/file-transfer/checksum";
import { copyTransferChunks, transferChunkSize } from "#koko/utils/file-transfer/copy";
import { loadFileTransferState, saveFileTransferState } from "#koko/utils/file-transfer/persistence";

const resumableStatuses = new Set<FileTransferStatus>(["queued", "preparing", "transferring", "verifying"]);
const terminalStatuses = new Set<FileTransferStatus>(["completed", "skipped", "failed", "canceled"]);
const conflictError = "target_exists";
const folderConflictError = "folder_exists";
const fileTransferEndpointUnavailableError = "endpoint_unavailable";
const legacyEndpointUnavailableError = new FileTransferUnavailableError().message;

type FolderConflictResolver = (
  batchId: string,
  policy: Exclude<FileTransferTask["conflictPolicy"], "ask">
) => void | Promise<void>;
let folderConflictResolver: FolderConflictResolver | null = null;

export function registerFolderConflictResolver(resolver: FolderConflictResolver) {
  folderConflictResolver = resolver;
  return () => {
    if (folderConflictResolver === resolver) folderConflictResolver = null;
  };
}

function isEndpointUnavailableError(error?: string) {
  return error === fileTransferEndpointUnavailableError || error === legacyEndpointUnavailableError;
}

function taskId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `t${Date.now()}`;
}

export const useFileTransferStore = defineStore("file-transfer", () => {
  const tasks = ref<FileTransferTask[]>([]);
  const batches = ref<FileTransferBatch[]>([]);
  const restored = ref(false);

  const runningEndpoints = new Map<string, Set<FileTransferTask>>();
  const pendingRefreshes = new Map<FileTransferEndpoint, Map<string, string>>();
  const runningTasks = new Map<string, Promise<void>>();

  let persistRequested = false;
  let changes: Map<string, FileTransferTask> | undefined;
  let persisting = false;
  let persistenceWarningShown = false;

  const activeTasks = computed(() => tasks.value.filter((task) => !terminalStatuses.has(task.status)));
  const completedTasks = computed(() => tasks.value.filter((task) => task.status === "completed"));
  const failedTasks = computed(() => tasks.value.filter((task) => task.status === "failed"));
  const conflictTask = computed(
    () => tasks.value.find((task) => task.status === "paused" && task.error === conflictError) || null
  );
  const destinationQueues = computed(() => {
    const queues = new Map<string, FileTransferTask[]>();
    for (const task of activeTasks.value) {
      const queue = queues.get(task.destinationEndpoint.id) || [];
      queue.push(task);
      queues.set(task.destinationEndpoint.id, queue);
    }
    return queues;
  });

  async function flushPersistedState() {
    if (persisting) return;
    persisting = true;
    while (persistRequested) {
      persistRequested = false;
      const pending = changes;
      changes = new Map();
      try {
        await saveFileTransferState({ batches: batches.value, tasks: tasks.value }, pending?.values());
        persistenceWarningShown = false;
      } catch (error) {
        changes = undefined; // The next successful save must include the missed changes.
        if (!persistenceWarningShown) {
          console.warn("Unable to persist file transfer state", error);
          persistenceWarningShown = true;
        }
      }
    }
    persisting = false;
  }

  function schedulePersist(task?: FileTransferTask) {
    if (!import.meta.client) return;
    if (task) changes?.set(task.id, task);
    else changes = undefined;
    if (persistRequested) return;
    persistRequested = true;
    queueMicrotask(() => void flushPersistedState());
  }

  function patchTask(id: string, patch: Partial<FileTransferTask>) {
    const index = tasks.value.findIndex((task) => task.id === id);
    if (index < 0) return;
    const current = tasks.value[index];
    if (!current) return;
    tasks.value[index] = { ...current, ...patch, updatedAt: Date.now() } as FileTransferTask;
    schedulePersist(tasks.value[index]);
  }

  function enqueueBatch(inputs: CreateFileTransferTaskInput[], stage?: (id: string) => void) {
    const now = Date.now();
    const batchId = inputs[0]?.batchId || taskId();
    const nextTasks = inputs.map<FileTransferTask>((input) => ({
      id: taskId(),
      batchId,
      sourceEndpoint: input.sourceEndpoint,
      destinationEndpoint: input.destinationEndpoint,
      source: input.source,
      destinationPath: input.destinationPath,
      conflictPolicy: input.conflictPolicy,
      status: input.status || "queued",
      error: input.error,
      confirmedBytes: 0,
      checksumState: "",
      createdAt: now,
      updatedAt: now
    }));

    if (!nextTasks.length) return null;
    if (stage) for (const task of nextTasks) stage(task.id);
    batches.value = [...batches.value, { id: batchId, taskIds: nextTasks.map((task) => task.id), createdAt: now }];
    tasks.value = [...tasks.value, ...nextTasks];
    schedulePersist();
    kick();
    return batchId;
  }

  function pauseEndpoint(endpoint: FileTransferEndpointRef) {
    for (const task of tasks.value) {
      if (
        !terminalStatuses.has(task.status) &&
        (task.sourceEndpoint.id === endpoint.id || task.destinationEndpoint.id === endpoint.id)
      ) {
        patchTask(task.id, { status: "paused" });
      }
    }
  }

  function failUnavailableEndpoint(endpoint: FileTransferEndpointRef) {
    for (const task of tasks.value) {
      if (
        !terminalStatuses.has(task.status) &&
        (task.sourceEndpoint.id === endpoint.id || task.destinationEndpoint.id === endpoint.id)
      ) {
        patchTask(task.id, { status: "failed", error: fileTransferEndpointUnavailableError });
        if (task.destinationEndpoint.id === WEB_DOWNLOAD_ENDPOINT_ID && !runningTasks.has(task.id)) {
          void getFileTransferEndpoint(WEB_DOWNLOAD_ENDPOINT_ID)
            ?.cancelTransfer({ transferId: task.id, targetPath: targetPath(task), discard: true })
            .catch(() => undefined);
        }
      }
    }
  }

  function failUnavailableTask(
    task: FileTransferTask,
    source: ReturnType<typeof getFileTransferEndpoint>,
    destination: ReturnType<typeof getFileTransferEndpoint>
  ) {
    const sourceMissing = !source?.isAvailable();
    const destinationMissing = !destination?.isAvailable();
    if (sourceMissing) failUnavailableEndpoint(task.sourceEndpoint);
    if (destinationMissing) failUnavailableEndpoint(task.destinationEndpoint);
    if (!sourceMissing && !destinationMissing) {
      patchTask(task.id, { status: "failed", error: fileTransferEndpointUnavailableError });
    }
  }

  function pauseTask(id: string) {
    const task = tasks.value.find((item) => item.id === id);
    if (!task || terminalStatuses.has(task.status)) return;
    patchTask(id, { status: "paused" });
  }

  function resumeTask(id: string) {
    const task = tasks.value.find((item) => item.id === id);
    if (!task || task.status !== "paused" || task.error === conflictError) return;
    patchTask(id, { status: "queued", error: undefined });
    kick();
  }

  function retryTask(id: string) {
    const task = tasks.value.find((item) => item.id === id);
    if (!task || task.status !== "failed" || isEndpointUnavailableError(task.error)) return;
    patchTask(id, { status: "queued", error: undefined });
    kick();
  }

  function retryBatch(batchId: string) {
    for (const task of tasks.value) {
      if (task.batchId === batchId && task.status === "failed" && !isEndpointUnavailableError(task.error)) {
        patchTask(task.id, { status: "queued", error: undefined });
      }
    }
    kick();
  }

  function resolveBatchConflict(batchId: string, conflictPolicy: Exclude<FileTransferTask["conflictPolicy"], "ask">) {
    if (
      folderConflictResolver &&
      tasks.value.some((task) => task.batchId === batchId && task.error === folderConflictError)
    ) {
      void folderConflictResolver(batchId, conflictPolicy);
      return;
    }
    for (const task of tasks.value) {
      if (task.batchId !== batchId || terminalStatuses.has(task.status)) continue;
      patchTask(task.id, { conflictPolicy, status: "queued", error: undefined });
    }
    kick();
  }

  function markFailed(id: string, error: unknown) {
    patchTask(id, { status: "failed", error: error instanceof Error ? error.message : String(error) });
  }

  async function cancelTask(id: string) {
    const task = tasks.value.find((item) => item.id === id);
    if (!task || terminalStatuses.has(task.status)) return;
    patchTask(id, { status: "canceled", error: undefined });

    const running = runningTasks.get(id);
    if (running) await running;
    if (tasks.value.find((item) => item.id === id)?.status === "completed") return;

    const destination = getFileTransferEndpoint(task.destinationEndpoint.id);
    if (!destination?.isAvailable()) return;

    try {
      await destination.cancelTransfer({ transferId: task.id, targetPath: targetPath(task), discard: true });
    } catch (error) {
      patchTask(id, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  async function cancelBatch(batchId: string) {
    const taskIds = tasks.value
      .filter((task) => task.batchId === batchId && !terminalStatuses.has(task.status))
      .map((task) => task.id);

    await Promise.all(taskIds.map((id) => cancelTask(id)));
  }

  function clearFinished(taskIds?: string[]) {
    const scope = taskIds ? new Set(taskIds) : null;
    const finishedTasks = tasks.value.filter(
      (task) => terminalStatuses.has(task.status) && (!scope || scope.has(task.id))
    );
    const finished = new Set(finishedTasks.map((task) => task.id));
    if (!finished.size) return;
    for (const task of finishedTasks) {
      if (task.status !== "failed") continue;
      const destination = getFileTransferEndpoint(task.destinationEndpoint.id);
      if (!destination?.isAvailable()) continue;
      void destination
        .cancelTransfer({ transferId: task.id, targetPath: targetPath(task), discard: true })
        .catch(() => undefined);
    }
    tasks.value = tasks.value.filter((task) => !finished.has(task.id));
    batches.value = batches.value
      .map((batch) => ({ ...batch, taskIds: batch.taskIds.filter((id) => !finished.has(id)) }))
      .filter((batch) => batch.taskIds.length);
    schedulePersist();
  }

  async function restore() {
    if (restored.value) return;
    restored.value = true;
    const persisted = await loadFileTransferState();
    if (!persisted) return;
    batches.value = Array.isArray(persisted.batches) ? persisted.batches : [];
    tasks.value = (persisted.tasks ?? []).map((task) => {
      if (resumableStatuses.has(task.status) || (task.status === "paused" && isEndpointUnavailableError(task.error))) {
        return {
          ...task,
          status: "failed" as const,
          error: fileTransferEndpointUnavailableError,
          updatedAt: Date.now()
        };
      }
      return task;
    });
    schedulePersist();
  }

  function targetPath(task: FileTransferTask) {
    const base = task.destinationPath || "/";
    // Preserve Windows/local absolute destinations used by the desktop file manager.
    if (/^[a-z]:[\\/]/i.test(base) || base.startsWith("\\\\")) {
      const sep = base.includes("\\") ? "\\" : "/";
      return `${base.replace(/[\\/]+$/, "")}${sep}${task.source.name}`;
    }
    return `${base.replace(/\/$/, "") || "/"}/${task.source.name}`.replace(/\/+/g, "/");
  }

  function taskStopped(id: string) {
    const status = tasks.value.find((task) => task.id === id)?.status;
    return !status || status === "paused" || status === "queued" || terminalStatuses.has(status);
  }

  function committed(destination: FileTransferEndpoint, path: string) {
    if (!destination.ref.id.startsWith("sftp:")) return notifyCommitted(destination, path);
    // Keep one representative path per changed directory, even if the final task fails.
    const paths = pendingRefreshes.get(destination) ?? new Map<string, string>();
    paths.set(path.slice(0, path.lastIndexOf("/")), path);
    pendingRefreshes.set(destination, paths);
  }

  async function notifyCommitted(destination: FileTransferEndpoint, targetPath: string, targetPaths?: string[]) {
    try {
      await destination.onTransferCommitted?.({ targetPath, targetPaths });
    } catch {
      // A committed transfer remains successful even if its visible directory
      // cannot be refreshed. The next manual refresh will reconcile the list.
    }
  }

  async function runTask(taskId: string) {
    const task = tasks.value.find((item) => item.id === taskId);
    if (!task || task.status !== "queued") return;
    const source = getFileTransferEndpoint(task.sourceEndpoint.id);
    const destination = getFileTransferEndpoint(task.destinationEndpoint.id);
    if (!source?.isAvailable() || !destination?.isAvailable()) {
      failUnavailableTask(task, source, destination);
      return;
    }

    const currentTargetPath = targetPath(task);
    let releaseWriter = false;
    try {
      patchTask(task.id, { status: "preparing", error: undefined });
      const prepareInput = {
        transferId: task.id,
        targetPath: currentTargetPath,
        fileName: task.source.name,
        size: task.source.size,
        conflictPolicy: task.conflictPolicy
      };
      releaseWriter = destination.parallelUploads === 2;
      let prepared = await destination.prepareTransfer(prepareInput);
      releaseWriter &&= prepared.state === "ready";

      if (taskStopped(task.id)) return;
      if (prepared.state === "skipped") {
        patchTask(task.id, { status: "skipped", confirmedBytes: prepared.committedBytes });
        return;
      }
      if (prepared.state === "conflict") {
        for (const batchTask of tasks.value) {
          if (batchTask.batchId === task.batchId && !terminalStatuses.has(batchTask.status)) {
            patchTask(batchTask.id, { status: "paused", error: conflictError });
          }
        }
        return;
      }
      if (prepared.state === "completed") {
        patchTask(task.id, { status: "completed", confirmedBytes: prepared.totalBytes });
        await committed(destination, currentTargetPath);
        return;
      }
      if (prepared.state !== "ready" || prepared.totalBytes !== task.source.size) {
        throw new Error("Invalid file transfer preparation response");
      }

      const checksumAligned =
        prepared.committedBytes === 0 ||
        (prepared.committedBytes === task.confirmedBytes && isFileTransferChecksumState(task.checksumState));
      if (!checksumAligned) {
        await destination.cancelTransfer({
          transferId: task.id,
          targetPath: currentTargetPath,
          discard: true
        });
        if (taskStopped(task.id)) return;
        prepared = await destination.prepareTransfer(prepareInput);
        if (taskStopped(task.id)) return;
        if (prepared.state !== "ready" || prepared.committedBytes !== 0 || prepared.totalBytes !== task.source.size) {
          throw new Error("Unable to restart inconsistent file transfer state");
        }
      }

      const offset = prepared.committedBytes;
      let checksumState = offset === 0 ? "" : task.checksumState;
      patchTask(task.id, { status: "transferring", confirmedBytes: offset, checksumState });

      checksumState = await copyTransferChunks({
        source,
        destination,
        sourcePath: task.source.path,
        targetPath: currentTargetPath,
        transferId: task.id,
        size: task.source.size,
        offset,
        checksumState,
        stopped: () => taskStopped(task.id),
        acknowledged: (confirmedBytes, checksumState) => patchTask(task.id, { confirmedBytes, checksumState })
      });

      if (taskStopped(task.id)) return;
      // Empty files skip the copy loop. Koko rejects length<=0, so probe with 1.
      if (task.source.size === 0) {
        if (!source.isAvailable() || !destination.isAvailable()) throw new FileTransferUnavailableError();
        const chunk = await source.readChunk({
          transferId: task.id,
          path: task.source.path,
          offset: 0,
          length: 1
        });
        if (taskStopped(task.id)) return;
        if (chunk.offset !== 0 || chunk.data.length !== 0) {
          throw new Error("Invalid empty file transfer chunk response");
        }
      }

      patchTask(task.id, { status: "verifying" });
      const checksum = finalizeFileTransferChecksum(checksumState);
      if (taskStopped(task.id)) return;
      await destination.commitTransfer({
        transferId: task.id,
        targetPath: currentTargetPath,
        totalBytes: task.source.size,
        sha256: checksum,
        conflictPolicy: task.conflictPolicy
      });
      releaseWriter = false;
      patchTask(task.id, { status: "completed", confirmedBytes: task.source.size, checksum });
      await committed(destination, currentTargetPath);
    } catch (error) {
      const status = tasks.value.find((item) => item.id === task.id)?.status;
      if (status === "canceled" || status === "failed") return;

      if (error instanceof FileTransferUnavailableError) {
        failUnavailableTask(task, source, destination);
      } else {
        markFailed(task.id, error);
      }
    } finally {
      const download =
        destination.ref.id === WEB_DOWNLOAD_ENDPOINT_ID ? tasks.value.find((item) => item.id === task.id) : undefined;
      if ((releaseWriter || download?.status === "failed") && destination.isAvailable()) {
        // Free the writer and keep the retry destination only if the task can resume.
        const discard = !!download && isEndpointUnavailableError(download.error);
        await destination
          .cancelTransfer({ transferId: task.id, targetPath: currentTargetPath, discard })
          .catch(() => undefined);
      }
    }
  }

  function canShareUpload(task: FileTransferTask) {
    return (
      task.source.size <= transferChunkSize &&
      getFileTransferEndpoint(task.sourceEndpoint.id)?.localChunkChecksums === true &&
      getFileTransferEndpoint(task.destinationEndpoint.id)?.parallelUploads === 2
    );
  }

  function canStart(task: FileTransferTask) {
    if (task.status !== "queued" || runningTasks.has(task.id)) return false;
    const source = runningEndpoints.get(task.sourceEndpoint.id);
    const destination = runningEndpoints.get(task.destinationEndpoint.id);
    if (!source && !destination) return true;
    // Only independent small local files can share an SFTP upload window.
    if (!canShareUpload(task) || (source?.size ?? 0) >= 2 || (destination?.size ?? 0) >= 2) return false;
    for (const active of [source, destination]) {
      if (!active) continue;
      for (const other of active) {
        if (
          other.destinationEndpoint.id !== task.destinationEndpoint.id ||
          !canShareUpload(other) ||
          targetPath(other) === targetPath(task)
        )
          return false;
      }
    }
    return true;
  }

  function kick() {
    for (const [destination, queue] of destinationQueues.value) {
      for (const next of queue) {
        const activeUploads = runningEndpoints.get(destination);
        if (activeUploads && (activeUploads.size >= 2 || !Array.from(activeUploads).every(canShareUpload))) break;
        if (!canStart(next)) continue;
        const endpoints = [next.sourceEndpoint.id, next.destinationEndpoint.id];
        for (const id of endpoints) {
          const active = runningEndpoints.get(id) ?? new Set<FileTransferTask>();
          active.add(next);
          runningEndpoints.set(id, active);
        }

        const execution = runTask(next.id);
        runningTasks.set(next.id, execution);
        void execution.finally(() => {
          runningTasks.delete(next.id);
          for (const id of endpoints) {
            const active = runningEndpoints.get(id);
            active?.delete(next);
            if (!active?.size) runningEndpoints.delete(id);
          }
          kick();
        });
      }
    }
    for (const [destination, paths] of pendingRefreshes) {
      if (runningEndpoints.has(destination.ref.id)) continue;
      pendingRefreshes.delete(destination);
      const targets = [...paths.values()];
      if (targets[0] && destination.isAvailable()) void notifyCommitted(destination, targets[0], targets);
    }
  }

  return {
    tasks,
    batches,
    restored,
    activeTasks,
    completedTasks,
    failedTasks,
    conflictTask,
    destinationQueues,
    enqueueBatch,
    patchTask,
    pauseEndpoint,
    failUnavailableEndpoint,
    pauseTask,
    resumeTask,
    retryTask,
    retryBatch,
    resolveBatchConflict,
    cancelBatch,
    markFailed,
    cancelTask,
    clearFinished,
    restore,
    kick
  };
});
