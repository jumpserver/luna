import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { statBatch } from "../src/desktop/file-metadata.ts";

test("batch stats preserve order and tolerate a vanished entry", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "luna-metadata-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, "my file.txt"), "test");
  const results = await statBatch(root, ["missing", "my file.txt"], (file) => stat(file));
  assert.equal(results[0], null);
  assert.equal(results[1]?.size, 4);
});

test("rejects invalid entries and oversized batches before reading any paths", async () => {
  let reads = 0;
  const read = async () => ++reads;
  for (const name of [null, "", ".", "..", "../file", "sub/file", "a\0b", path.resolve("absolute")]) {
    await assert.rejects(statBatch(os.tmpdir(), ["ok", name], read), /Invalid directory entry/);
  }
  await assert.rejects(
    statBatch(
      os.tmpdir(),
      Array.from({ length: 201 }, () => "file"),
      read
    ),
    /Invalid directory batch/
  );
  assert.equal(reads, 0);
});

test("concurrent panes share a bounded number of filesystem reads", async () => {
  let active = 0;
  let peak = 0;
  const read = async (file: string) => {
    peak = Math.max(peak, ++active);
    await setImmediate();
    active--;
    return path.basename(file);
  };
  const names = Array.from({ length: 200 }, (_, i) => String(i));
  const results = await Promise.all([statBatch(os.tmpdir(), names, read), statBatch(os.tmpdir(), names, read)]);
  assert.deepEqual(results, [names, names]);
  assert.equal(peak, 8);
});
