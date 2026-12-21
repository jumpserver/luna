interface TrackFile {
  name?: string;
  track?: string;
  start?: number;
  end?: number;
  duration?: number;
}

export type X11View = "terminal" | "x11" | "split";
export type X11Timeline = NonNullable<ReturnType<typeof resolveX11Timeline>>;

export function resolveX11Timeline(files?: TrackFile[]) {
  if (!Array.isArray(files) || files.length !== 2) return null;
  if (
    files.some(
      (file) =>
        typeof file?.name !== "string" ||
        ![file.start, file.end, file.duration].every((time) => time == null || Number.isSafeInteger(time))
    )
  )
    return null;

  // Old KoKo manifests have no track fields. Only match the original pair
  // from a single session, never two ordinary consecutive video segments.
  const legacy = files.every((file) => !file.track);
  const terminal = files.find((file) => (legacy ? file.name?.endsWith(".0.part.cast.gz") : file.track === "terminal"));
  const video = files.find((file) => (legacy ? file.name?.endsWith(".1.part.mp4") : file.track === "x11"));
  if (!terminal?.name || !video?.name || terminal.name === video.name) return null;
  if (legacy && terminal.name.replace(/\.0\.part\.cast\.gz$/, ".1.part.mp4") !== video.name) return null;

  const start = terminal.start ?? 0;
  const videoStartMs = (video.start ?? 0) - start;
  const terminalEndMs = terminal.duration ?? (terminal.end ?? Number.NaN) - start;
  const videoEndMs = video.duration == null ? (video.end ?? Number.NaN) - start : videoStartMs + video.duration;
  if (![videoStartMs, terminalEndMs, videoEndMs].every(Number.isSafeInteger)) return null;
  if (videoStartMs < 0 || terminalEndMs < 0 || videoEndMs <= videoStartMs) return null;

  return {
    terminalName: terminal.name,
    videoName: video.name,
    terminalEndMs,
    videoStartMs,
    videoEndMs,
    durationMs: Math.max(terminalEndMs, videoEndMs)
  };
}
