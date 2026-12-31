import { gzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, shallowRef } from "vue";
import { streamArchiveEntry } from "~/utils/browserRecordingArchive";
import { useArchivedPlayerMedia } from "./useArchivedPlayerMedia";
import { releaseBrowserVideoPlayerItems, useVideoPlayerParser } from "./useVideoPlayerParser";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function archiveFile(entries: Array<{ name: string; data: Uint8Array }>) {
  const parts: BlobPart[] = [];
  for (const entry of entries) {
    const header = new Uint8Array(512);
    const write = (value: string, offset: number) => header.set(new TextEncoder().encode(value), offset);
    write(entry.name, 0);
    write(`${entry.data.byteLength.toString(8).padStart(11, "0")}\0`, 124);
    header.fill(32, 148, 156);
    write("0", 156);
    write("ustar\0", 257);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
    parts.push(header, new Uint8Array(entry.data).buffer, new Uint8Array((512 - (entry.data.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  return new File(parts, "session.tar");
}

describe("offline recording import", () => {
  it.each(["legacy", "stored", "undeclared"])("checks %s Guacamole parts in both players", async (basis) => {
    const alg = {
      name: "RSA-PSS",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1])
    };
    const keys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
    const encode = (value: string) => new TextEncoder().encode(value);
    const b64 = (bytes: ArrayBuffer) =>
      btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
    const sha256 = async (bytes: ArrayBuffer) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
        b.toString(16).padStart(2, "0")
      ).join("");
    const spki = await crypto.subtle.exportKey("spki", keys.publicKey);
    const kid = await sha256(spki);
    const mediaName = "s.0.part.gz";
    const stream = encode("4.sync,1.0;");
    const compressed = gzipSync(stream);
    const size = basis === "stored" ? compressed.byteLength : stream.byteLength;
    const partDigest = await sha256(new Uint8Array(compressed).buffer);
    const changed = gzipSync(encode("4.sync,1.1;"));
    expect(changed.byteLength).toBe(compressed.byteLength);
    const changedDigest = await sha256(new Uint8Array(changed).buffer);
    const meta = {
      id: "s",
      type: "guacamole",
      date_start: "2026-12-29 00:00:00 +0000",
      signature_version: 1,
      ...(basis === "stored" && { size_basis: "stored" }),
      signature: { status: "verified" },
      files: [{ name: mediaName, ...(basis !== "undeclared" && { size }), sha256: partDigest }]
    };
    const raw = `${JSON.stringify(meta)}\n`;
    const header = { alg: "PS256", typ: "JMS-REPLAY", kid };
    const payload = {
      session_id: meta.id,
      issuer: "Untrusted archive label",
      version: 1,
      signed_at: "2026-12-29T00:00:00Z",
      meta_sha256: await sha256(encode(raw).buffer),
      public_key: b64(spki)
    };
    const body = [header, payload].map((part) => b64(encode(JSON.stringify(part)).buffer)).join(".");
    const value = await crypto.subtle.sign({ name: alg.name, saltLength: 32 }, keys.privateKey, encode(body));
    const sig = `${body}.${b64(value)}`;
    const replayManifest = { name: "s.replay.json", bytes: encode(raw).buffer };
    const replaySignature = { name: "s.replay.sig", bytes: encode(sig).buffer };
    vi.stubGlobal("useOfflineRecording", () => ({
      importRecording: (file: string) => {
        if (file === replayManifest.name) return { replayManifest, metadata: meta, entries: [] };
        if (file === replaySignature.name) return { replaySignature, metadata: {}, entries: [] };
        return {
          recording_id: "s",
          metadata: {},
          entries: [
            {
              source_name: mediaName,
              media_type: "gua",
              byte_length: stream.byteLength,
              source_size: compressed.byteLength,
              source_sha256: file === "changed.tar" ? changedDigest : partDigest
            }
          ],
          ...(file.endsWith(".tar") && { metadata: meta, replayManifest, replaySignature })
        };
      },
      getEntryUrl: () => "media"
    }));
    const parser = useVideoPlayerParser();
    const expected = {
      status: "matched",
      session_id: meta.id,
      session_start: meta.date_start,
      algorithm: "PS256",
      key_id: kid,
      meta_sha256: payload.meta_sha256
    };
    const archive = (await parser.parsePaths(["s.tar"]))[0];
    expect(archive?.signature).toMatchObject(expected);
    expect(archive?.signature?.parts_issue).toBeUndefined();
    const [changedArchive] = await parser.parsePaths(["changed.tar"]);
    expect(changedArchive?.signature).toMatchObject({ ...expected, parts_issue: "hash_mismatch" });
    const [desktop] = await parser.parsePaths([mediaName, replaySignature.name, replayManifest.name]);
    expect(desktop).toMatchObject({ signature: expected, meta: { date_start: meta.date_start } });
    const check = async (text: string, signature?: string, sourceName = mediaName, media = compressed) => {
      const files = [new File([new Uint8Array(media)], sourceName), new File([text], replayManifest.name)];
      if (signature) files.push(new File([signature], replaySignature.name));
      return (await parser.parseFiles(files))[0]?.signature;
    };
    const looseSignature = await check(raw, sig);
    expect(looseSignature).toMatchObject(expected);
    expect(looseSignature?.issuer).toBeUndefined();
    expect(looseSignature?.parts_issue).toBeUndefined();
    expect(await check(raw, sig, mediaName, changed)).toMatchObject({ ...expected, parts_issue: "hash_mismatch" });
    const modified = await check(raw.replace(partDigest, "1".repeat(64)), sig);
    expect(modified).toMatchObject({ session_id: meta.id, status: "modified" });
    expect(modified?.session_start).toBeUndefined();
    const loose = (sizes: number[]) =>
      parser.parseFiles([
        ...sizes.map((size) => new File([new Uint8Array(size)], mediaName)),
        new File([raw], replayManifest.name),
        new File([sig], replaySignature.name)
      ]);
    expect((await loose([1]))[0]?.signature).toMatchObject({
      ...expected,
      parts_issue: basis === "undeclared" ? "hash_mismatch" : "size_mismatch"
    });
    expect((await loose([11, 11]))[0]?.signature).toMatchObject({ ...expected, parts_issue: "incomplete" });
    expect(await check(raw.trim(), sig)).toMatchObject({
      status: "modified",
      session_id: meta.id,
      algorithm: "PS256",
      key_id: kid,
      meta_sha256: payload.meta_sha256
    });
    expect(await check(raw.replace(JSON.stringify(meta.date_start), "42"), sig)).toMatchObject({ status: "modified" });
    expect(await check(raw, `${body}.${b64(new ArrayBuffer(alg.modulusLength / 8))}`)).toEqual({ status: "invalid" });
    expect(await check(raw, sig.slice(0, -1))).toEqual({ status: "invalid" });
    expect(await check(raw)).toEqual({ status: "missing" });
    expect(await check(raw, sig, "s.1.part.gz")).toEqual({ status: "invalid" });
    const old = { id: "s", signature: { status: "verified" }, files: [{ name: mediaName, size: 1 }] };
    expect(await check(JSON.stringify(old))).toEqual({ status: "unsigned" });
    const [duplicate] = await parser.parseFiles([
      new File([new Uint8Array(compressed)], mediaName),
      new File([raw], replayManifest.name),
      new File([JSON.stringify(old)], replayManifest.name)
    ]);
    expect(duplicate?.signature).toEqual({ status: "missing" });
    if (typeof indexedDB === "undefined") return;
    const tar = archiveFile([
      { name: replayManifest.name, data: encode(raw) },
      { name: "s.index.v1.json", data: encode("{}") },
      { name: mediaName, data: compressed },
      { name: replaySignature.name, data: encode(sig) }
    ]);
    const items = await parser.parseFiles([tar]);
    try {
      expect(items).toHaveLength(1);
      expect(items[0]?.signature).toMatchObject(expected);
      expect(items[0]?.signature?.parts_issue).toBeUndefined();
    } finally {
      await releaseBrowserVideoPlayerItems(items);
    }
  });

  it("measures the original cast and video without rereading the decoded media", async () => {
    vi.stubGlobal("useOfflineRecording", () => ({}));
    const cast = '{"version":2,"width":80,"height":24}\n';
    const bytes = new Uint8Array(gzipSync(new TextEncoder().encode(cast)));
    const terminal = new File([bytes], "s.0.part.cast.gz");
    const video = new File(["video"], "s.1.part.mp4");
    const fullRead = vi.spyOn(terminal, "arrayBuffer");
    const videoRead = vi.spyOn(video, "arrayBuffer");
    const items = await useVideoPlayerParser().parseFiles([terminal, video, new File(["invalid"], "s.replay.sig")]);
    try {
      expect(fullRead).toHaveBeenCalledOnce();
      expect(videoRead).not.toHaveBeenCalled();
      expect(items[0]?.castData).toBe(cast);
      for (const [i, raw] of [bytes, new TextEncoder().encode("video")].entries()) {
        const expected = await crypto.subtle.digest("SHA-256", raw);
        expect(items[i]?.part_sha256).toBe(
          Array.from(new Uint8Array(expected), (byte) => byte.toString(16).padStart(2, "0")).join("")
        );
      }
    } finally {
      await releaseBrowserVideoPlayerItems(items);
    }
  });

  it.each([
    ["legacy", { source_name: "s.0.part.cast.gz" }, { source_name: "s.1.part.mp4" }],
    ["tagged", { source_name: "s.cast.gz", track: "terminal" }, { source_name: "s.mp4", track: "x11" }]
  ] as const)("pairs %s desktop tracks within one recording only", async (_, terminal, x11) => {
    const cast = { ...terminal, media_type: "cast", start_ms: 0, duration_ms: 2000 };
    const video = { ...x11, media_type: "mp4", start_ms: 1000, duration_ms: 3000 };
    vi.stubGlobal("useOfflineRecording", () => ({
      importRecording: (id: string) => ({
        recording_id: id,
        metadata: { id: "s" },
        entries: id === "pair.tar" ? [video, cast] : id === "cast.tar" ? [cast] : [video]
      }),
      getEntryUrl: (id: string) => id
    }));
    const items = await useVideoPlayerParser().parsePaths(["pair.tar", "cast.tar", "video.tar"]);
    expect(items.map((item) => item.type)).toEqual(["cast", "cast", "mp4"]);
    expect(items[0]?.x11?.timeline).toMatchObject({ videoStartMs: 1000, durationMs: 4000 });
    expect(items[0]?.x11?.video.source).toBe("pair.tar");
    expect(items[1]?.x11).toBeUndefined();
  });

  it.skipIf(typeof indexedDB === "undefined")("keeps both SSH tracks in one lazy archive item", async () => {
    vi.stubGlobal("useOfflineRecording", () => ({}));
    const encode = (value: string) => new TextEncoder().encode(value);
    const files = [
      { name: "s.0.part.cast.gz", track: "terminal", start: 0, duration: 2000 },
      { name: "s.1.part.mp4", track: "x11", start: 1000, duration: 3000 }
    ];
    const file = archiveFile([
      { name: "s.replay.json", data: encode(JSON.stringify({ id: "s", files })) },
      { name: "s.0.part.cast.gz", data: gzipSync(encode('{"version":2}\n')) },
      { name: "s.1.part.mp4", data: encode("video") }
    ]);
    const items = await useVideoPlayerParser().parseFiles([file]);
    try {
      expect(items).toHaveLength(1);
      expect(items[0]?.meta.duration).toBe("0:00:04");
      expect(items[0]?.x11?.video.recordingEntry?.archiveId).toBe(items[0]?.recordingId);
      expect(items[0]?.x11?.video.source).toBe("");
    } finally {
      await releaseBrowserVideoPlayerItems(items);
    }
  });

  it("retains original files without reading or decompressing whole parts", async () => {
    vi.stubGlobal("useOfflineRecording", () => ({}));
    const content = new TextEncoder().encode("4.sync,1.0;4.sync,4.1000;");
    const compressed = gzipSync(content);
    const files = [
      new File([content], "session.0.part.gz"),
      new File([new Uint8Array(compressed).buffer], "session.1.part.gz")
    ];
    for (const file of files) {
      vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("whole-file reads are forbidden"));
    }
    const metadata = new File(
      [JSON.stringify({ id: "session", user: "reviewer", files: files.map((file) => ({ name: file.name })) })],
      "session.replay.json"
    );

    const items = await useVideoPlayerParser().parseFiles([...files, metadata]);

    expect(items).toHaveLength(2);
    for (const [index, item] of items.entries()) {
      expect(item.recordingBlob).toBe(files[index]);
      expect(item.source).toBe("");
      expect(item.type).toBe("gua");
      expect(item.partIndex).toBe(index + 1);
      expect(item.partTotal).toBe(2);
      expect(item.meta.user).toBe("reviewer");
    }
  });

  it.skipIf(typeof indexedDB === "undefined")(
    "keeps archive entries on disk, reads trailing metadata, and only loads the selected cast",
    async () => {
      vi.stubGlobal("useOfflineRecording", () => ({}));
      const encode = (value: string) => new TextEncoder().encode(value);
      const cast = '{"version":2,"width":80,"height":24}\n';
      const gua = gzipSync(encode("4.sync,1.0;4.sync,4.1000;"));
      const file = archiveFile([
        { name: "session.0.part.gz", data: gua },
        { name: "session.1.part.gz", data: gua },
        { name: "session.cast.gz", data: gzipSync(encode(cast)) },
        { name: "session.replay.json", data: encode('{"id":"session","user":"reviewer"}') },
        { name: "__MACOSX/._session.replay.json", data: encode("invalid sidecar") }
      ]);
      vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("whole-archive reads are forbidden"));
      const items = await useVideoPlayerParser().parseFiles([file]);
      const scope = effectScope();
      try {
        expect(items.map((item) => item.type)).toEqual(["gua", "gua", "cast"]);
        for (const item of items) {
          expect(item.recordingEntry).toBeDefined();
          expect(item.recordingBlob).toBeUndefined();
          expect(item.castData).toBeUndefined();
          expect(item.source).toBe("");
          expect(item.meta.user).toBe("reviewer");
        }
        const active = shallowRef(items[0]!);
        const media = scope.run(() => useArchivedPlayerMedia(active))!;
        expect(media.loading.value).toBe(false);
        active.value = items[2]!;
        await vi.waitFor(() => expect(media.castData.value).toBe(cast));
        expect(media.error.value).toBe("");
        expect(items[2]!.castData).toBeUndefined();

        await releaseBrowserVideoPlayerItems([items[0]!], items.slice(1));
        expect(new Uint8Array(await new Response(streamArchiveEntry(items[1]!.recordingEntry!)).arrayBuffer())).toEqual(
          gua
        );
      } finally {
        scope.stop();
        await releaseBrowserVideoPlayerItems(items);
      }
      await expect(new Response(streamArchiveEntry(items[1]!.recordingEntry!)).arrayBuffer()).rejects.toThrow();
    }
  );

  it.skipIf(typeof indexedDB === "undefined")(
    "releases duplicate imports independently and rolls back oversized metadata",
    async () => {
      vi.stubGlobal("useOfflineRecording", () => ({}));
      const data = new TextEncoder().encode("4.sync,1.0;");
      const file = archiveFile([{ name: "session.0.part.gz", data }]);
      const parser = useVideoPlayerParser();
      const original = await parser.parseFiles([file]);
      const duplicate = await parser.parseFiles([file]);
      try {
        expect(original[0]!.recordingId).not.toBe(duplicate[0]!.recordingId);
        await releaseBrowserVideoPlayerItems(duplicate, original);
        expect(await new Response(streamArchiveEntry(original[0]!.recordingEntry!)).text()).toBe("4.sync,1.0;");
        await expect(new Response(streamArchiveEntry(duplicate[0]!.recordingEntry!)).arrayBuffer()).rejects.toThrow();

        const opened = vi.spyOn(indexedDB, "open");
        const invalid = archiveFile([{ name: "session.replay.json", data: new Uint8Array(16 * 1024 * 1024 + 1) }]);
        await expect(parser.parseFiles([file, invalid])).rejects.toThrow("16 MiB");
        const remaining = new Set((await indexedDB.databases()).map((entry) => entry.name));
        for (const [name] of opened.mock.calls) expect(remaining.has(name)).toBe(false);
      } finally {
        await releaseBrowserVideoPlayerItems([...original, ...duplicate]);
      }
    }
  );
});
