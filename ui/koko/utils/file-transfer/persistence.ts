import type { FileTransferBatch, FileTransferTask } from "@jumpserver/connectors-core";

const databaseName = "jumpserver-file-transfer";
const storeName = "tasks";
const recordKey = "state";

export interface PersistedFileTransferState {
  batches: FileTransferBatch[];
  tasks: FileTransferTask[];
}

function snapshotTask(task: FileTransferTask): FileTransferTask {
  return {
    ...task,
    sourceEndpoint: { ...task.sourceEndpoint },
    destinationEndpoint: { ...task.destinationEndpoint },
    source: { ...task.source }
  };
}

let connection: Promise<IDBDatabase> | undefined;

function openDatabase() {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = db.onclose = () => {
        connection = undefined;
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => {
      connection = undefined;
      reject(request.error || new Error("Unable to open file transfer storage"));
    };
  }));
}

export async function loadFileTransferState(): Promise<PersistedFileTransferState | null> {
  if (!globalThis.indexedDB) return null;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const store = db.transaction(storeName, "readonly").objectStore(storeName);
    const base = store.get(recordKey);
    const changes = store.getAll(IDBKeyRange.lowerBound("task:"));
    store.transaction.onabort = () => reject(store.transaction.error);
    store.transaction.oncomplete = () => {
      const state = base.result as PersistedFileTransferState | undefined;
      if (!state) return resolve(null);
      const updates = new Map((changes.result as FileTransferTask[]).map((task) => [task.id, task]));
      state.tasks = (state.tasks ?? []).map((task) => updates.get(task.id) ?? task);
      resolve(state);
    };
  });
}

export async function saveFileTransferState(state: PersistedFileTransferState, changes?: Iterable<FileTransferTask>) {
  if (!globalThis.indexedDB) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore(storeName);
    try {
      if (changes) {
        // Offset and checksum must land in the same transaction for resume.
        for (const task of changes) store.put(snapshotTask(task), `task:${task.id}`);
      } else {
        // Compact on membership changes. The original v1 snapshot remains readable.
        store.clear();
        if (state.tasks.length || state.batches.length) {
          const batches = state.batches.map((batch) => ({ ...batch, taskIds: [...batch.taskIds] }));
          store.put({ batches, tasks: state.tasks.map(snapshotTask) }, recordKey);
        }
      }
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}
