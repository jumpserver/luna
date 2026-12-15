import type { Replay, ReplayPartFile, ReplayPartItem } from "#online-player/types";
import type { X11Timeline } from "#online-player/utils/x11Timeline";

import prettyBytes from "pretty-bytes";
import { fetchReplayManifest, fetchReplayPart } from "#online-player/api/replay";
import { resolveReplayPartPayload } from "#online-player/utils/replay";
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

  const fetchSection = async (file: ReplayPartFile, start: Date, partIndex: number, signal: AbortSignal) => {
    const sid = toValue(sessionId);
    if (!sid) return;

    for (let attempt = 0; attempt < 40; attempt++) {
      if (signal.aborted) return;

      const res = await fetchReplayPart(sid, file.name);
      if (signal.aborted) return;
      const data = resolveReplayPartPayload(res);

      if (res?.status === "running") {
        preparing.value = true;
        await wait(3000);
        continue;
      }

      if (!data?.src) return;

      const item: ReplayPartItem = {
        ...data,
        id: toValue(replay)?.id || sid,
        name: file.name,
        date_start: Number.isFinite(start.getTime()) ? start.toISOString() : data.date_start,
        sizeLabel: prettyBytes(file.size || 0),
        durationLabel: formatDurationLabel(file.duration || 0, locale.value === "zh"),
        partIndex
      };

      parts.value.push(item);
      return;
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
      const manifest = await fetchReplayManifest(currentReplay.src);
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
      current.value = parts.value[0] ?? null;
      if (timeline) {
        const terminal = parts.value.find((part) => part.name === timeline.terminalName);
        const video = parts.value.find((part) => part.name === timeline.videoName);
        if (terminal?.src && video?.src && terminal.type === "asciicast" && video.type === "mp4") {
          current.value = terminal;
          x11.value = { timeline, videoSrc: video.src };
        }
      }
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
