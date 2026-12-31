import type {
  Replay,
  ReplayCommand,
  ReplayCommandPayload,
  ReplayLoadStatus,
  ReplayPartFile,
  ReplaySignature
} from "#online-player/types";
import { COMMAND_SEEK_LEAD_MS, GUACAMOLE_COMMAND_SEEK_LEAD_MS } from "#online-player/types";
import { formatClock, toStartMs } from "#online-player/utils/time";

export type ReplayPollDecision = "ready" | "not-found" | "converting";
export type ReplayOverlayKind = "blocked" | "converting" | "not-found" | "error" | null;
export type ReplayRailTab = "parts" | "commands" | "index" | "markers";

export const REPLAY_POLL_MAX_MS = 120_000;
export const REPLAY_POLL_START_DELAY_MS = 2000;
export const REPLAY_POLL_MAX_DELAY_MS = 8000;

const ABSOLUTE_URL = /^[a-z][a-z\d+\-.]*:\/\//i;

export function commandSeekLeadMs(type?: string) {
  return type === "guacamole" ? GUACAMOLE_COMMAND_SEEK_LEAD_MS : COMMAND_SEEK_LEAD_MS;
}

export function nextReplayPollDelay(delay: number, maxDelay = REPLAY_POLL_MAX_DELAY_MS) {
  return Math.min(delay * 2, maxDelay);
}

export function decideReplayPoll(
  data: { error?: string; type?: string } | null | undefined,
  elapsedMs: number,
  maxMs = REPLAY_POLL_MAX_MS
): ReplayPollDecision {
  if (data?.error) return "not-found";
  if (data?.type) return "ready";
  if (elapsedMs >= maxMs) return "not-found";
  return "converting";
}

export function isReplayApiPath(src: string) {
  if (!src) return false;
  return /(?:^|\/)api\//.test(pathnameOf(src));
}

export function replayRequestOrgId(search = "") {
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return query.get("oid") || query.get("org") || undefined;
}

export function usesLegacyGzipSize(name: string, sizeBasis?: string) {
  return sizeBasis === undefined && name.endsWith(".part.gz");
}

export function matchesReplaySize(
  declared: number | null | undefined,
  actual: number | null | undefined,
  legacyGzip: boolean
) {
  if (declared == null) return false;
  // Older Guacamole manifests declare the original length. ISIZE only contains
  // the low 32 bits, while Electron can also report the full decoded length.
  return (
    Number.isSafeInteger(declared) &&
    declared > 0 &&
    (actual === declared || (legacyGzip && actual === declared % 2 ** 32))
  );
}

export function isReplayDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

export interface ReplayPartEvidence {
  name: string;
  part_size?: number | null;
  part_sha256?: string | null;
  uncompressedSize?: number;
}

// Compare only measured bytes with the signed manifest. A missing digest must
// not conceal a different part whose size or content is known to be wrong.
export function replayPartsIssue(
  files: Pick<ReplayPartFile, "name" | "size" | "sha256">[] | undefined,
  parts: ReplayPartEvidence[],
  sizeBasis?: string
): ReplaySignature["parts_issue"] {
  if (!files?.length || files.length !== parts.length) return "incomplete";
  const remaining = new Map(files.map((file) => [file.name, file]));
  let unavailable = false;
  for (const part of parts) {
    const file = remaining.get(part.name);
    if (!file) return "incomplete";
    remaining.delete(part.name);
    const legacyGzip = usesLegacyGzipSize(part.name, sizeBasis);
    const size = legacyGzip ? (part.uncompressedSize ?? part.part_size) : part.part_size;
    // Old Guacamole writers could omit the decoded length. The digest still covers the stored bytes.
    const checkSize = !legacyGzip || file.size != null;
    if (checkSize && !matchesReplaySize(file.size, size, legacyGzip)) return "size_mismatch";
    if (!isReplayDigest(file.sha256) || !isReplayDigest(part.part_sha256)) unavailable = true;
    else if (file.sha256.toLowerCase() !== part.part_sha256.toLowerCase()) return "hash_mismatch";
  }
  return unavailable ? "hash_unavailable" : undefined;
}

export function resolveReplayPartPayload(
  res: (Replay & { resp?: { data?: Replay }; error?: string }) | null | undefined
): Replay | null {
  if (!res) return null;
  if (res.type) return res;
  if (res.resp?.data) return res.resp.data;
  return res.src ? res : null;
}

export function mapReplayCommands(results: ReplayCommandPayload[], dateStart?: string) {
  const startMs = toStartMs(dateStart);
  return results.map((item) => {
    const offsetMs = Math.max(0, item.timestamp * 1000 - startMs);
    return {
      ...item,
      input: item.input || "",
      risk_level: typeof item.risk_level === "number" ? item.risk_level : item.risk_level?.value,
      offsetMs,
      atime: formatClock(offsetMs)
    } satisfies ReplayCommand;
  });
}

function pathnameOf(src: string) {
  if (ABSOLUTE_URL.test(src) || src.startsWith("//")) {
    try {
      return new URL(src, "https://placeholder.local").pathname;
    } catch {
      return src;
    }
  }

  const suffixStart = src.search(/[?#]/);
  return suffixStart === -1 ? src : src.slice(0, suffixStart);
}

export function initialRailTab(hasParts: boolean, hasIndex = false): ReplayRailTab {
  return hasIndex ? "index" : hasParts ? "parts" : "commands";
}

export function resolveReplayOverlay(state: {
  blocked?: boolean;
  status: ReplayLoadStatus;
  partsPreparing?: boolean;
  isParts?: boolean;
  partsEmpty?: boolean;
  partsLoading?: boolean;
  unsupported?: boolean;
}): ReplayOverlayKind {
  if (state.blocked) return "blocked";
  if (state.status === "loading" || state.status === "converting" || state.partsPreparing || state.partsLoading) {
    return "converting";
  }
  if (state.status === "not-found") return "not-found";
  if (state.status === "error" || state.unsupported) return "error";
  if (state.isParts && !state.partsLoading && state.partsEmpty) return "error";
  return null;
}

export function shouldShowReplayRail(state: {
  overlay?: boolean;
  isParts?: boolean;
  commandCount?: number;
  commandsLoading?: boolean;
  commandsError?: boolean;
  indexAvailable?: boolean;
  indexLoading?: boolean;
  indexError?: boolean;
}) {
  if (state.overlay) return false;
  if (state.isParts) return true;
  return Boolean(
    state.commandCount ||
    state.commandsLoading ||
    state.commandsError ||
    state.indexAvailable ||
    state.indexLoading ||
    state.indexError
  );
}
