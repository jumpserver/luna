import type { Replay, ReplayPartFile, ReplayPartItem } from "#online-player/types";
import type { X11Timeline } from "#online-player/utils/x11Timeline";

import prettyBytes from "pretty-bytes";
import { fetchReplayManifest, fetchReplayPart } from "#online-player/api/replay";
import { isReplayDigest, resolveReplayPartPayload, usesLegacyGzipSize } from "#online-player/utils/replay";
import { formatDurationLabel } from "#online-player/utils/time";
import { resolveX11Timeline } from "#online-player/utils/x11Timeline";

export function useReplayParts(replay: MaybeRefOrGetter<Replay | null>, sessionId: MaybeRefOrGetter<string>) {
  const { locale } = useI18n();
  const parts = ref<ReplayPartItem[]>([]);
  const current = ref<ReplayPartItem | null>(null);
  const x11 = shallowRef<{ timeline: X11Timeline; videoSrc: string }>();
  const loading = ref(false);
  const preparing = ref(false);
  const error = ref("");
  const partType = ref("");
  let activeRequest: AbortController | null = null;

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const pollPart = async (sid: string, file: ReplayPartFile, signal: AbortSignal) => {
    const session = toValue(replay);
    const verified = session?.signature?.status === "verified";
    const legacyGzip = verified && usesLegacyGzipSize(file.name, session.manifest?.size_basis);
    const verifyDigest = verified && isReplayDigest(file.sha256);

    for (let attempt = 0; attempt < 40; attempt++) {
      if (signal.aborted) return;

      const res = await fetchReplayPart(sid, file.name, legacyGzip, verifyDigest);
      if (signal.aborted) return;
      if (res?.status !== "running") return resolveReplayPartPayload(res);
      preparing.value = true;
      await wait(verified && attempt === 0 ? 200 : 3000);
    }
  };

  const fetchSection = async (file: ReplayPartFile, start: Date, partIndex: number, signal: AbortSignal) => {
    const sid = toValue(sessionId);
    if (!sid) return;
    const data = await pollPart(sid, file, signal);
    if (signal.aborted || !data?.src) return;
    parts.value.push({
      ...data,
      id: toValue(replay)?.id || sid,
      name: file.name,
      date_start: Number.isFinite(start.getTime()) ? start.toISOString() : data.date_start,
      sizeLabel: prettyBytes(file.size || 0),
      durationLabel: formatDurationLabel(file.duration || 0, locale.value === "zh"),
      partIndex
    });
  };

  const selectInitialPart = (timeline: X11Timeline | null) => {
    current.value = parts.value[0] ?? null;
    if (!timeline) return;
    const terminal = parts.value.find((part) => part.name === timeline.terminalName);
    const video = parts.value.find((part) => part.name === timeline.videoName);
    if (terminal?.src && video?.src && terminal.type === "asciicast" && video.type === "mp4") {
      current.value = terminal;
      x11.value = { timeline, videoSrc: video.src };
    }
  };

  const load = async () => {
    activeRequest?.abort();
    activeRequest = new AbortController();
    const { signal } = activeRequest;
    parts.value = [];
    current.value = null;
    x11.value = undefined;
    partType.value = "";
    preparing.value = false;
    error.value = "";

    const currentReplay = toValue(replay);
    if (!currentReplay?.src || currentReplay.type !== "parts") {
      loading.value = false;
      return;
    }

    loading.value = true;

    try {
      const manifest = currentReplay.manifest ?? (await fetchReplayManifest(currentReplay.src));
      if (signal.aborted) return;
      partType.value = manifest.type || "";

      // Core returns the session start for every part. X11 can start after
      // the shell, and legacy Guacamole timestamps can use a nonzero origin.
      const files = manifest.files || [];
      const origin = files.reduce(
        (min, file) => (Number.isFinite(file.start) ? Math.min(min, file.start) : min),
        Infinity
      );
      const base = Date.parse(manifest.date_start || currentReplay.date_start || "") - origin;
      const timeline = resolveX11Timeline(files);
      for (const [partIndex, file] of files.entries()) {
        if (signal.aborted) return;
        try {
          await fetchSection(file, new Date(base + file.start), partIndex, signal);
        } catch (cause) {
          // A missing X11 attachment must not hide the terminal audit trail.
          if (file.name !== timeline?.videoName) throw cause;
        }
      }
      if (signal.aborted) return;
      selectInitialPart(timeline);
    } catch (cause) {
      if (signal.aborted) return;
      parts.value = [];
      error.value = cause instanceof Error ? cause.message : String(cause || "");
    } finally {
      if (!signal.aborted) {
        loading.value = false;
        preparing.value = false;
      }
    }
  };

  const selectPart = (item: ReplayPartItem) => {
    if (!item.src || current.value?.src === item.src) return;
    current.value = { ...item };
  };

  watch(
    () => [toValue(replay)?.src, toValue(replay)?.type, toValue(sessionId)],
    () => void load(),
    { immediate: true }
  );

  onBeforeUnmount(() => activeRequest?.abort());

  return {
    parts,
    x11,
    current,
    loading,
    preparing,
    partType,
    error,
    selectPart
  };
}
