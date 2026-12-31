import { chainTransferChecksum, emptyTransferChecksumState, sha256Hex } from "./sha256";

interface ChecksumWorkerResponse {
  id: string;
  chunkChecksum?: string;
  state?: string;
  error?: string;
}

let worker: Worker | null = null;
const pending = new Map<
  string,
  { resolve: (value: ChecksumWorkerResponse) => void; reject: (reason: Error) => void }
>();

function requestId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function checksumWorker() {
  if (!import.meta.client) throw new Error("File transfer checksum worker is only available in the browser");
  if (worker) return worker;
  worker = new Worker(new URL("./fileTransferChecksum.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<ChecksumWorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response);
  };
  worker.onerror = () => {
    for (const request of pending.values()) request.reject(new Error("File transfer checksum worker failed"));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function isFileTransferChecksumState(state: string) {
  return /^[0-9a-f]{64}$/i.test(state);
}

export async function updateFileTransferChecksum(state: string, bytes: Uint8Array, localDigest?: string) {
  if (localDigest || globalThis.crypto?.subtle) {
    const chunkChecksum = localDigest || (await sha256Hex(bytes));
    return { chunkChecksum, state: await chainTransferChecksum(state || emptyTransferChecksumState(), chunkChecksum) };
  }
  // On insecure origins the JS fallback runs off the main thread.
  const copy = bytes.slice();
  const target = checksumWorker();
  const id = requestId();
  const response = await new Promise<ChecksumWorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    target.postMessage({ id, state, data: copy.buffer }, [copy.buffer]);
  });
  if (!response.chunkChecksum || response.state === undefined)
    throw new Error("Invalid file transfer checksum response");
  return { chunkChecksum: response.chunkChecksum, state: response.state };
}

export function finalizeFileTransferChecksum(state: string) {
  return state || emptyTransferChecksumState();
}
