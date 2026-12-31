import type { PrivateOptions } from "../../../ui/shared/privateAccess";
import type { PrivateAccess } from "./private-access";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Scope opt-ins to one installed peer. No endpoints, keys, grants or login
// credentials can be selected or restored by the preferences file.
function scope(tunnel: PrivateAccess) {
  const p = tunnel.profile;
  return createHash("sha256")
    .update(JSON.stringify([p.auth_origin, p.service_origin, p.endpoint, p.server_public_key, p.direct_udp]))
    .digest("hex");
}

export function preferencesFile(dir: string) {
  return path.join(dir, "private-preferences.json");
}

export async function loadPrivateOptions(file: string, tunnel: PrivateAccess) {
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    if (data?.scope !== scope(tunnel)) return;
    for (const name of ["auto", "retry", "direct"] as const) {
      if (typeof data[name] === "boolean") tunnel.options[name] = data[name];
    }
  } catch {
    // Missing or damaged settings keep the local installation defaults.
  }
}

export async function savePrivateOption(
  file: string,
  tunnel: PrivateAccess,
  name: keyof PrivateOptions,
  enabled: boolean
) {
  if (!["auto", "retry", "direct"].includes(name) || typeof enabled !== "boolean")
    throw new Error("Unknown private access preference");
  const next = { ...tunnel.options, [name]: enabled };
  const tmp = `${file}.${randomUUID()}`;
  try {
    await writeFile(tmp, JSON.stringify({ scope: scope(tunnel), ...next }), { flag: "wx", mode: 0o600 });
    await rename(tmp, file);
    tunnel.options = next;
  } finally {
    await rm(tmp, { force: true });
  }
}
