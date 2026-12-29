import type { ReplaySignature } from "#online-player/types";
import type { ReplayPartEvidence } from "#online-player/utils/replay";
import type { X11Timeline } from "#online-player/utils/x11Timeline";
import type { OfflineRecordingManifest } from "~/composables/useOfflineRecording";
import type { ArchivedRecordingEntry } from "~/utils/browserRecordingArchive";
import type { OfflineMediaStream, OfflineMediaType, ReplaySidecar } from "~/utils/offlineMedia";
import { gunzipSync } from "fflate";
import { resolveX11Timeline } from "#online-player/utils/x11Timeline";
import {
  digestRecordingSource,
  importRecordingArchive,
  removeRecordingArchive,
  streamArchiveEntry
} from "~/utils/browserRecordingArchive";
import {
  assignPartTotals,
  basename,
  classifyOfflineName,
  isGzipBuffer,
  isTarBuffer,
  isTarPackageName,
  MAX_REPLAY_MANIFEST_BYTES,
  MAX_REPLAY_SIGNATURE_BYTES,
  openOfflineMediaStream,
  readOfflineMediaHeader,
  resolvePlayableMedia,
  stripOfflineExtension,
  stripReplayJsonExtension,
  unwrapGzip
} from "~/utils/offlineMedia";
import { verifyOfflineReplay } from "~/utils/offlineReplaySignature";
import { resolveReplayWallClock } from "~/utils/replayWallClock";

export type VideoPlayerItemType = OfflineMediaType;

export interface VideoPlayerMeta {
  id?: string;
  account?: string;
  user?: string;
  asset?: string;
  protocol?: string;
  login_from?: string;
  remote_addr?: string;
  command_amount?: number;
  signature_version?: number;
  date_end?: string;
  date_start?: string;
  duration?: string;
  files?: VideoPlayerFileMeta[];
}

export interface VideoPlayerFileMeta {
  name?: string;
  sha256?: string;
  track?: string;
  start?: number;
  end?: number;
  duration?: number;
}

interface EffectiveItemMeta extends VideoPlayerMeta {
  fileStart?: number;
  fileEnd?: number;
  fileDuration?: number;
}

export interface VideoPlayerItem extends ReplayPartEvidence {
  id: string;
  source: string;
  type: VideoPlayerItemType;
  meta: VideoPlayerMeta;
  signature?: ReplaySignature;
  recordingId: string;
  recordingLabel: string;
  partIndex?: number;
  partTotal?: number;
  castData?: string;
  recordingBlob?: Blob;
  recordingEntry?: ArchivedRecordingEntry;
  x11?: { video: VideoPlayerItem; timeline: X11Timeline };
}

interface ParseResult {
  items: VideoPlayerItem[];
}

function createId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason || new DOMException("Recording import cancelled.", "AbortError");
}

export function classifyVideoPlayerEntry(fileName: string) {
  return classifyOfflineName(fileName).kind;
}

interface RecordingFiles {
  parts: VideoPlayerItem[];
  manifests: ReplaySidecar[];
  signatures: ReplaySidecar[];
}

function groupSidecars(items: VideoPlayerItem[], files: ReplaySidecar[], archive: boolean) {
  const groups = new Map<string, RecordingFiles>();
  for (const item of items) {
    const stem = archive ? "" : stripOfflineExtension(item.name);
    if (!groups.has(stem)) groups.set(stem, { parts: [], manifests: [], signatures: [] });
    groups.get(stem)!.parts.push(item);
  }
  for (const file of files) {
    const isSignature = classifyVideoPlayerEntry(file.name) === "signature";
    const stem = isSignature ? file.name.slice(0, -".replay.sig".length) : stripReplayJsonExtension(file.name);
    const group = groups.get(archive ? "" : stem);
    if (group) (isSignature ? group.signatures : group.manifests).push(file);
  }
  return groups.values();
}

// Never accept a verification result from fields in the imported metadata.
function checkRecording({ parts, manifests, signatures }: RecordingFiles): ReplaySignature | Promise<ReplaySignature> {
  const manifest = manifests[0];
  const sig = signatures[0];
  if (!sig && manifests.length > 1) {
    const expected = manifests.some(({ bytes }) => Object.hasOwn(safeParseJson(bytes) ?? {}, "signature_version"));
    return { status: expected ? "missing" : "unsigned" };
  }
  if (!manifest || manifests.length > 1 || signatures.length > 1) return { status: "invalid" };
  return verifyOfflineReplay(manifest.name, manifest.bytes, sig?.name, sig?.bytes, parts);
}

