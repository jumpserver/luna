export type ReplayType = "asciicast" | "guacamole" | "mp4" | "parts";

export type ReplayLoadStatus = "idle" | "loading" | "converting" | "ready" | "not-found" | "error";

export interface ReplayCertificate {
  organization: string;
  subject: string;
  issuer: string;
  serial: string;
  not_before: string;
  not_after: string;
  fingerprint: string;
  root_fingerprint: string;
  path: string[];
}

export interface ReplaySignature {
  status: "verified" | "matched" | "unsigned" | "missing" | "invalid" | "modified" | "untrusted" | "error";
  parts_issue?: "checking" | "incomplete" | "size_mismatch" | "hash_mismatch" | "hash_unavailable";
  issuer?: string;
  certificate?: ReplayCertificate;
  session_id?: string;
  session_start?: string;
  algorithm?: string;
  key_id?: string;
  signed_at?: string;
  meta_sha256?: string;
}

export interface Replay {
  id: string;
  src?: string;
  part_size?: number | null;
  part_sha256?: string | null;
  signature?: ReplaySignature;
  manifest?: ReplayPartManifest;
  type?: ReplayType | string;
  status?: string;
  user?: string;
  asset?: string;
  system_user?: string;
  account?: string;
  date_start?: string;
  date_end?: string;
  download_url?: string;
}

export interface ReplaySession {
  type?: { value: string };
  asset?: string;
  asset_id?: string;
  user?: string;
  user_id?: string;
  account?: string;
  date_start?: string;
  protocol?: string;
}

export interface ReplayMarker {
  offsetMs: number;
  label: string;
}

export interface ReplayCommand {
  id?: string;
  input: string;
  timestamp: number;
  atime: string;
  risk_level?: number;
  offsetMs: number;
}

export type ReplayCommandPayload = Pick<ReplayCommand, "timestamp" | "id"> & {
  input?: string;
  risk_level?: number | { value: number; label?: string };
};

export interface ReplayIndexEvent {
  ordinal: number;
  kind: string;
  replay_ms: number;
  part_index: number;
  local_ms: number;
  // Optional in v1 sidecars. False keeps OCR searchable without cluttering the timeline.
  timeline_marker?: boolean;
  timeline_reason?: string;
  ocr: {
    text: string;
    delta_text: string;
    removed_text?: string;
    confidence: number;
  };
}

export interface ReplayIndex {
  schema: "jumpserver.recording-index";
  version: 1;
  session: { id: string };
  source: { duration_ms: number; part_count: number };
  event_count: number;
  events: ReplayIndexEvent[];
}

export interface ReplayPartFile {
  track?: string;
  sha256?: string;
  duration: number;
  end: number;
  name: string;
  size?: number | null;
  start: number;
}

export interface ReplayPartManifest {
  id?: string;
  size_basis?: "stored";
  user?: string;
  asset?: string;
  account?: string;
  type?: string;
  date_start?: string;
  files?: ReplayPartFile[];
}

export interface ReplayPartItem extends Replay {
  name: string;
  sizeLabel: string;
  durationLabel: string;
  partIndex: number;
}

export interface ReplayWatermarkSettings {
  enabled: boolean;
  content: string;
  width: number;
  height: number;
  fontSize: number;
  fontColor: string;
  rotate: number;
}

export interface ReplayPlayerHandle {
  play: () => void;
  pause: () => void;
  seek: (ms: number) => Promise<void>;
  cancelSeek?: () => void;
}

export const REPLAY_SPEEDS = [0.5, 1, 1.5, 2, 4] as const;

export const COMMAND_SEEK_LEAD_MS = 5000;
export const GUACAMOLE_COMMAND_SEEK_LEAD_MS = 10_000;
