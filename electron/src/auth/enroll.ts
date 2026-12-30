// Only main-process code calls this after a first-party OAuth exchange.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { installedProfile, validateProfile } from "./private-access";
import type { Profile } from "./private-access";

type Transport = (url: string, init: RequestInit) => Promise<Response>;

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

export async function installProfile(profile: Profile, direct: boolean) {
  const dir = await mkdtemp(path.join(tmpdir(), "jms-enroll-"));
  try {
    const config = path.join(dir, "site.json");
    await writeFile(config, JSON.stringify({ ...profile, direct_udp: direct }), { flag: "wx", mode: 0o600 });
    const assets = path.join(process.resourcesPath, "private-access");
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
        path.join(assets, "install-macos.sh"),
        path.join(assets, "private-access-helper"),
        config,
        userInfo().username
      ],
      { timeout: 120000 }
    );
    const saved = await installedProfile();
    if (!saved || Object.keys(profile).some((key) => saved[key as keyof Profile] !== profile[key as keyof Profile]))
      throw new Error("Profile installation failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
