import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { extract as createTarExtractor } from "tar-stream";
import {
  classifyOfflineName,
  isTarPackageName,
  MAX_REPLAY_MANIFEST_BYTES,
  MAX_REPLAY_SIGNATURE_BYTES,
  resolvePlayableMedia,
  stripOfflineExtension,
  unwrapGzip
} from "../../../ui/utils/offlineMedia.ts";

const MAX_EXTRACTED_ENTRY_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_MEDIA_ENTRIES = 10_000;
const IDENTIFIER_PATTERN = /^[\w-]{1,128}$/;
let recordingSequence = 0;

function basename(value) {
  return String(value).replaceAll("\\", "/").split("/").pop() || "";
}

function bufferToArrayBuffer(buf) {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function classify(sourceName) {
  const named = classifyOfflineName(sourceName);
  if (named.kind === "metadata" || named.kind === "signature" || named.kind === "index") return named;
  if (named.kind) return { kind: "media", mediaType: named.kind, partIndex: named.partIndex };
  return null;
}

function recordingLabel(sourcePath) {
  return stripOfflineExtension(sourcePath);
}

async function readStreamBuffer(stream, maximumBytes, sourceName) {
  const chunks = [];
  let byteLength = 0;
  for await (const chunk of stream) {
    byteLength += chunk.length;
    if (byteLength > maximumBytes) {
      throw new Error(`package entry exceeds ${maximumBytes} bytes: ${sourceName}`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function nextRecordingId() {
  return `recording-${Date.now()}-${recordingSequence++}`;
}

function sizeLimiter(sourceName, maximumBytes) {
  let byteLength = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      byteLength += chunk.length;
      if (byteLength > maximumBytes) {
        callback(new Error(`package entry exceeds ${maximumBytes} bytes: ${sourceName}`));
        return;
      }
      callback(null, chunk);
    }
  });
}

async function readMetadata(stream, sourceName) {
  const raw = await readStreamBuffer(stream, MAX_REPLAY_MANIFEST_BYTES, sourceName);
  let metadata = null;
  try {
    metadata = JSON.parse(raw.toString("utf8"));
  } catch {
    // Keep the original bytes so an unreadable manifest can still be reported as invalid.
  }
  return { metadata, replayManifest: { name: sourceName, bytes: bufferToArrayBuffer(raw) } };
}

async function readSignature(stream, sourceName) {
  const raw = await readStreamBuffer(stream, MAX_REPLAY_SIGNATURE_BYTES, sourceName);
  return { name: sourceName, bytes: bufferToArrayBuffer(raw) };
}

async function writeMedia(stream, sourceName, destination) {
  const hash = createHash("sha256");
  let size = 0;
  const measure = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  const limiter = sizeLimiter(sourceName, MAX_EXTRACTED_ENTRY_BYTES);
  const destinationStream = createWriteStream(destination, { flags: "wx" });
  if (sourceName.toLowerCase().endsWith(".gz")) {
    await pipeline(stream, measure, createGunzip(), limiter, destinationStream);
  } else {
    await pipeline(stream, measure, limiter, destinationStream);
  }
  return { byte_length: (await stat(destination)).size, source_size: size, source_sha256: hash.digest("hex") };
}

function recordingMetadata(raw) {
  if (!raw) return {};
  const metadata = {
    id: raw.id,
    source_id: raw.id,
    user: raw.user,
    asset: raw.asset,
    account: raw.account,
    protocol: raw.protocol,
    login_from: raw.login_from,
    remote_addr: raw.remote_addr,
    date_start: raw.date_start,
    date_end: raw.date_end,
    duration: raw.duration,
    command_amount: raw.command_amount
  };
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== undefined && value !== null));
}

function buildManifest(recordingId, label, extracted) {
  if (!extracted.media.length) throw new Error("no supported media entries found in recording package");
  extracted.media.sort(
    (left, right) => (left.part_index ?? Number.MAX_SAFE_INTEGER) - (right.part_index ?? Number.MAX_SAFE_INTEGER)
  );
  const replayFiles = Array.isArray(extracted.metadata?.files) ? extracted.metadata.files : [];
  const entries = extracted.media.map((entry) => {
    const fileMetadata = replayFiles.find((file) => basename(file?.name) === entry.source_name);
    const partCount = extracted.media.filter(
      (candidate) => candidate.media_type === entry.media_type && candidate.part_index != null
    ).length;
    return Object.fromEntries(
      Object.entries({
        ...entry,
        part_total: entry.part_index != null && partCount > 1 ? partCount : undefined,
        track: fileMetadata?.track,
        start_ms: fileMetadata?.start,
        end_ms: fileMetadata?.end,
        duration_ms: fileMetadata?.duration
      }).filter(([, value]) => value !== undefined)
    );
  });
  return {
    version: 1,
    recording_id: recordingId,
    label,
    metadata: recordingMetadata(extracted.metadata),
    entries
  };
}

