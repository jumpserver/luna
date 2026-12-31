import type { Profile } from "./private-access";
// Only main-process code calls this after a first-party OAuth exchange.
import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { installSnapshot, verifiedBundle } from "./enrollment-bundle";
import { HELPER, installedProfile, validateProfile } from "./private-access";

type Transport = (url: string, init: RequestInit) => Promise<Response>;

export async function installedHelperAvailable(profile: Profile) {
  try {
    const saved = await installedProfile();
    const file = await lstat(HELPER);
    return (
      !!saved &&
      file.isFile() &&
      file.uid === 0 &&
      !(file.mode & 0o022) &&
      !!(file.mode & 0o111) &&
      saved.auth_origin === profile.auth_origin &&
      saved.endpoint === profile.endpoint &&
      saved.service_origin === profile.service_origin &&
      saved.server_public_key === profile.server_public_key
    );
  } catch {
    return false;
  }
}

// Main process only. Uninstall is deliberately outside the serve-only
// sudoers entry. Never pass a URL, a site value or a renderer argument.
export async function uninstallProfile() {
  const dir = await lstat(path.dirname(HELPER));
  const file = await lstat(HELPER);
  if (!dir.isDirectory() || !file.isFile() || dir.uid || file.uid || (dir.mode | file.mode) & 0o022)
    throw new Error("Untrusted network helper");
  await promisify(execFile)(
    "/usr/bin/osascript",
    ["-e", `do shell script "${HELPER} uninstall" with administrator privileges`],
    { timeout: 120000 }
  );
  if (await installedProfile()) throw new Error("Private access profile was not removed");
}

export async function discoverProfile(origin: string, bearer: string, request: Transport, required: boolean) {
  if (new URL(origin).origin !== origin || !origin.startsWith("https://"))
    throw new Error("Invalid private login site");
  const response = await request(`${origin}/api/v1/authentication/private-access/lease/`, {
    headers: { Authorization: `Bearer ${bearer}` },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(8000)
  });
  if (response.status === 403 && !required) return;
  if (!response.ok) throw new Error(`Private access enrollment failed (${response.status})`);
  const data = (await response.json()) as Record<string, unknown>;
  if (typeof data !== "object" || data === null) throw new Error("Invalid private access profile");
  if (data?.version !== 1) throw new Error("Unsupported private access configuration");
  const { vip, client_pool, service_origin, endpoint, server_public_key } = data;
  if (
    typeof vip !== "string" ||
    typeof client_pool !== "string" ||
    typeof service_origin !== "string" ||
    typeof endpoint !== "string" ||
    typeof server_public_key !== "string"
  )
    throw new Error("Invalid private access fields");
  const profile: Profile = { auth_origin: origin, vip, client_pool, service_origin, endpoint, server_public_key };
  // Validate before showing anything from the server in a privileged prompt.
  validateProfile(profile);
  return profile;
}

export async function installProfile(profile: Profile, direct: boolean, isCurrent: () => boolean) {
  validateProfile(profile);
  const bundle = await verifiedBundle();
  if (!isCurrent()) throw new Error("Private access enrollment cancelled");
  // No OAuth credentials or server strings are interpolated into the command.
  const script = [
    "on run argv",
    'set cmd to "/bin/sh"',
    "repeat with arg in argv",
    'set cmd to cmd & " " & quoted form of (contents of arg)',
    "end repeat",
    "do shell script cmd with administrator privileges",
    "end run"
  ].join("\n");
  await promisify(execFile)(
    "/usr/bin/osascript",
    [
      "-e",
      script,
      "--",
      "-c",
      installSnapshot,
      "jms-enroll",
      bundle.script,
      bundle.helper,
      bundle.scriptHash,
      bundle.helperHash,
      JSON.stringify({ ...profile, direct_udp: direct }),
      userInfo().username
    ],
    { timeout: 120000 }
  );
  const saved = await installedProfile();
  if (!saved || Object.keys(profile).some((key) => saved[key as keyof Profile] !== profile[key as keyof Profile]))
    throw new Error("Profile installation failed");
}