async function checkSidecars(items: VideoPlayerItem[], files: ReplaySidecar[], archive = false) {
  if (!items.length || !files.length) return;
  for (const group of groupSidecars(items, files, archive)) {
    if (!group.manifests.length && !group.signatures.length) continue;
    const result = await checkRecording(group);
    for (const item of group.parts) item.signature = result;
  }
}

function indexReplayMeta(map: Map<string, VideoPlayerMeta>, fileName: string, meta: VideoPlayerMeta | null) {
  if (!meta) return;
  const stem = stripReplayJsonExtension(fileName);
  if (meta.id && !map.has(meta.id)) map.set(meta.id, meta);
  if (stem) map.set(stem, meta);
}

function desktopReplayMeta(kind: "metadata" | "signature", manifest: OfflineRecordingManifest) {
  if (kind === "signature") return null;
  return manifest.replayManifest ? safeParseJson(manifest.replayManifest.bytes) : manifest.metadata;
}

function lookupReplayMeta(map: Map<string, VideoPlayerMeta>, mediaName: string) {
  return map.get(stripOfflineExtension(mediaName)) || null;
}

function safeParseJson(buffer: ArrayBuffer): VideoPlayerMeta | null {
  try {
    const text = new TextDecoder("utf-8").decode(new Uint8Array(buffer));
    const meta = JSON.parse(text) as VideoPlayerMeta;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
    if (
      meta?.files &&
      (!Array.isArray(meta.files) || meta.files.some((file) => !file || typeof file.name !== "string"))
    ) {
      return null;
    }
    return meta;
  } catch {
    return null;
  }
}

