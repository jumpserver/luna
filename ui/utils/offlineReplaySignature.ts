import type { ReplaySignature } from "#online-player/types";
import type { ReplayPartEvidence } from "#online-player/utils/replay";
import { replayPartsIssue } from "#online-player/utils/replay";
import { MAX_REPLAY_MANIFEST_BYTES, MAX_REPLAY_SIGNATURE_BYTES } from "./offlineMedia";

function decodePart(text: unknown) {
  if (typeof text !== "string" || !/^[\w-]+$/.test(text)) throw new Error("Invalid base64url");
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64);
  if (btoa(binary).replaceAll("=", "") !== base64) throw new Error("Noncanonical base64url");
  return Uint8Array.from(binary, (c) => c.codePointAt(0)!);
}

async function sha256(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const invalid = { status: "invalid" } as const;

function readObject(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Record<string, unknown> {
  const value = JSON.parse(decoder.decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a recording object");
  return value;
}

function readClaims(encoded: string) {
  const claims = readObject(decodePart(encoded));
  const { session_id, signed_at, meta_sha256 } = claims;
  if (
    claims.version !== 1 ||
    typeof session_id !== "string" ||
    !session_id ||
    typeof signed_at !== "string" ||
    !/(?:Z|[+-]\d{2}:\d{2})$/.test(signed_at) ||
    !Number.isFinite(Date.parse(signed_at)) ||
    typeof meta_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(meta_sha256)
  )
    throw new Error("Invalid recording claims");
  return { session_id, signed_at, meta_sha256, claims };
}

async function verifyEnvelope(signatureBytes: ArrayBuffer) {
  const [protectedPart, payloadPart, signature, extra] = decoder.decode(signatureBytes).split(".");
  if (!protectedPart || !payloadPart || !signature || extra !== undefined) return;
  const header = readObject(decodePart(protectedPart));
  const { claims, ...details } = readClaims(payloadPart);
  const hasChain = Object.hasOwn(header, "x5c");
  if (
    header.typ !== "JMS-REPLAY" ||
    header.alg !== "PS256" ||
    Object.keys(header).length !== (hasChain ? 4 : 3) ||
    (hasChain && Object.hasOwn(claims, "public_key"))
  )
    return;

  const signer = hasChain
    ? await (await import("./replayCertificate")).verifyRecordingCertificate(header.x5c, details.signed_at)
    : undefined;
  const spki = signer?.spki ?? decodePart(claims.public_key);
  const keyId = await sha256(spki);
  if (header.kid !== keyId) return;
  const pss = { name: "RSA-PSS", saltLength: 32 };
  const key = await crypto.subtle.importKey("spki", spki, { name: pss.name, hash: "SHA-256" }, false, ["verify"]);
  if ((key.algorithm as RsaKeyAlgorithm).modulusLength < 2048) return;
  const message = new TextEncoder().encode(`${protectedPart}.${payloadPart}`);
  if (!(await crypto.subtle.verify(pss, key, decodePart(signature), message))) return;
  return { ...details, algorithm: header.alg, certificate: signer?.certificate, key_id: keyId };
}

function matchRecording(manifest: Record<string, unknown>, parts: ReplayPartEvidence[]): ReplaySignature {
  const { files, size_basis } = manifest;
  if (size_basis !== undefined && size_basis !== "stored") return invalid;
  if (!Array.isArray(files) || !files.length || files.some((file) => !file || typeof file.name !== "string"))
    return invalid;
  const declared = new Set(files.map((file) => file.name));
  if (declared.size !== files.length || parts.some((part) => !declared.has(part.name))) return invalid;
  // Guacamole uses Core's session time directly. Cast and MP4 use date_start
  // for the media clock, which can begin after the session was opened.
  const start = manifest.type === "guacamole" ? manifest.date_start : manifest.session_start;
  return {
    status: "matched",
    session_start: typeof start === "string" ? start : undefined,
    parts_issue: replayPartsIssue(files, parts, size_basis)
  };
}

// "matched" verifies the archive. The player resolves the signer independently.
export async function verifyOfflineReplay(
  manifestName: string,
  manifestBytes: ArrayBuffer,
  signatureName?: string,
  signatureBytes?: ArrayBuffer,
  parts: ReplayPartEvidence[] = []
): Promise<ReplaySignature> {
  try {
    if (manifestBytes.byteLength > MAX_REPLAY_MANIFEST_BYTES) return invalid;
    const manifest = readObject(manifestBytes);
    if (!signatureBytes) return { status: Object.hasOwn(manifest, "signature_version") ? "missing" : "unsigned" };
    if (signatureBytes.byteLength > MAX_REPLAY_SIGNATURE_BYTES) return invalid;
    if (!globalThis.crypto?.subtle) return { status: "error" };
    const details = await verifyEnvelope(signatureBytes);
    if (
      !details ||
      manifestName !== `${details.session_id}.replay.json` ||
      signatureName !== `${details.session_id}.replay.sig`
    )
      return invalid;
    if (details.meta_sha256 !== (await sha256(manifestBytes))) return { status: "modified", ...details };
    if (manifest.signature_version !== 1 || manifest.id !== details.session_id) return invalid;
    const result = matchRecording(manifest, parts);
    return result.status === "matched" ? { ...result, ...details } : result;
  } catch {
    return invalid;
  }
}