async function extractTar(sourcePath, entriesDirectory) {
  const extracted = { metadata: null, media: [], replayManifest: undefined, replaySignature: undefined };
  const extractor = createTarExtractor();
  extractor.on("entry", (header, stream, next) => {
    const processEntry = async () => {
      const sourceName = basename(header.name);
      const classified = classify(sourceName);
      const invalidSignature =
        classified?.kind === "signature" &&
        header.type === "file" &&
        (extracted.replaySignature ||
          !Number.isSafeInteger(header.size) ||
          header.size <= 0 ||
          header.size > MAX_REPLAY_SIGNATURE_BYTES);
      if (header.type !== "file" || classified?.kind === "index" || invalidSignature) {
        // Ambiguous or oversized signatures cannot be verified. Drain without buffering.
        if (invalidSignature) extracted.replaySignature = { name: sourceName, bytes: new ArrayBuffer(0) };
        stream.resume();
        await new Promise((resolve) => stream.once("end", resolve));
        return;
      }
      if (classified?.kind === "signature") {
        extracted.replaySignature = await readSignature(stream, sourceName);
        return;
      }
      if (classified?.kind === "metadata") {
        if (extracted.replayManifest)
          throw new Error(`package contains more than one replay metadata entry: ${sourceName}`);
        Object.assign(extracted, await readMetadata(stream, sourceName));
        return;
      }
      if (extracted.media.length >= MAX_MEDIA_ENTRIES) {
        throw new Error(`package contains more than ${MAX_MEDIA_ENTRIES} media entries`);
      }
      const entryId = `entry-${String(extracted.media.length).padStart(8, "0")}`;
      const destination = path.join(entriesDirectory, entryId);
      if (classified?.kind === "media") {
        const measured = await writeMedia(stream, sourceName, destination);
        extracted.media.push({
          entry_id: entryId,
          source_name: sourceName,
          media_type: classified.mediaType,
          ...measured,
          ...(classified.partIndex === undefined ? {} : { part_index: classified.partIndex })
        });
        return;
      }
      const raw = await readStreamBuffer(stream, MAX_EXTRACTED_ENTRY_BYTES, sourceName);
      const resolved = resolvePlayableMedia(sourceName, bufferToArrayBuffer(raw));
      if (!resolved) return;
      const payload = Buffer.from(new Uint8Array(unwrapGzip(bufferToArrayBuffer(raw))));
      await writeFile(destination, payload, { flag: "wx" });
      extracted.media.push({
        entry_id: entryId,
        source_name: sourceName,
        media_type: resolved.type,
        byte_length: payload.length,
        source_size: raw.length,
        source_sha256: createHash("sha256").update(raw).digest("hex"),
        ...(resolved.partIndex === undefined ? {} : { part_index: resolved.partIndex })
      });
    };
    void processEntry()
      .then(next)
      .catch((error) => extractor.destroy(error));
  });
  const handle = await open(sourcePath, "r");
  const header = Buffer.alloc(2);
  await handle.read(header, 0, 2, 0);
  await handle.close();
  const source = createReadStream(sourcePath);
  if (header[0] === 0x1f && header[1] === 0x8b) {
    await pipeline(source, createGunzip(), extractor);
  } else {
    await pipeline(source, extractor);
  }
  return extracted;
}

async function extractSingleFile(sourcePath, entriesDirectory, sourceSize) {
  const sourceName = path.basename(sourcePath);
  const classified = classify(sourceName);
  if (classified?.kind === "metadata") {
    return { ...(await readMetadata(createReadStream(sourcePath), sourceName)), media: [] };
  }
  if (classified?.kind === "signature") {
    return {
      metadata: null,
      replaySignature:
        sourceSize > MAX_REPLAY_SIGNATURE_BYTES
          ? { name: sourceName, bytes: new ArrayBuffer(0) }
          : await readSignature(createReadStream(sourcePath), sourceName),
      media: []
    };
  }
  const entryId = "entry-00000000";
  const destination = path.join(entriesDirectory, entryId);
  if (classified?.kind === "media") {
    const measured = await writeMedia(createReadStream(sourcePath), sourceName, destination);
    return {
      metadata: null,
      media: [
        {
          entry_id: entryId,
          source_name: sourceName,
          media_type: classified.mediaType,
          ...measured,
          ...(classified.partIndex === undefined ? {} : { part_index: classified.partIndex })
        }
      ]
    };
  }
  const raw = await readFile(sourcePath);
  const resolved = resolvePlayableMedia(sourceName, bufferToArrayBuffer(raw));
  if (!resolved) throw new Error(`unsupported offline recording file: ${sourcePath}`);
  const payload = Buffer.from(new Uint8Array(unwrapGzip(bufferToArrayBuffer(raw))));
  await writeFile(destination, payload, { flag: "wx" });
  return {
    metadata: null,
    media: [
      {
        entry_id: entryId,
        source_name: sourceName,
        media_type: resolved.type,
        byte_length: payload.length,
        source_size: raw.length,
        source_sha256: createHash("sha256").update(raw).digest("hex"),
        ...(resolved.partIndex === undefined ? {} : { part_index: resolved.partIndex })
      }
    ]
  };
}

