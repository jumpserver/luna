import type { ReplayCertificate } from "#online-player/types";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Certificate, CertificateChainValidationEngine, ECPublicKey, getCrypto, RSAPublicKey } from "pkijs";

function decodeDer(encoded: string) {
  const binary = atob(encoded);
  if (!binary || btoa(binary) !== encoded) throw new Error("Invalid certificate encoding");
  return Uint8Array.from(binary, (c) => c.codePointAt(0)!);
}

function attribute(cert: Certificate, oid: string): string {
  const fields = cert.subject.typesAndValues.filter((field) => field.type === oid);
  const value = fields.length === 1 && fields[0]!.value.valueBlock.value;
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid certificate subject");
  return value.trim();
}

function supportedKey(cert: Certificate) {
  const key = cert.subjectPublicKeyInfo.parsedKey;
  if (key instanceof ECPublicKey) return ["P-256", "P-384", "P-521"].includes(key.namedCurve);
  if (!(key instanceof RSAPublicKey)) return false;
  const encoded = key.modulus.valueBlock.valueHexView;
  const modulus = encoded[0] === 0 ? encoded.subarray(1) : encoded;
  return modulus.length > 256 || (modulus.length === 256 && modulus[0]! >= 128);
}

function parseCertificate(der: Uint8Array<ArrayBuffer>, index: number, checkDate: Date) {
  const cert = Certificate.fromBER(der);
  if (checkDate < cert.notBefore.value || checkDate >= cert.notAfter.value) {
    throw new Error("Recording certificate out of validity period");
  }
  const extension = (oid: string) => cert.extensions?.find((ext) => ext.extnID === oid);
  const constraints = extension("2.5.29.19")?.parsedValue;
  const usage = extension("2.5.29.15")?.parsedValue?.valueBlock?.valueHexView?.[0];
  const eku = extension("2.5.29.37");
  const hash = getCrypto(true).getHashAlgorithm(cert.signatureAlgorithm);
  const maxDepth = constraints?.pathLenConstraint;
  if (
    !supportedKey(cert) ||
    (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < index - 1)) ||
    !["SHA-256", "SHA-384", "SHA-512"].includes(hash) ||
    !constraints ||
    !usage ||
    (index === 0 ? constraints.cA || !(usage & 0x80) || usage & 0x04 : !constraints.cA || !(usage & 0x04)) ||
    (eku && !eku.parsedValue?.keyPurposes?.includes("1.3.6.1.5.5.7.3.36"))
  )
    throw new Error("Invalid recording certificate usage");
  return cert;
}

// Validate the complete leaf-first path at signing time. An independent pin
// or an explicitly imported root is still required to trust its identity.
export async function verifyRecordingCertificate(chain: unknown, signedAt: string) {
  const checkDate = new Date(signedAt);
  if (
    !Array.isArray(chain) ||
    chain.length < 2 ||
    chain.length > 6 ||
    chain.some((value) => typeof value !== "string") ||
    chain.join("").length > 10000 ||
    new Set(chain).size !== chain.length ||
    !Number.isFinite(checkDate.getTime()) ||
    checkDate.getTime() > Date.now() + 300000
  )
    throw new Error("Invalid recording certificate chain");
  const der = chain.map(decodeDer);
  const certs = der.map((value, index) => parseCertificate(value, index, checkDate));
  const leaf = certs[0]!;
  const root = certs.at(-1)!;
  const path = certs.map((cert) => attribute(cert, "2.5.4.3")).reverse();
  const organization = attribute(leaf, "2.5.4.10");
  if (
    path.at(-1) !== "JumpServer Recording Signing" ||
    [...organization].length > 64 ||
    /[\p{Cc}\p{Cf}]/u.test(organization) ||
    !root.subject.isEqual(root.issuer) ||
    !(await root.verify(root))
  )
    throw new Error("Invalid recording certificate identity");
  const validation = await new CertificateChainValidationEngine({
    checkDate,
    trustedCerts: [root],
    certs: certs.slice(0, -1).reverse()
  }).verify();
  if (
    !validation.result ||
    validation.certificatePath?.length !== certs.length ||
    certs.some((cert, index) => cert !== validation.certificatePath![index])
  )
    throw new Error("Invalid recording certification path");

  const certificate: ReplayCertificate = {
    organization,
    path,
    subject: path.at(-1)!,
    issuer: path.at(-2)!,
    serial: bytesToHex(leaf.serialNumber.valueBlock.valueHexView).replace(/^0+/, "").toUpperCase(),
    not_before: leaf.notBefore.value.toISOString(),
    not_after: leaf.notAfter.value.toISOString(),
    fingerprint: bytesToHex(sha256(der[0]!)),
    root_fingerprint: bytesToHex(sha256(der.at(-1)!))
  };
  return { certificate, spki: new Uint8Array(leaf.subjectPublicKeyInfo.toSchema().toBER(false)) };
}

export async function rootFingerprint(file: File) {
  if (file.size > 16384) throw new Error("Root certificate too large");
  const pem = (await file.text()).trim();
  const encoded = /^-----BEGIN CERTIFICATE-----([\s\S]+)-----END CERTIFICATE-----$/.exec(pem)?.[1]?.replace(/\s/g, "");
  if (!encoded || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Expected a PEM certificate");
  return bytesToHex(sha256(decodeDer(encoded)));
}
