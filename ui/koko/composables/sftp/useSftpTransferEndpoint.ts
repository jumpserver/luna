import type {
  FileTransferChunk,
  FileTransferCommitInput,
  FileTransferEndpoint,
  FileTransferEndpointRef,
  FileTransferPrepareInput,
  FileTransferWriteInput
} from "@jumpserver/connectors-core";
import type { SftpIncomingMessage } from "./protocol";
import type { SftpSocketClient } from "./useSftpSocket";
import { FileTransferUnavailableError } from "@jumpserver/connectors-core";
import { getCurrentInstance, onUnmounted, watch } from "vue";
import { transferChunkSize } from "#koko/utils/file-transfer/copy";
import { sha256Hex } from "#koko/utils/file-transfer/sha256";
import { createSftpMessageId } from "./core/codec";
import { rejectPendingRequests } from "./core/pending";
import { parseSftpTransferState, parseSftpTransferWriteAck } from "./core/transfer";
import { SftpCommand, SftpMessageType } from "./protocol";

const transferRequestTimeoutMs = 60_000;

interface PendingRequest {
  command: SftpCommand;
  resolve: (message: SftpIncomingMessage) => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

export function useSftpTransferEndpoint(
  socket: SftpSocketClient,
  ref: FileTransferEndpointRef,
  onTransferCommitted?: FileTransferEndpoint["onTransferCommitted"]
): FileTransferEndpoint {
  const pending = new Map<string, PendingRequest>();
  const rejectAllPending = (error: Error) => {
    rejectPendingRequests(pending.values(), error);
    pending.clear();
  };

  const removeMessageListener = socket.onMessage((message) => {
    if (
      message.type === SftpMessageType.Error ||
      message.type === SftpMessageType.Close ||
      message.type === SftpMessageType.Closed
    ) {
      rejectAllPending(new FileTransferUnavailableError(message.err || message.type));
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    if (message.type === SftpMessageType.Binary && request.command === SftpCommand.TransferRead) {
      pending.delete(message.id);
      clearTimeout(request.timeout);
      request.resolve(message);
      return;
    }
    if (message.type === SftpMessageType.Data && message.cmd === request.command) {
      pending.delete(message.id);
      clearTimeout(request.timeout);
      if (message.err || message.error_code) request.reject(new Error(message.error_code || message.err));
      else request.resolve(message);
    }
  });
  const removeFailureListener = socket.onFailure((failure) => {
    rejectAllPending(new FileTransferUnavailableError(failure.message));
  });
  const stopConnectedWatch = watch(socket.connected, (isConnected) => {
    if (!isConnected) rejectAllPending(new FileTransferUnavailableError());
  });

  if (getCurrentInstance()) {
    onUnmounted(() => {
      stopConnectedWatch();
      removeMessageListener();
      removeFailureListener();
      rejectAllPending(new FileTransferUnavailableError());
    });
  }

  function request(command: SftpCommand, data: Record<string, unknown>, raw?: Uint8Array) {
    if (!socket.connected.value) return Promise.reject(new FileTransferUnavailableError());
    const id = createSftpMessageId();
    return new Promise<SftpIncomingMessage>((resolve, reject) => {
      const pendingRequest: PendingRequest = {
        command,
        resolve,
        reject,
        timeout: setTimeout(() => {
          if (!pending.delete(id)) return;
          reject(new FileTransferUnavailableError());
        }, transferRequestTimeoutMs)
      };
      pending.set(id, pendingRequest);
      try {
        socket.send({ id, type: SftpMessageType.Data, cmd: command, data: JSON.stringify(data), raw });
      } catch (error) {
        pending.delete(id);
        clearTimeout(pendingRequest.timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  const requestState = async (command: SftpCommand, data: Record<string, unknown>) => {
    const message = await request(command, data);
    if (message.type !== SftpMessageType.Data) throw new Error("Invalid SFTP transfer response");
    const state = parseSftpTransferState(message);
    if (
      state.transferId !== data.transfer_id ||
      (data.size !== undefined && state.totalBytes !== data.size) ||
      state.committedBytes < 0 ||
      state.committedBytes > state.totalBytes ||
      (state.state === "completed" && state.committedBytes !== state.totalBytes) ||
      (command === SftpCommand.TransferCommit && state.state !== "completed")
    )
      throw new Error("Invalid SFTP transfer response");
    return state;
  };

  return {
    ref,
    parallelUploads: 2,
    isAvailable: () => socket.connected.value,
    onTransferCommitted,
    prepareTransfer: (input: FileTransferPrepareInput) =>
      requestState(SftpCommand.TransferPrepare, {
        transfer_id: input.transferId,
        path: input.targetPath,
        size: input.size,
        conflict_policy: input.conflictPolicy
      }),
    readChunk: async (input) => {
      const message = await request(SftpCommand.TransferRead, {
        transfer_id: input.transferId,
        path: input.path,
        offset: input.offset,
        length: input.length
      });
      if (message.type !== SftpMessageType.Binary) throw new Error("Invalid SFTP transfer chunk response");
      let metadata: Omit<FileTransferChunk, "data">;
      try {
        metadata = JSON.parse(message.data || "{}") as Omit<FileTransferChunk, "data">;
      } catch {
        throw new Error("Invalid SFTP transfer chunk metadata");
      }
      const data = message.raw;
      if (
        metadata.offset !== input.offset ||
        typeof metadata.eof !== "boolean" ||
        data.length > input.length ||
        (!metadata.eof && !data.length) ||
        typeof metadata.sha256 !== "string" ||
        !metadata.sha256 ||
        (!data.length && metadata.sha256 !== (await sha256Hex(data)))
      )
        throw new Error("Invalid SFTP transfer chunk metadata");
      return { ...metadata, data };
    },
    writeChunk: async (input: FileTransferWriteInput) => {
      const message = await request(
        SftpCommand.TransferWrite,
        {
          transfer_id: input.transferId,
          path: input.targetPath,
          size: input.totalBytes,
          offset: input.offset,
          sha256: input.sha256
        },
        input.data
      );
      if (message.type !== SftpMessageType.Data) throw new Error("Invalid SFTP transfer write acknowledgement");
      return parseSftpTransferWriteAck(message);
    },
    getTransferStatus: (input) =>
      requestState(SftpCommand.TransferStatus, {
        transfer_id: input.transferId,
        path: input.targetPath,
        size: input.totalBytes
      }),
    commitTransfer: async (input: FileTransferCommitInput) => {
      await requestState(SftpCommand.TransferCommit, {
        transfer_id: input.transferId,
        path: input.targetPath,
        size: input.totalBytes,
        sha256: input.sha256,
        chunk_size: transferChunkSize,
        conflict_policy: input.conflictPolicy
      });
    },
    cancelTransfer: async (input) => {
      await requestState(SftpCommand.TransferCancel, {
        transfer_id: input.transferId,
        path: input.targetPath,
        discard: input.discard
      });
    }
  };
}
