import type { FileHandle } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";

const MAX_CENTRAL_DIRECTORY_BYTES = 256 * 1024 * 1024;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_DIRECTORY = 0o040000;
const UNIX_REGULAR = 0o100000;

interface ZipEntry {
  name: string;
  parts: string[];
  directory: boolean;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

async function readAt(handle: FileHandle, position: number, length: number) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) throw new Error("Truncated zip archive");
  return buffer;
}

function u64(buffer: Buffer, offset: number) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Zip archive is too large");
  return Number(value);
}

/** Splits an entry name into safe path parts; rejects absolute, parent, drive and backslash paths. */
export function zipEntryParts(name: string) {
  const directory = name.endsWith("/");
  const parts = (directory ? name.slice(0, -1) : name).split("/");
  const invalid = (part: string) =>
    !part ||
    part === "." ||
    part === ".." ||
    /[\\\0]/.test(part) ||
    // oxlint-disable-next-line no-control-regex
    (process.platform === "win32" && (/[<>:"|?*\u0000-\u001F]/.test(part) || /[. ]$/.test(part)));
  if (!name || parts.some(invalid)) throw new Error(`Unsafe zip entry: ${name}`);
  return { parts, directory };
}

async function readEntries(handle: FileHandle, fileSize: number): Promise<ZipEntry[]> {
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readAt(handle, fileSize - tailLength, tailLength);
  let eocd = -1;
  for (let index = tail.length - 22; index >= 0; index--) {
    if (tail.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid zip archive");
  let count = tail.readUInt16LE(eocd + 10);
  let directorySize = tail.readUInt32LE(eocd + 12);
  let directoryOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new Error("Invalid zip64 archive");
    const record = await readAt(handle, u64(tail, locator + 8), 56);
    if (record.readUInt32LE(0) !== 0x06064b50) throw new Error("Invalid zip64 archive");
    count = u64(record, 32);
    directorySize = u64(record, 40);
    directoryOffset = u64(record, 48);
  }
  if (directorySize > MAX_CENTRAL_DIRECTORY_BYTES || directoryOffset + directorySize > fileSize)
    throw new Error("Invalid zip archive");

  const directory = await readAt(handle, directoryOffset, directorySize);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let offset = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== 0x02014b50)
      throw new Error("Invalid zip archive");
    const madeBy = directory.readUInt16LE(offset + 4) >> 8;
    const flags = directory.readUInt16LE(offset + 8);
    const method = directory.readUInt16LE(offset + 10);
    const crc = directory.readUInt32LE(offset + 16);
    const nameLength = directory.readUInt16LE(offset + 28);
    const extraLength = directory.readUInt16LE(offset + 30);
    const commentLength = directory.readUInt16LE(offset + 32);
    const mode = directory.readUInt32LE(offset + 38) >>> 16;
    const nameStart = offset + 46;
    const name = decoder.decode(directory.subarray(nameStart, nameStart + nameLength));
    let compressedSize = directory.readUInt32LE(offset + 20);
    let size = directory.readUInt32LE(offset + 24);
    let localOffset = directory.readUInt32LE(offset + 42);
    // Zip64 extra field: only the overflowed values are present, in this order.
    const extra = directory.subarray(nameStart + nameLength, nameStart + nameLength + extraLength);
    for (let cursor = 0; cursor + 4 <= extra.length;) {
      const id = extra.readUInt16LE(cursor);
      const length = extra.readUInt16LE(cursor + 2);
      if (id === 0x0001) {
        let field = cursor + 4;
        const next = () => {
          if (field + 8 > cursor + 4 + length) throw new Error("Invalid zip64 entry");
          const value = u64(extra, field);
          field += 8;
          return value;
        };
        if (size === 0xffffffff) size = next();
        if (compressedSize === 0xffffffff) compressedSize = next();
        if (localOffset === 0xffffffff) localOffset = next();
      }
      cursor += 4 + length;
    }
    offset = nameStart + nameLength + extraLength + commentLength;

    const { parts, directory: isDirectory } = zipEntryParts(name);
    const type = mode & UNIX_TYPE_MASK;
    // Only regular files and folders are restored; symlinks and devices never are.
    if (madeBy === 3 && type && type !== (isDirectory ? UNIX_DIRECTORY : UNIX_REGULAR))
      throw new Error(`Unsupported zip entry: ${name}`);
    if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`Unsupported zip entry: ${name}`);
    const key = parts.join("/");
    if (names.has(key)) throw new Error(`Duplicate zip entry: ${name}`);
    names.add(key);
    entries.push({
      name,
      parts,
      directory: isDirectory,
      method,
      crc,
      compressedSize,
      size,
      localOffset
    });
  }
  return entries;
}

function verifier(entry: ZipEntry) {
  let checksum = 0;
  let written = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      if (written > entry.size) return callback(new Error(`Zip entry is larger than declared: ${entry.name}`));
      checksum = crc32(chunk, checksum);
      callback(null, chunk);
    },
    flush(callback) {
      if (written !== entry.size || checksum >>> 0 !== entry.crc)
        return callback(new Error(`Zip entry is corrupted: ${entry.name}`));
      callback();
    }
  });
}

/**
 * Extracts a zip into `destination` without replacing or merging anything: every top-level
 * name must be new, files are created exclusively, and a failure removes what was created.
 */
export async function extractZipArchive(archivePath: string, destination: string) {
  const root = path.resolve(destination);
  const handle = await open(archivePath, "r");
  const created: string[] = [];
  const directories = new Set([root]);
  try {
    const entries = await readEntries(handle, (await handle.stat()).size);
    const topLevel = [...new Set(entries.map((entry) => entry.parts[0]!))];
    for (const name of topLevel) {
      const exists = await lstat(path.join(root, name)).then(
        () => true,
        () => false
      );
      if (exists) throw Object.assign(new Error(`EEXIST: ${name} already exists`), { code: "EEXIST" });
    }
    const ensureDirectory = async (directory: string) => {
      if (directories.has(directory)) return;
      await ensureDirectory(path.dirname(directory));
      await mkdir(directory);
      if (path.dirname(directory) === root) created.push(directory);
      directories.add(directory);
    };
    for (const entry of entries) {
      const target = path.join(root, ...entry.parts);
      const relative = path.relative(root, target);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        throw new Error(`Unsafe zip entry: ${entry.name}`);
      if (entry.directory) {
        await ensureDirectory(target);
        continue;
      }
      await ensureDirectory(path.dirname(target));
      const header = await readAt(handle, entry.localOffset, 30);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error("Invalid zip archive");
      const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const output = createWriteStream(target, { flags: "wx" });
      // Only a file this call created may be removed on failure, never one that won a race.
      if (path.dirname(target) === root) output.once("open", () => created.push(target));
      if (!entry.compressedSize) {
        await pipeline(Readable.from([]), verifier(entry), output);
        continue;
      }
      const input = createReadStream(archivePath, { start, end: start + entry.compressedSize - 1 });
      await (entry.method === 8
        ? pipeline(input, createInflateRaw(), verifier(entry), output)
        : pipeline(input, verifier(entry), output));
    }
  } catch (error) {
    await Promise.all(created.map((target) => rm(target, { recursive: true, force: true })));
    throw error;
  } finally {
    await handle.close();
  }
}