export class OfflineRecordingStore {
  // ponytail: migration keeps legacy dynamic state; replace with explicit recording manifest types when strict mode is enabled.
  [key: string]: any;

  constructor(root) {
    this.root = root;
  }

  async initialize() {
    await mkdir(this.root, { recursive: true });
    this.canonicalRoot = await realpath(this.root);
  }

  async importRecording(sourcePath) {
    const sourceInfo = await lstat(sourcePath);
    if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile())
      throw new Error("offline recording source must be a regular file");
    const recordingId = nextRecordingId();
    const pendingDirectory = path.join(this.root, `.pending-${recordingId}`);
    const finalDirectory = path.join(this.root, recordingId);
    const entriesDirectory = path.join(pendingDirectory, "entries");
    await mkdir(pendingDirectory, { recursive: false });
    await mkdir(entriesDirectory, { recursive: false });
    try {
      const extracted = isTarPackageName(sourcePath)
        ? await extractTar(sourcePath, entriesDirectory)
        : await extractSingleFile(sourcePath, entriesDirectory, sourceInfo.size);
      // Only the renderer needs the exact signed bytes. Keep them out of the persisted media index.
      const sidecars = {
        replayManifest: "replayManifest" in extracted ? extracted.replayManifest : undefined,
        replaySignature: "replaySignature" in extracted ? extracted.replaySignature : undefined
      };
      if (!extracted.media.length) {
        await rm(pendingDirectory, { recursive: true, force: true });
        if (sidecars.replayManifest || sidecars.replaySignature) {
          return {
            ...sidecars,
            version: 1,
            recording_id: recordingId,
            label: recordingLabel(sourcePath),
            metadata: recordingMetadata(extracted.metadata),
            entries: []
          };
        }
        throw new Error("no supported media entries found in recording package");
      }
      const manifest = buildManifest(recordingId, recordingLabel(sourcePath), extracted);
      await writeFile(path.join(pendingDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
        flag: "wx"
      });
      await rename(pendingDirectory, finalDirectory);
      return { ...manifest, ...sidecars };
    } catch (error) {
      await rm(pendingDirectory, { recursive: true, force: true });
      throw error;
    }
  }

  async resolveEntry(recordingId, entryId) {
    if (!IDENTIFIER_PATTERN.test(recordingId) || !IDENTIFIER_PATTERN.test(entryId)) {
      throw new Error("invalid offline recording identifier");
    }
    const entriesDirectory = path.join(this.root, recordingId, "entries");
    const candidate = path.join(entriesDirectory, entryId);
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("recording entry is not a regular file");
    const canonicalEntries = await realpath(entriesDirectory);
    const canonicalCandidate = await realpath(candidate);
    if (
      !canonicalEntries.startsWith(`${this.canonicalRoot}${path.sep}`) ||
      !canonicalCandidate.startsWith(`${canonicalEntries}${path.sep}`)
    ) {
      throw new Error("recording entry escapes offline storage");
    }
    return canonicalCandidate;
  }

  async resolveEntryDescriptor(recordingId, entryId) {
    const entryPath = await this.resolveEntry(recordingId, entryId);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(this.root, recordingId, "manifest.json"), "utf8"));
    } catch {
      throw new Error("offline recording manifest is invalid");
    }
    const entry = Array.isArray(manifest.entries)
      ? manifest.entries.find((candidate) => candidate?.entry_id === entryId)
      : null;
    const mediaType = entry?.media_type === "part" ? "gua" : entry?.media_type;
    if (!entry || !["mp4", "cast", "gua"].includes(mediaType)) {
      throw new Error("offline recording entry is missing from manifest");
    }
    return { path: entryPath, mediaType };
  }

  async removeRecording(recordingId) {
    if (!IDENTIFIER_PATTERN.test(recordingId)) throw new Error("invalid offline recording identifier");
    const recordingDirectory = path.join(this.root, recordingId);
    let info;
    try {
      info = await lstat(recordingDirectory);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("offline recording is not a directory");
    await rm(recordingDirectory, { recursive: true });
  }

  async listRecordings() {
    const { readdir } = await import("node:fs/promises");
    const manifests = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !IDENTIFIER_PATTERN.test(entry.name)) continue;
      try {
        manifests.push(JSON.parse(await readFile(path.join(this.root, entry.name, "manifest.json"), "utf8")));
      } catch {
        // Ignore incomplete or corrupted recording directories.
      }
    }
    return manifests.sort((left, right) => String(right.recording_id).localeCompare(String(left.recording_id)));
  }
}