function formatMillisDuration(millis?: number) {
  if (!millis || millis < 0) return undefined;

  const totalSeconds = Math.floor(millis / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return `${hours}:${`${minutes}`.padStart(2, "0")}:${`${seconds}`.padStart(2, "0")}`;
}

// Only pair entries from one archive. The terminal owns the shared recording lifetime.
function pairX11Tracks(items: VideoPlayerItem[], files?: VideoPlayerFileMeta[]) {
  if (items.length !== 2) return items;
  const timeline = resolveX11Timeline(files);
  if (!timeline) return items;
  const terminal = items.find((item) => item.type === "cast" && item.name === timeline.terminalName);
  const video = items.find((item) => item.type === "mp4" && item.name === timeline.videoName);
  if (!terminal || !video) return items;

  terminal.x11 = { video, timeline };
  terminal.meta.duration = formatMillisDuration(timeline.durationMs);
  if (timeline.videoEndMs > timeline.terminalEndMs) terminal.meta.date_end = video.meta.date_end;
  return [terminal];
}

function resolveItemMeta(meta: VideoPlayerMeta | null, entryName: string): EffectiveItemMeta {
  if (!meta) return {};

  const entryBaseName = basename(entryName);
  const fileMeta = meta.files?.find((file) => {
    const fileBaseName = file.name ? basename(file.name) : "";

    return fileBaseName === entryBaseName || file.name === entryName;
  });

  // files[].start/end are Guacamole recording-clock milliseconds, not Unix epoch.
  const wall = resolveReplayWallClock(meta.date_start, fileMeta, meta.files);

  return {
    ...meta,
    date_start: wall.date_start || meta.date_start,
    date_end: wall.date_end || meta.date_end,
    duration: formatMillisDuration(fileMeta?.duration) || meta.duration,
    fileStart: fileMeta?.start,
    fileEnd: fileMeta?.end,
    fileDuration: fileMeta?.duration
  };
}

function toMp4Url(buffer: ArrayBuffer) {
  const blob = new Blob([new Uint8Array(buffer)], { type: "video/mp4" });
  return URL.createObjectURL(blob);
}

function decodeCastBuffer(buffer: ArrayBuffer) {
  try {
    const bytes = new Uint8Array(buffer);
    const output = isGzipBuffer(buffer) ? gunzipSync(bytes) : bytes;
    return new TextDecoder("utf-8").decode(output);
  } catch {
    return null;
  }
}

function withPartIndex(item: VideoPlayerItem, partIndex?: number): VideoPlayerItem {
  if (partIndex == null) return item;

  item.partIndex = partIndex + 1;
  return item;
}

export async function releaseBrowserVideoPlayerItems(removed: VideoPlayerItem[], retained: VideoPlayerItem[] = []) {
  const retainedArchives = new Set(retained.map((item) => item.recordingEntry?.archiveId));
  const retainedSources = new Set(retained.map((item) => item.source));
  const archives = new Set<string>();
  for (const item of removed) {
    if (item.source.startsWith("blob:") && !retainedSources.has(item.source)) URL.revokeObjectURL(item.source);
    const archiveId = item.recordingEntry?.archiveId;
    if (archiveId && !retainedArchives.has(archiveId)) archives.add(archiveId);
  }
  await Promise.allSettled([...archives].map((id) => removeRecordingArchive(id)));
}

async function readReplayMeta(
  input: OfflineMediaStream,
  remainingBytes: number,
  signed: boolean,
  signal?: AbortSignal
) {
  const stream = signed ? input.stream() : await openOfflineMediaStream(input);
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      throwIfAborted(signal);
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > remainingBytes) throw new Error("Recording archive metadata exceeds the 16 MiB limit.");
      chunks.push(result.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new Blob(chunks).arrayBuffer();
}

async function parseSingleBlob(
  file: File,
  header: ArrayBuffer,
  meta: VideoPlayerMeta | null,
  signed: boolean,
  signal?: AbortSignal
): Promise<VideoPlayerItem | null> {
  const resolved = resolvePlayableMedia(file.name, header);
  if (!resolved) return null;

  // Casts and compressed MP4 already need their raw bytes for playback.
  // Reuse that read and stream the digest for the other media types.
  const compressedVideo = resolved.type === "mp4" && isGzipBuffer(await file.slice(0, 2).arrayBuffer());
  const raw = resolved.type === "cast" || compressedVideo ? await file.arrayBuffer() : undefined;
  const item: VideoPlayerItem = {
    id: createId(file.name),
    name: basename(file.name),
    source: "",
    type: resolved.type,
    part_size: file.size,
    part_sha256: signed ? await digestRecordingSource(raw ?? file, signal) : undefined,
    recordingId: createId(file.name),
    recordingLabel: stripOfflineExtension(file.name),
    meta: resolveItemMeta(meta, file.name)
  };

  if (resolved.type === "cast") {
    const castData = raw && decodeCastBuffer(raw);
    if (!castData) return null;
    item.castData = castData;
  } else if (resolved.type === "mp4") {
    item.source = raw ? toMp4Url(unwrapGzip(raw)) : URL.createObjectURL(file);
  } else {
    item.recordingBlob = file;
    if (file.name.endsWith(".part.gz") && file.size >= 18 && isGzipBuffer(await file.slice(0, 2).arrayBuffer())) {
      item.uncompressedSize = new DataView(await file.slice(-4).arrayBuffer()).getUint32(0, true);
    }
  }
  return withPartIndex(item, resolved.partIndex);
}

async function readArchiveSidecars(entries: ArchivedRecordingEntry[], signal?: AbortSignal) {
  const metas: VideoPlayerMeta[] = [];
  const metaByKey = new Map<string, VideoPlayerMeta>();
  const sidecars: ReplaySidecar[] = [];
  const signatures = entries.filter((entry) => classifyVideoPlayerEntry(entry.name) === "signature");
  for (const entry of signatures) {
    const bytes =
      entry.size <= MAX_REPLAY_SIGNATURE_BYTES && signatures.length === 1
        ? await new Response(streamArchiveEntry(entry, signal)).arrayBuffer()
        : new ArrayBuffer(0);
    sidecars.push({ name: basename(entry.name), bytes });
  }
  let metadataBytes = 0;
  for (const entry of entries) {
    throwIfAborted(signal);
    if (classifyVideoPlayerEntry(entry.name) !== "metadata") continue;
    const bytes = await readReplayMeta(
      { stream: () => streamArchiveEntry(entry, signal) },
      MAX_REPLAY_MANIFEST_BYTES - metadataBytes,
      signatures.length > 0,
      signal
    );
    metadataBytes += bytes.byteLength;
    sidecars.push({ name: basename(entry.name), bytes });
    const meta = safeParseJson(bytes);
    if (meta) {
      metas.push(meta);
      indexReplayMeta(metaByKey, entry.name, meta);
    }
  }
  return { metas, metaByKey, sidecars };
}

async function parseArchiveFile(file: File, signal?: AbortSignal): Promise<ParseResult> {
  const archive = await importRecordingArchive(file, signal);
  try {
    const entries = archive.entries.filter(
      (entry) => !entry.name.split("/").some((segment) => segment === "__MACOSX" || segment.startsWith("._"))
    );
    const { metas, metaByKey, sidecars } = await readArchiveSidecars(entries, signal);
    const items: VideoPlayerItem[] = [];
    for (const entry of entries) {
      throwIfAborted(signal);
      const kind = classifyVideoPlayerEntry(entry.name);
      if (kind === "metadata" || kind === "signature" || kind === "index") continue;
      const header = await readOfflineMediaHeader({ stream: () => streamArchiveEntry(entry, signal) });
      const resolved = resolvePlayableMedia(entry.name, header);
      if (!resolved) continue;
      const meta = lookupReplayMeta(metaByKey, entry.name) || (metas.length === 1 ? metas[0]! : null);
      items.push(
        withPartIndex(
          {
            id: `${archive.archiveId}:${entry.entryId}`,
            name: basename(entry.name),
            source: "",
            recordingEntry: entry,
            part_size: entry.size,
            part_sha256: entry.sha256,
            uncompressedSize: entry.uncompressedSize,
            type: resolved.type,
            meta: resolveItemMeta(meta, entry.name),
            recordingId: archive.archiveId,
            recordingLabel: stripOfflineExtension(file.name)
          },
          resolved.partIndex
        )
      );
    }

    throwIfAborted(signal);
    assignPartTotals(
      items,
      metas.flatMap((meta) => meta.files || [])
    );
    await checkSidecars(items, sidecars, true);
    if (!items.length) await removeRecordingArchive(archive.archiveId);
    return { items: pairX11Tracks(items, metas.length === 1 ? metas[0]?.files : undefined) };
  } catch (error) {
    await removeRecordingArchive(archive.archiveId);
    throw error;
  }
}

async function collectFiles(files: File[], signal?: AbortSignal) {
  const metaByKey = new Map<string, VideoPlayerMeta>();
  const sidecars: ReplaySidecar[] = [];
  const archives: File[] = [];
  const mediaFiles: Array<{ file: File; header: ArrayBuffer }> = [];
  const signedStems = new Set(
    files
      .filter((file) => classifyVideoPlayerEntry(file.name) === "signature")
      .map((file) => basename(file.name).slice(0, -".replay.sig".length))
  );

  for (const file of files) {
    throwIfAborted(signal);
    const fileName = basename(file.name);
    const kind = classifyVideoPlayerEntry(fileName);
    if (kind === "index") continue;
    if (kind === "signature") {
      sidecars.push({
        name: fileName,
        bytes: file.size <= MAX_REPLAY_SIGNATURE_BYTES ? await file.arrayBuffer() : new ArrayBuffer(0)
      });
      continue;
    }
    const header = await readOfflineMediaHeader(file);

    if (isTarBuffer(header) || isTarPackageName(fileName)) {
      archives.push(file);
      continue;
    }

    if (kind === "metadata") {
      const signed = signedStems.has(stripReplayJsonExtension(fileName));
      const bytes = await readReplayMeta(file, MAX_REPLAY_MANIFEST_BYTES, signed, signal);
      sidecars.push({ name: fileName, bytes });
      indexReplayMeta(metaByKey, fileName, safeParseJson(bytes));

      continue;
    }

    mediaFiles.push({ file, header });
  }
  return { archives, mediaFiles, metaByKey, signedStems, sidecars };
}

async function parseFiles(files: File[], signal?: AbortSignal) {
  const items: VideoPlayerItem[] = [];
  const looseItems: VideoPlayerItem[] = [];
  const { archives, mediaFiles, metaByKey, signedStems, sidecars } = await collectFiles(files, signal);

  try {
    for (const archive of archives) {
      throwIfAborted(signal);
      items.push(...(await parseArchiveFile(archive, signal)).items);
    }

    for (const { file, header } of mediaFiles) {
      throwIfAborted(signal);
      const meta = lookupReplayMeta(metaByKey, file.name);
      const signed = signedStems.has(stripOfflineExtension(file.name));
      const item = await parseSingleBlob(file, header, meta, signed, signal);
      if (item) looseItems.push(item);
    }

    await checkSidecars(looseItems, sidecars);
    assignPartTotals(looseItems);
    items.push(...looseItems);
    throwIfAborted(signal);
    return items;
  } catch (error) {
    await releaseBrowserVideoPlayerItems([...items, ...looseItems]);
    throw error;
  }
}

export function useVideoPlayerParser() {
  const { getEntryUrl, importRecording, removeRecording } = useOfflineRecording();

  async function readDesktopItems(manifest: OfflineRecordingManifest) {
    const clocks = manifest.entries.map((item) => ({
      name: item.source_name,
      track: item.track,
      start: item.start_ms,
      end: item.end_ms,
      duration: item.duration_ms
    }));

    const importedItems = await Promise.all(
      manifest.entries.map(async (entry): Promise<VideoPlayerItem> => {
        const source = await getEntryUrl(manifest.recording_id, entry.entry_id);
        const wall = resolveReplayWallClock(
          manifest.metadata.date_start,
          { start: entry.start_ms, end: entry.end_ms, duration: entry.duration_ms },
          clocks
        );
        const entryMeta: VideoPlayerMeta = {
          ...manifest.metadata,
          date_start: wall.date_start || manifest.metadata.date_start,
          date_end: wall.date_end || manifest.metadata.date_end,
          duration: formatMillisDuration(entry.duration_ms) || manifest.metadata.duration
        };
        const mediaType: VideoPlayerItemType =
          entry.media_type === "mp4" || entry.media_type === "cast" || entry.media_type === "gua"
            ? entry.media_type
            : "gua";

        return {
          id: `${manifest.recording_id}:${entry.entry_id}`,
          name: entry.source_name,
          part_size: entry.source_size ?? entry.byte_length,
          part_sha256: entry.source_sha256,
          uncompressedSize: entry.byte_length,
          source,
          type: mediaType,
          meta: entryMeta,
          recordingId: manifest.recording_id,
          recordingLabel: manifest.label,
          partIndex: entry.part_index == null ? undefined : entry.part_index + 1,
          partTotal: entry.part_total
        };
      })
    );
    return { importedItems, clocks };
  }

  async function parsePaths(filePaths: string[]) {
    const items: VideoPlayerItem[] = [];
    const importedRecordingIds: string[] = [];
    const sidecars: ReplaySidecar[] = [];
    const metaByKey = new Map<string, VideoPlayerMeta>();
    const looseItems: VideoPlayerItem[] = [];

    try {
      for (const filePath of filePaths) {
        const kind = classifyVideoPlayerEntry(filePath);
        if (kind === "index") continue;
        const manifest = await importRecording(filePath);
        const attached = [manifest.replayManifest, manifest.replaySignature].filter(
          (file): file is ReplaySidecar => !!file
        );
        if (kind === "metadata" || kind === "signature") {
          sidecars.push(...attached);
          indexReplayMeta(metaByKey, filePath, desktopReplayMeta(kind, manifest));
          continue;
        }

        importedRecordingIds.push(manifest.recording_id);
        const { importedItems, clocks } = await readDesktopItems(manifest);
        if (isTarPackageName(filePath)) await checkSidecars(importedItems, attached, true);
        else looseItems.push(...importedItems);
        items.push(...pairX11Tracks(importedItems, clocks));
      }

      for (const item of looseItems) {
        const meta = lookupReplayMeta(metaByKey, item.name);
        if (meta) item.meta = resolveItemMeta(meta, item.name);
      }
      await checkSidecars(looseItems, sidecars);
      return items;
    } catch (error) {
      // 多文件导入应当表现为一次事务。后面的文件失败时，
      // 清理本次已经成功提交的录像，避免留下用户看不到的缓存。
      await Promise.allSettled(importedRecordingIds.map((recordingId) => removeRecording(recordingId)));
      throw error;
    }
  }

  return {
    parseFiles,
    parsePaths
  };
}
