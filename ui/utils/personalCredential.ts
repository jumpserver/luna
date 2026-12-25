import type { PersonalAssetCredential } from "~/types";
import { getCookieValue, isDesktopRuntime } from "~/utils/runtime";

export const personalCredentialPath = "/api/v1/accounts/personal-asset-credentials/";
export const credentialField = (value: PersonalAssetCredential["protocol"]) =>
  typeof value === "string" ? value : value.value;

export function credentialPayload(
  current: PersonalAssetCredential | undefined,
  fields: {
    asset: string;
    protocol: string;
    username: string;
    secret_type: string;
    comment: string;
    is_active: boolean;
  },
  secret: string
) {
  const { asset, protocol, username, secret_type, comment, is_active } = fields;
  return {
    ...(current ? { expected_version: current.version } : { asset, protocol, username: username.trim() }),
    secret_type,
    comment,
    is_active,
    ...(secret ? { secret } : {})
  };
}

// Use the same session envelope as Lina when Core supplies a browser public key.
// The desktop API uses its authenticated main-process transport without browser cookies.
export async function encodeCredentialSecret(secret: string) {
  if (!secret || isDesktopRuntime()) return secret;
  const encoded = decodeURIComponent(getCookieValue("jms_public_key")).replaceAll('"', "");
  if (!encoded) return secret;
  const publicKey = atob(encoded);
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))));
  let encryptedKey: string | false;
  let ciphertext: string;
  if (getCookieValue("jms_gm_ssl") === "1" && !publicKey.includes("PUBLIC KEY")) {
    const { sm2, sm4 } = await import("sm-crypto");
    const point = publicKey.trim().replace(/^0x/, "");
    const base64 = (hex: string) =>
      btoa(String.fromCharCode(...(hex.match(/../g) || []).map((byte) => Number.parseInt(byte, 16))));
    encryptedKey = base64(sm2.doEncrypt(key, point.length === 128 ? `04${point}` : point, 0));
    ciphertext = base64(sm4.encrypt(secret, Array.from(new TextEncoder().encode(key))));
  } else {
    const [{ default: JSEncrypt }, { default: CryptoJS }] = await Promise.all([
      import("jsencrypt"),
      import("crypto-js")
    ]);
    const rsa = new JSEncrypt();
    rsa.setPublicKey(publicKey);
    encryptedKey = rsa.encrypt(key);
    ciphertext = CryptoJS.AES.encrypt(secret, CryptoJS.enc.Utf8.parse(key), {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.ZeroPadding
    }).toString();
  }
  if (!encryptedKey || !ciphertext) throw new Error("Credential encryption failed");
  return `${encryptedKey}::encrypted::${ciphertext}`;
}
