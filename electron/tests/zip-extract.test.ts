import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { extractZipArchive } from "../src/desktop/zip-extract.ts";

test("extracts SFTP archives without merging, escaping or following links", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "zip-extract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = path.join(root, "download.zip");
  const destination = path.join(root, "out");
  await mkdir(destination);

  await writeFile(
    archive,
    zipSync({
      "app/": new Uint8Array(),
      "app/.env": strToU8("SECRET=1"),
      "app/empty/": new Uint8Array(),
      "app/src/main.go": strToU8("package main"),
      "notes.txt": strToU8("")
    })
  );
  await extractZipArchive(archive, destination);
  assert.deepEqual((await readdir(destination)).sort(), ["app", "notes.txt"]);
  assert.deepEqual((await readdir(path.join(destination, "app"))).sort(), [".env", "empty", "src"]);
  assert.equal(await readFile(path.join(destination, "app/src/main.go"), "utf8"), "package main");

  // Existing names are refused before anything is written.
  await assert.rejects(extractZipArchive(archive, destination), /EEXIST/);
  assert.equal(await readFile(path.join(destination, "app/.env"), "utf8"), "SECRET=1");

  for (const [files, error] of [
    [{ "../escape.txt": strToU8("x") }, /Unsafe zip entry/],
    [{ "safe/../../escape.txt": strToU8("x") }, /Unsafe zip entry/],
    [{ "dir\\file.txt": strToU8("x") }, /Unsafe zip entry/],
    [{ link: [strToU8("/etc/passwd"), { os: 3, attrs: 0o120777 << 16 }] }, /Unsupported zip entry: link/]
  ] as const) {
    await writeFile(archive, zipSync(files as Parameters<typeof zipSync>[0]));
    const target = await mkdtemp(path.join(root, "case-"));
    await assert.rejects(extractZipArchive(archive, target), error);
    assert.deepEqual(await readdir(target), []);
  }
});
