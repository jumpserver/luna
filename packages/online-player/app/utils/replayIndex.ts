import type { ReplayCommand, ReplayIndex, ReplayIndexEvent, ReplayMarker } from "#online-player/types";

export function isReplayIndex(value: unknown, sessionId: string): value is ReplayIndex {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<ReplayIndex>;
  if (data.schema !== "jumpserver.recording-index" || data.version !== 1 || data.session?.id !== sessionId) {
    return false;
  }
  if (!Number.isSafeInteger(data.source?.duration_ms) || !Number.isSafeInteger(data.source?.part_count)) {
    return false;
  }
  if ((data.source?.duration_ms || 0) < 0 || (data.source?.part_count || 0) < 1 || !Array.isArray(data.events)) {
    return false;
  }
  if (data.event_count !== data.events.length) return false;
  return data.events.every(
    (event) =>
      Number.isSafeInteger(event?.ordinal) &&
      typeof event?.kind === "string" &&
      Number.isSafeInteger(event?.replay_ms) &&
      event.replay_ms >= 0 &&
      event.replay_ms <= data.source!.duration_ms &&
      Number.isSafeInteger(event?.part_index) &&
      event.part_index >= 0 &&
      event.part_index < data.source!.part_count &&
      Number.isSafeInteger(event?.local_ms) &&
      event.local_ms >= 0 &&
      (event.timeline_marker === undefined || typeof event.timeline_marker === "boolean") &&
      (event.timeline_reason === undefined || typeof event.timeline_reason === "string") &&
      typeof event?.ocr?.text === "string" &&
      typeof event?.ocr?.delta_text === "string" &&
      Number.isFinite(event?.ocr?.confidence)
  );
}

export function eventMatchesQuery(event: ReplayIndexEvent, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [event.ocr.text, event.ocr.delta_text, event.ocr.removed_text || ""].some((value) =>
    value.toLocaleLowerCase().includes(needle)
  );
}

export function eventExcerpt(event: ReplayIndexEvent, query = "") {
  const candidates = [event.ocr.delta_text, event.ocr.text, event.ocr.removed_text || ""];
  const needle = query.trim().toLocaleLowerCase();
  const source = needle
    ? candidates.find((item) => item.toLocaleLowerCase().includes(needle)) || candidates[0] || ""
    : candidates.find((item) => item.trim()) || "";
  const collapsed = source.replace(/\s+/g, " ").trim();
  const at = needle ? collapsed.toLocaleLowerCase().indexOf(needle) : -1;
  const start = at > 35 ? at - 35 : 0;
  const prefix = start > 0 ? "…" : "";
  const snippet = collapsed.slice(start, start + 150);
  return `${prefix}${snippet}${start + 150 < collapsed.length ? "…" : ""}`;
}

export function eventPositionMs(event: ReplayIndexEvent, isParts: boolean, activePartIndex?: number) {
  if (!isParts) return event.replay_ms;
  return event.part_index === activePartIndex ? event.local_ms : null;
}

export function visibleIndexMarkers(events: ReplayIndexEvent[], limit = 200) {
  return sampleTimelineMarkers(
    events.filter((event) => event.timeline_marker !== false),
    limit
  );
}

export function sampleTimelineMarkers<T>(events: T[], limit = 200) {
  const stride = Math.max(1, Math.ceil(events.length / limit));
  return stride === 1 ? events : events.filter((_, index) => index % stride === 0);
}

export function visibleCommandTicks(
  commands: ReplayCommand[],
  markers: ReplayMarker[],
  dateStart?: string,
  databaseWorkbench = false
) {
  const startMs = Date.parse(dateStart || "");
  if (!markers.length || !Number.isFinite(startMs)) return commands;

  // Core stores command timestamps in whole seconds. Only a unique command in
  // that wall-clock second can be represented by a visible recording marker.
  const key = (timestamp: number, text: string) =>
    `${Math.floor(timestamp)}\n${databaseWorkbench ? text.trim().replace(/\s+/g, " ") : text}`;
  const candidates = new Map<string, ReplayCommand | null>();
  for (const command of commands) {
    const id = key(command.timestamp, command.input);
    candidates.set(id, candidates.has(id) ? null : command);
  }
  const covered = new Set<ReplayCommand>();
  for (const marker of markers) {
    const label = databaseWorkbench ? marker.label.replace(/^[\p{L}\p{N}_.$-]+ > /u, "") : marker.label;
    if (!label.trim()) continue;
    const command = candidates.get(key((startMs + marker.offsetMs) / 1000, label));
    if (
      command &&
      (command.risk_level || 0) < 4 &&
      (Number.isInteger(command.timestamp) || Math.abs(command.offsetMs - marker.offsetMs) < 1)
    ) {
      covered.add(command);
    }
  }
  return commands.filter((command) => !covered.has(command));
}
