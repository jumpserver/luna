import type { FileTransferEndpoint } from "@jumpserver/connectors-core";
import { FileTransferUnavailableError } from "@jumpserver/connectors-core";
import { updateFileTransferChecksum } from "./checksum";

export const transferChunkSize = 2 * 1024 * 1024;

/** Transfer Center and IDE share the same hash chain and ordered write window. */
export async function copyTransferChunks({
  source,
  destination,
  sourcePath,
  targetPath,
  transferId,
  size,
  acknowledged,
  offset = 0,
  checksumState = "",
  stopped = () => false
}: {
  source: Pick<FileTransferEndpoint, "isAvailable" | "readChunk" | "localChunkChecksums"> & {
    ref?: FileTransferEndpoint["ref"];
  };
  destination: FileTransferEndpoint;
  sourcePath: string;
  targetPath: string;
  transferId: string;
  size: number;
  acknowledged: (bytes: number, state: string) => void;
  offset?: number;
  checksumState?: string;
  stopped?: () => boolean;
}) {
  const readAt = (at: number) =>
    source.readChunk({
      transferId,
      path: sourcePath,
      offset: at,
      length: Math.min(transferChunkSize, size - at)
    });

  const writeWindow = destination.ref.id.startsWith("sftp:") ? 2 : 1;
  let prefetch: ReturnType<typeof readAt> | undefined;
  const inFlightWrites: {
    promise: Promise<{ committedBytes: number; checksumState: string }>;
    settled: boolean;
  }[] = [];
  const ackWrite = async () => {
    const first = inFlightWrites.shift();
    if (!first) return;
    let ack = await first.promise;
    while (inFlightWrites[0]?.settled) {
      const next = inFlightWrites.shift();
      if (!next) break;
      ack = await next.promise;
    }
    acknowledged(ack.committedBytes, ack.checksumState);
  };
  try {
    while (offset < size) {
      if (stopped()) break;
      if (!source.isAvailable() || !destination.isAvailable()) throw new FileTransferUnavailableError();

      const start = offset;
      const chunk = await (prefetch ?? readAt(start));
      prefetch = undefined;
      if (stopped()) break;
      const nextOffset = start + chunk.data.length;
      if (chunk.offset !== start || !chunk.data.length || chunk.data.length > transferChunkSize || nextOffset > size) {
        throw new Error("Invalid file transfer chunk response");
      }
      // SFTP reports EOF against the opened file. A directory listing may be stale.
      if (source.ref?.id.startsWith("sftp:") && chunk.eof !== (nextOffset === size)) {
        throw new Error("Source file size changed during transfer");
      }
      if (nextOffset < size) {
        prefetch = readAt(nextOffset);
        // A read can fail before the preceding write has been acknowledged.
        void prefetch.catch(() => undefined);
      }

      const checksum = await updateFileTransferChecksum(
        checksumState,
        chunk.data,
        source.localChunkChecksums ? chunk.sha256 : undefined
      );
      if (stopped()) break;
      if (checksum.chunkChecksum !== chunk.sha256) throw new Error("Source file transfer chunk checksum mismatch");

      const stateAfter = checksum.state;
      checksumState = stateAfter;
      const item = {
        promise: destination
          .writeChunk({
            transferId,
            targetPath,
            totalBytes: size,
            offset: start,
            data: chunk.data,
            sha256: checksum.chunkChecksum
          })
          .then((ack) => {
            if (ack.committedBytes !== nextOffset) {
              throw new Error("Invalid file transfer write acknowledgement");
            }
            return { committedBytes: ack.committedBytes, checksumState: stateAfter };
          }),
        settled: false
      };
      void item.promise.then(
        () => {
          item.settled = true;
        },
        () => {
          item.settled = true;
        }
      );
      inFlightWrites.push(item);
      offset = nextOffset;
      if (inFlightWrites.length >= writeWindow) await ackWrite();
    }
    while (inFlightWrites.length) await ackWrite();
  } finally {
    if (prefetch) await prefetch.catch(() => undefined);
    await Promise.allSettled(inFlightWrites.map((item) => item.promise));
  }
  return checksumState;
}
