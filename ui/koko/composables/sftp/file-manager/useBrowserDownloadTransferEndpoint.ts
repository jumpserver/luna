import type {
  FileTransferCommitInput,
  FileTransferEndpoint,
  FileTransferEndpointRef,
  FileTransferPrepareInput,
  FileTransferResumeState,
  FileTransferWriteInput
} from "@jumpserver/connectors-core";

export const WEB_DOWNLOAD_ENDPOINT_ID = "web-download";

export async function pickBrowserDownload(suggestedName: string) {
  if (typeof window === "undefined" || !("showSaveFilePicker" in window)) return;
  const picker = window as Window & {
    showSaveFilePicker: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  };
  try {
    return await picker.showSaveFilePicker({ suggestedName });
  } catch (error) {
    // Embedded cross-origin workbenches may expose the API but disallow the picker.
    if (error instanceof DOMException && error.name === "SecurityError") return;
    throw error;
  }
}

interface BrowserDownloadState {
  handle?: FileSystemFileHandle;
  writer?: FileSystemWritableFileStream;
  chunks: Uint8Array<ArrayBuffer>[];
  committedBytes: number;
}

export function useBrowserDownloadTransferEndpoint(options: { label: string }): FileTransferEndpoint & {
  stageFile: (id: string, handle: FileSystemFileHandle) => void;
} {
  const ref: FileTransferEndpointRef = { id: WEB_DOWNLOAD_ENDPOINT_ID, label: options.label };
  const downloads = new Map<string, BrowserDownloadState>();

  return {
    ref,
    isAvailable: () => import.meta.client,
    stageFile(id, handle) {
      // Never put a user-selected file handle into persistent transfer history.
      downloads.set(id, { handle, chunks: [], committedBytes: 0 });
    },

    async prepareTransfer(input: FileTransferPrepareInput): Promise<FileTransferResumeState> {
      const state: BrowserDownloadState = downloads.get(input.transferId) || {
        chunks: [],
        committedBytes: 0
      };
      if (state.handle && !state.writer) state.writer = await state.handle.createWritable();
      downloads.set(input.transferId, state);
      return {
        transferId: input.transferId,
        committedBytes: state.committedBytes,
        totalBytes: input.size,
        state: "ready"
      };
    },

    async readChunk() {
      throw new Error("Browser download endpoint cannot send transfers");
    },

    async writeChunk(input: FileTransferWriteInput) {
      const state = downloads.get(input.transferId);
      if (!state || input.offset !== state.committedBytes || input.offset + input.data.length > input.totalBytes) {
        throw new Error("Invalid browser download chunk");
      }
      const bytes = input.data as Uint8Array<ArrayBuffer>;
      if (state.writer) await state.writer.write(bytes);
      else state.chunks.push(bytes);
      state.committedBytes += input.data.length;
      return { committedBytes: state.committedBytes, duplicate: false };
    },

    async getTransferStatus(input): Promise<FileTransferResumeState> {
      const state = downloads.get(input.transferId);
      return {
        transferId: input.transferId,
        committedBytes: state?.committedBytes || 0,
        totalBytes: input.totalBytes,
        state: state ? "ready" : "missing"
      };
    },

    async commitTransfer(input: FileTransferCommitInput): Promise<void> {
      const state = downloads.get(input.transferId);
      if (!state || state.committedBytes !== input.totalBytes) throw new Error("Browser download is incomplete");

      if (state.writer) {
        await state.writer.close();
        downloads.delete(input.transferId);
        return;
      }
      const url = URL.createObjectURL(new Blob(state.chunks));
      const anchor = document.createElement("a");
      try {
        anchor.href = url;
        anchor.download = input.targetPath.split(/[\\/]/).pop() || "download";
        anchor.hidden = true;
        document.body.append(anchor);
        anchor.click();
        downloads.delete(input.transferId);
      } finally {
        anchor.remove();
        URL.revokeObjectURL(url);
      }
    },

    async cancelTransfer(input): Promise<void> {
      const state = downloads.get(input.transferId);
      if (!state) return;
      if (input.discard) downloads.delete(input.transferId);
      else if (state.writer) {
        // A failed stream cannot resume. Reopen the selected file on retry.
        downloads.set(input.transferId, { handle: state.handle, chunks: [], committedBytes: 0 });
      }
      await state.writer?.abort().catch(() => undefined);
    }
  };
}
