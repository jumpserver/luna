import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

function safeMode(mode: number, uid: number) {
  return !(mode & 0o022) && (uid === 0 || uid === process.getuid?.());
}

async function digest(filename: string, executable: boolean) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      !safeMode(stat.mode, stat.uid) ||
      stat.size < 1 ||
      stat.size > 64 * 1024 * 1024 ||
      (executable && !(stat.mode & 0o111))
    )
      throw new Error("Unsafe private access resource");
    return createHash("sha256")
      .update(await file.readFile())
      .digest("hex");
  } finally {
    await file.close();
  }
}

export async function inspectBundle(resources: string) {
  const dir = path.join(resources, "private-access");
  const app = path.resolve(resources, "../..");
  for (const directory of [app, path.dirname(resources), resources, dir]) {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || !safeMode(stat.mode, stat.uid)) throw new Error("Unsafe private access directory");
  }
  const script = path.join(dir, "install-macos.sh");
  const helper = path.join(dir, "private-access-helper");
  return { app, script, helper, scriptHash: await digest(script, false), helperHash: await digest(helper, true) };
}

export function signingTeam(details: string, runtime: boolean) {
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details)?.[1];
  if (!team || !/^Authority=/m.test(details) || (runtime && !/flags=.*\bruntime\b/.test(details)))
    throw new Error("Invalid private access signing identity");
  return team;
}

async function verifySignature(file: string, runtime: boolean) {
  const codesign = promisify(execFile);
  await codesign("/usr/bin/codesign", ["--verify", "--strict", "-R=anchor apple generic", file], { timeout: 30_000 });
  const details = await codesign("/usr/bin/codesign", ["--display", "--verbose=2", file], { timeout: 5000 });
  return signingTeam(details.stderr, runtime);
}

export async function verifiedBundle() {
  const bundle = await inspectBundle(process.resourcesPath);
  // The app seal covers the installer script. The helper is separately signed.
  if ((await verifySignature(bundle.app, false)) !== (await verifySignature(bundle.helper, true)))
    throw new Error("Private access helper and app signing teams differ");
  return bundle;
}

// The authorization prompt may stay open while the user's app is replaced.
// Copy first, validate the copies, then execute only the root-owned snapshot.
// All arguments are passed through AppleScript's quoted form, never evaluated.
export const installSnapshot = [
  "set -eu",
  "umask 077",
  "export PATH=/usr/bin:/bin:/usr/sbin:/sbin",
  "stage=$(mktemp -d /private/tmp/jms-enroll.XXXXXXXX)",
  "trap 'rm -rf \"$stage\"' EXIT",
  'cd "$stage"',
  'install -m 0600 "$1" installer',
  'install -m 0700 "$2" helper',
  'printf "%s  installer\\n%s  helper\\n" "$3" "$4" | /usr/bin/shasum -a 256 -c -',
  'printf "%s" "$5" > site.json',
  '/bin/sh ./installer "$stage/helper" "$stage/site.json" "$6"'
].join("\n");
