import type { FileTransferStatus, FileTransferTask } from "@jumpserver/connectors-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";

import { encodeSftpBinaryFrame, parseSftpBinaryFrame, sftpBinaryPayloadMax } from "#koko/composables/sftp/core/codec";
import {
  classifySftpWireError,
  isSftpDisconnectCause,
  parseSftpCapabilities,
  SFTP_CONNECTION_LOST_ERROR,
  SFTP_OPERATION_UNSUPPORTED_ERROR,
  SFTP_REQUEST_TIMEOUT_ERROR,
  sftpCanUpload,
  SftpCommand,
  SftpControlData,
  SftpDataStatus,
  SftpMessageType,
  sftpOperationErrorMessage,
  SftpSocketFailureCode,
  SftpWebSocketProtocol
} from "#koko/composables/sftp/protocol";
import { useSftpFileManager } from "#koko/composables/sftp/useSftpFileManager";
import {
  SftpPathNotFoundError,
  SftpPermissionDeniedError,
  useSftpOperations
} from "#koko/composables/sftp/useSftpOperations";
import { useSftpRetry } from "#koko/composables/sftp/useSftpRetry";
import { useSftpSocket } from "#koko/composables/sftp/useSftpSocket";
import { useSftpTransferEndpoint } from "#koko/composables/sftp/useSftpTransferEndpoint";
import { chainTransferChecksum, emptyTransferChecksumState, sha256Hex } from "#koko/utils/file-transfer/sha256";
import { buildSftpDistributionGroups } from "#koko/utils/sftpDistribution";
import { buildSftpTourSteps, SFTP_TOUR_STORAGE_KEY } from "#koko/utils/sftpTour";
import { finishedTransferCount, sftpTransferGroupStatus, sftpTransferProgress } from "#koko/utils/sftpTransferSummary";
import enMessages from "../../../../i18n/locales/en.json";
import zhMessages from "../../../../i18n/locales/zh.json";

vi.mock("#koko/host", () => ({
  useKokoHostAdapter: () => ({})
}));

const context = {
  component: "koko" as const,
  tokenId: "initial-token",
  ticket: "initial-ticket",
  endpointUrl: "https://koko.example.test"
};

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  binaryType = "blob";
  readonly sent: unknown[] = [];
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols: string[]
  ) {
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.readyState = 3;
    this.onclose?.(new Event("close"));
  }

  open() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  receiveChunk(id: string, text: string, data?: string) {
    const frame = encodeSftpBinaryFrame({
      id,
      type: SftpMessageType.Binary,
      data,
      raw: new TextEncoder().encode(text)
    });
    this.receiveBinary(frame.buffer);
  }

  receiveBinary(data: ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }

  send(data: unknown) {
    this.sent.push(data);
  }
}

function operationsFor(
  socket: ReturnType<typeof useSftpSocket>,
  path: string,
  pickDownload?: () => Promise<FileSystemFileHandle>
) {
  const endpoint = useSftpTransferEndpoint(socket, { id: "sftp:ide", label: "IDE" });
  return useSftpOperations(ref(path), socket, endpoint, pickDownload);
}

function lastSent(socket: FakeWebSocket) {
  const payload = socket.sent.at(-1);
  if (typeof payload !== "string") throw new Error("expected json text frame");
  return JSON.parse(payload) as {
    id: string;
    type: SftpMessageType;
    cmd?: SftpCommand;
    data?: string;
  };
}

async function nextMessage() {
  await Promise.resolve();
  await Promise.resolve();
}

function openSocket() {
  vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
  const socket = useSftpSocket();
  socket.connect(context);
  const fake = FakeWebSocket.instances.at(-1)!;
  fake.open();
  return { fake, socket };
}

afterEach(() => {
  vi.useRealTimers();
  FakeWebSocket.instances = [];
  vi.unstubAllGlobals();
});

describe("sFTP browser protocol", () => {
  it("uses enum wire values for CONNECT initialization and PING/PONG", () => {
    const { fake, socket } = openSocket();
    const messages: SftpMessageType[] = [];
    socket.onMessage((message) => messages.push(message.type));

    fake.receive({ id: "connect", type: SftpMessageType.Connect });
    fake.receive({ id: "ping", type: SftpMessageType.Ping });

    expect(fake.protocols).toEqual([SftpWebSocketProtocol.Koko]);
    expect(messages).toEqual([SftpMessageType.Connect]);
    expect(lastSent(fake)).toMatchObject({ type: SftpMessageType.Pong, data: SftpControlData.Pong });
  });

  it("sends and receives transfer chunks as websocket binary frames", () => {
    const { fake, socket } = openSocket();
    const incoming: unknown[] = [];
    socket.onMessage((message) => incoming.push(message));
    expect(fake.binaryType).toBe("arraybuffer");

    const payload = new Uint8Array([1, 2, 3]);
    socket.send({
      id: "write-1",
      type: SftpMessageType.Data,
      cmd: SftpCommand.TransferWrite,
      data: JSON.stringify({ offset: 0 }),
      raw: payload
    });
    const sent = fake.sent.at(-1);
    expect(sent).toBeInstanceOf(Uint8Array);
    expect(parseSftpBinaryFrame(sent as Uint8Array)).toMatchObject({
      id: "write-1",
      type: SftpMessageType.Data,
      cmd: SftpCommand.TransferWrite,
      data: JSON.stringify({ offset: 0 })
    });
    expect(parseSftpBinaryFrame(sent as Uint8Array)?.raw).toEqual(payload);

    const frame = encodeSftpBinaryFrame({
      id: "read-1",
      type: SftpMessageType.Binary,
      data: JSON.stringify({ offset: 0, sha256: "chunk-sha", eof: true }),
      raw: payload
    });
    fake.receiveBinary(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength));
    expect(incoming).toEqual([
      expect.objectContaining({
        id: "read-1",
        type: SftpMessageType.Binary,
        data: JSON.stringify({ offset: 0, sha256: "chunk-sha", eof: true }),
        raw: payload
      })
    ]);
  });

  it("marks the socket disconnected when koko closes the SFTP session", () => {
    const { fake, socket } = openSocket();
    expect(socket.connected.value).toBe(true);
    fake.receive({ id: "close", type: SftpMessageType.Close, err: "Session expired or not found" });
    expect(socket.connected.value).toBe(false);
  });

  it("uses a server SFTP error as the fatal session reason", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    const scope = effectScope();
    const manager = scope.run(() => useSftpFileManager(ref(context)))!;
    const fake = FakeWebSocket.instances.at(-1)!;

    fake.open();
    fake.receive({ id: "error", type: SftpMessageType.Error, err: "Permission denied" });

    expect(manager.fatalError.value).toBe(true);
    expect(manager.hasConnected.value).toBe(true);
    expect(manager.error.value).toBe("koko.fileManagement.pathPermissionDenied");
    fake.close();
    expect(manager.error.value).toBe("koko.fileManagement.pathPermissionDenied");
    scope.stop();
  });

  it("shows the parent directory entry when the initial SFTP path is not root", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    const scope = effectScope();
    const manager = scope.run(() => useSftpFileManager(ref(context)))!;
    const fake = FakeWebSocket.instances.at(-1)!;

    fake.open();
    fake.receive({ id: "connect", type: SftpMessageType.Connect });
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));

    const initialRequest = lastSent(fake);
    fake.receive({
      id: initialRequest.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      current_path: "/root",
      data: JSON.stringify([
        { name: ".bashrc", size: "12", perm: "-rw-r--r--", mod_time: "", type: "file", is_dir: false }
      ])
    });
    await nextMessage();

    expect(manager.currentPath.value).toBe("/root");
    expect(manager.entries.value.map((entry) => entry.name)).toEqual(["..", ".bashrc"]);

    manager.changeDirectory(manager.entries.value[0]!);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(2));

    const parentRequest = lastSent(fake);
    expect(JSON.parse(parentRequest.data || "{}")).toEqual({ path: "/" });
    fake.receive({
      id: parentRequest.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      current_path: "/",
      data: JSON.stringify([
        { name: "etc", size: "", perm: "drwxr-xr-x", mod_time: "", type: "directory", is_dir: true }
      ])
    });
    await nextMessage();

    expect(manager.currentPath.value).toBe("/");
    expect(manager.entries.value.map((entry) => entry.name)).toEqual(["etc"]);
    expect(manager.canGoHome.value).toBe(true);
    scope.stop();
  });

  it("disconnects when koko stops sending heartbeats", () => {
    vi.useFakeTimers();
    const { fake, socket } = openSocket();
    expect(socket.connected.value).toBe(true);
    vi.advanceTimersByTime(74_999);
    expect(socket.connected.value).toBe(true);
    fake.receive({ id: "ping", type: SftpMessageType.Ping });
    vi.advanceTimersByTime(74_999);
    expect(socket.connected.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(socket.connected.value).toBe(false);
  });

  it("routes MCP frames without treating them as SFTP data", () => {
    const { fake, socket } = openSocket();
    const frames: unknown[] = [];
    const failures: SftpSocketFailureCode[] = [];
    socket.onMcp((message) => frames.push(message));
    socket.onFailure((failure) => failures.push(failure.code));

    fake.receive({
      id: "manifest-1",
      type: SftpMessageType.MCPManifest,
      version: 1,
      resource_session_id: "resource-1",
      data: JSON.stringify({
        profile: "file",
        revision: 1,
        tools: []
      })
    });

    expect(frames).toEqual([
      expect.objectContaining({
        type: SftpMessageType.MCPManifest,
        version: 1,
        resource_session_id: "resource-1"
      })
    ]);
    expect(failures).toEqual([]);
  });

  it("surfaces malformed messages and explicit close failures", () => {
    const { fake, socket } = openSocket();
    const failures: SftpSocketFailureCode[] = [];
    socket.onFailure((failure) => failures.push(failure.code));

    fake.receive({ id: "bad", type: "not-sftp" });
    fake.close();

    expect(failures).toEqual([SftpSocketFailureCode.MalformedMessage, SftpSocketFailureCode.ConnectionClosed]);
  });

  it("correlates concurrent background list requests", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/").operations;
    const first = operations.listDirectory("/first");
    const second = operations.listDirectory("/second", { background: true });
    await vi.waitFor(() => expect(fake.sent).toHaveLength(2));

    const requests = fake.sent.map((message) => {
      if (typeof message !== "string") throw new Error("expected json text frame");
      return JSON.parse(message) as {
        id: string;
        type: SftpMessageType;
        cmd?: SftpCommand;
        data?: string;
      };
    });
    const firstRequest = requests.find((request) => JSON.parse(request.data || "{}").path === "/first")!;
    const secondRequest = requests.find((request) => JSON.parse(request.data || "{}").path === "/second")!;
    expect(firstRequest).toMatchObject({ type: SftpMessageType.Data, cmd: SftpCommand.List });
    expect(secondRequest.id).not.toBe(firstRequest.id);
    fake.receive({
      id: secondRequest.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      data: JSON.stringify([]),
      current_path: "/second"
    });
    await expect(second).resolves.toEqual([]);
    fake.receive({
      id: firstRequest.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      data: JSON.stringify([]),
      current_path: "/first"
    });
    await expect(first).resolves.toEqual([]);
  });

  it("keeps the socket connected when a directory does not exist", async () => {
    const { fake, socket } = openSocket();
    const list = operationsFor(socket, "/home/tester").operations.listDirectory("/missing");
    await nextMessage();
    const request = lastSent(fake);
    fake.receive({
      id: request.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      data: JSON.stringify([]),
      err: "file does not exist"
    });

    await expect(list).rejects.toBeInstanceOf(SftpPathNotFoundError);
    expect(socket.connected.value).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("rejects listing a directory without permission", async () => {
    const { fake, socket } = openSocket();
    const list = operationsFor(socket, "/home/tester").operations.listDirectory("/root");
    await nextMessage();
    const request = lastSent(fake);
    fake.receive({
      id: request.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      data: JSON.stringify([]),
      err: 'sftp: "Permission denied" (SSH_FX_PERMISSION_DENIED)'
    });

    await expect(list).rejects.toBeInstanceOf(SftpPermissionDeniedError);
    expect(socket.connected.value).toBe(true);
  });

  it("uses the server canonical path for file and AI context", async () => {
    const { fake, socket } = openSocket();
    const client = operationsFor(socket, "/");
    const paths: Array<string | undefined> = [];
    client.onList(({ currentPath, background }) => {
      if (!background) paths.push(currentPath);
    });

    const listed = client.operations.listDirectory("/");
    await nextMessage();
    const request = lastSent(fake);
    fake.receive({
      id: request.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.List,
      data: JSON.stringify([]),
      current_path: "/tmp"
    });

    await expect(listed).resolves.toEqual([]);
    expect(paths).toEqual(["/tmp"]);
  });

  it("assembles binary download fragments", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;

    const read = operations.readFile({ name: "readme.txt", size: "", perm: "", mod_time: "", type: "", is_dir: false });
    await nextMessage();
    const download = lastSent(fake);
    fake.receiveChunk(download.id, "hello");
    fake.receive({ id: download.id, type: SftpMessageType.Data, cmd: SftpCommand.Download, data: "readme.txt" });
    await expect(read.then((blob) => blob.text())).resolves.toBe("hello");
  });

  it("streams IDE downloads to the chosen file and aborts a corrupt chunk", async () => {
    const { fake, socket } = openSocket();
    const writer = { write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => undefined) };
    const handle = { createWritable: async () => writer } as unknown as FileSystemFileHandle;
    const operations = operationsFor(socket, "/", async () => handle).operations;
    for (const valid of [true, false]) {
      const download = operations.downloadPath("/test", false);
      await vi.waitFor(() => expect(fake.sent).toHaveLength(valid ? 1 : 2));
      const request = lastSent(fake);
      expect(request.cmd).toBe(SftpCommand.TransferRead);
      const sha256 = valid ? await sha256Hex(Uint8Array.of(65)) : "incorrect";
      fake.receiveChunk(request.id, "A", JSON.stringify({ offset: 0, sha256, eof: true }));
      if (valid) await expect(download).resolves.toBeUndefined();
      else await expect(download).rejects.toThrow("Invalid SFTP download chunk");
    }
    expect(writer.write).toHaveBeenCalledOnce();
    expect(writer.close).toHaveBeenCalledOnce();
    expect(writer.abort).toHaveBeenCalledOnce();
  });

  it("streams a multi-path archive to its sink in order before resolving", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;
    const written: string[] = [];
    const progress: number[] = [];

    const archive = operations.downloadArchive(["/workspace/a", "/workspace/.env"], {
      onProgress: (bytes) => progress.push(bytes),
      write: async (chunk) => {
        await new Promise((resolve) => setTimeout(resolve, 5 - written.length));
        written.push(new TextDecoder().decode(chunk));
      }
    });
    await nextMessage();
    const download = lastSent(fake);
    expect(JSON.parse(download.data || "{}")).toEqual({ paths: ["/workspace/a", "/workspace/.env"] });
    fake.receiveChunk(download.id, "PK");
    fake.receiveChunk(download.id, "zip");
    fake.receive({ id: download.id, type: SftpMessageType.Data, cmd: SftpCommand.Download, data: "workspace.zip" });

    await expect(archive).resolves.toBe("workspace.zip");
    expect(written).toEqual(["PK", "zip"]);
    expect(progress).toEqual([2, 5]);
  });

  it("allows downloads to wait longer than ordinary SFTP requests", async () => {
    vi.useFakeTimers();
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;

    const read = operations.readFile({
      name: "large.log",
      size: "6.3 MB",
      perm: "",
      mod_time: "",
      type: "",
      is_dir: false
    });
    const settled = vi.fn();
    void read.then(settled, settled);
    await nextMessage();
    const download = lastSent(fake);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).not.toHaveBeenCalled();

    fake.receiveChunk(download.id, "hello");
    fake.receive({ id: download.id, type: SftpMessageType.Data, cmd: SftpCommand.Download, data: "large.log" });
    await expect(read.then((blob) => blob.text())).resolves.toBe("hello");
  });

  it("verifies both IDE chunks and waits for their acknowledgements before committing", async () => {
    const { fake, socket } = openSocket();
    const client = operationsFor(socket, "/workspace");
    const size = sftpBinaryPayloadMax + 1;
    const upload = client.operations.uploadFile(new File([new Uint8Array(size)], "large"));
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    const prepare = lastSent(fake);
    expect(prepare.cmd).toBe(SftpCommand.TransferPrepare);
    const { transfer_id } = JSON.parse(prepare.data!);
    expect(JSON.parse(prepare.data!)).toMatchObject({ path: "/workspace/large", conflict_policy: "session", size });
    const reply = (id: string, cmd: SftpCommand, committed_bytes: number, state = "ready") =>
      fake.receive({
        id,
        type: SftpMessageType.Data,
        cmd,
        data: JSON.stringify({ transfer_id, state, total_bytes: size, committed_bytes })
      });
    reply(prepare.id, SftpCommand.TransferPrepare, 0);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(3));
    let state = emptyTransferChecksumState();
    const chunks = fake.sent.slice(1).map((frame) => parseSftpBinaryFrame(frame as Uint8Array)!);
    for (const chunk of chunks) {
      expect(chunk.cmd).toBe(SftpCommand.TransferWrite);
      const sha256 = await sha256Hex(chunk.raw);
      expect(JSON.parse(chunk.data!)).toMatchObject({ sha256, transfer_id });
      state = await chainTransferChecksum(state, sha256);
    }
    reply(chunks[1]!.id, SftpCommand.TransferWrite, size);
    expect(fake.sent).toHaveLength(3);
    reply(chunks[0]!.id, SftpCommand.TransferWrite, sftpBinaryPayloadMax);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(4));
    const commit = lastSent(fake);
    expect(JSON.parse(commit.data!)).toMatchObject({ sha256: state, size, conflict_policy: "session" });
    reply(commit.id, SftpCommand.TransferCommit, size, "completed");
    await expect(upload).resolves.toBeUndefined();
  });

  it("queues an empty IDE upload behind a file until the first commit succeeds", async () => {
    const { fake, socket } = openSocket();
    const client = operationsFor(socket, "/workspace");
    const first = client.operations.uploadFile(new File(["x"], "first"));
    const second = client.operations.uploadFile(new File([], "empty"));
    const reply = (id: string, cmd: SftpCommand, transfer_id: string, total_bytes: number, committed_bytes: number) =>
      fake.receive({
        id,
        type: SftpMessageType.Data,
        cmd,
        data: JSON.stringify({
          transfer_id,
          total_bytes,
          committed_bytes,
          state: cmd === SftpCommand.TransferCommit ? "completed" : "ready"
        })
      });
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    expect(client.uploadTasks.value.map((task) => task.status)).toEqual(["uploading", "queued"]);
    const prepare = lastSent(fake);
    const id = JSON.parse(prepare.data!).transfer_id;
    reply(prepare.id, SftpCommand.TransferPrepare, id, 1, 0);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(2));
    const chunk = parseSftpBinaryFrame(fake.sent[1] as Uint8Array)!;
    reply(chunk.id, SftpCommand.TransferWrite, id, 1, 1);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(3));
    expect(client.uploadProgress.value).toBe(100);
    reply(lastSent(fake).id, SftpCommand.TransferCommit, id, 1, 1);
    await first;
    await vi.waitFor(() => expect(fake.sent).toHaveLength(4));
    const empty = lastSent(fake);
    const emptyId = JSON.parse(empty.data!).transfer_id;
    expect(emptyId).not.toBe(id);
    reply(empty.id, SftpCommand.TransferPrepare, emptyId, 0, 0);
    await vi.waitFor(() => expect(fake.sent).toHaveLength(5));
    const commit = lastSent(fake);
    expect(commit.cmd).toBe(SftpCommand.TransferCommit);
    expect(JSON.parse(commit.data!)).toMatchObject({ size: 0, sha256: emptyTransferChecksumState() });
    reply(commit.id, SftpCommand.TransferCommit, emptyId, 0, 0);
    await second;
    expect(client.uploadTasks.value).toEqual([]);
  });

  it("creates an empty file without overwriting an existing one", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;
    const create = operations.createFileAt("/workspace/new.txt");
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    const request = parseSftpBinaryFrame(fake.sent[0] as Uint8Array)!;
    expect(request.cmd).toBe(SftpCommand.Save);
    expect(request.raw).toHaveLength(0);
    expect(JSON.parse(request.data!)).toMatchObject({
      path: "/workspace/new.txt",
      size: 0,
      expected_version: "absent"
    });
    fake.receive({ id: request.id, type: SftpMessageType.Data, cmd: SftpCommand.Save, data: "{}" });
    await expect(create).resolves.toBeUndefined();
  });

  it("rejects failed mutations", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;

    const remove = operations.removePath("/workspace/readme.txt");
    await nextMessage();
    const removeRequest = lastSent(fake);
    fake.receive({
      id: removeRequest.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.Remove,
      err: "permission denied"
    });
    await expect(remove).rejects.toBeInstanceOf(SftpPermissionDeniedError);
  });

  it("renames an entry over the mutation channel", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;

    const rename = operations.renamePath("/workspace/old.txt", "new.txt");
    await nextMessage();
    const request = lastSent(fake);
    expect(request).toMatchObject({ type: SftpMessageType.Data, cmd: SftpCommand.Rename });
    expect(JSON.parse(request.data || "{}")).toMatchObject({ path: "/workspace/old.txt", new_name: "new.txt" });

    fake.receive({
      id: request.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.Rename,
      data: SftpDataStatus.Ok
    });
    await expect(rename).resolves.toBeUndefined();
  });

  it("saves file bytes and returns the remote entry", async () => {
    const { fake, socket } = openSocket();
    const operations = operationsFor(socket, "/workspace").operations;
    const entry = {
      name: "readme.txt",
      size: "2",
      perm: "-rw-r--r--",
      mod_time: "2026-08-17T08:00:00Z",
      type: "file",
      is_dir: false
    };

    const save = operations.saveFile("/workspace/readme.txt", new TextEncoder().encode("hi"), {
      expectedVersion: "3"
    });
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    const request = parseSftpBinaryFrame(fake.sent[0] as Uint8Array)!;
    expect(request).toMatchObject({ type: SftpMessageType.Data, cmd: SftpCommand.Save });
    expect(new TextDecoder().decode(request.raw)).toBe("hi");
    expect(JSON.parse(request.data || "{}")).toMatchObject({
      path: "/workspace/readme.txt",
      size: 2,
      expected_version: "3",
      force: false
    });

    fake.receive({
      id: request.id,
      type: SftpMessageType.Data,
      cmd: SftpCommand.Save,
      data: JSON.stringify(entry)
    });
    await expect(save).resolves.toEqual(entry);
  });

  it("refreshes the token and ticket only when reconnect is explicitly invoked", async () => {
    const activeContext = ref({ ...context });
    const connect = vi.fn();
    const beforeReconnect = vi.fn();
    const retry = useSftpRetry(activeContext, { connect } as never, {
      beforeReconnect,
      hostAdapter: {
        sftp: { exchangeConnectToken: vi.fn().mockResolvedValue({ id: "fresh-token" }) },
        createTicket: vi.fn().mockResolvedValue({ ticket: "fresh-ticket" }),
        isDesktopRuntime: vi.fn().mockReturnValue(false)
      } as never
    });

    await retry.reconnect();

    expect(activeContext.value).toMatchObject({ tokenId: "fresh-token", ticket: "fresh-ticket" });
    expect(beforeReconnect).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledWith(activeContext.value);
  });
});

describe("sFTP multi-target distribution", () => {
  it("creates an isolated batch input group for every destination", () => {
    const sourceEndpoint = { id: "sftp:source", label: "Source" };
    const groups = buildSftpDistributionGroups({
      distributionId: "release-42",
      sourceEndpoint,
      sourcePath: "/tmp/release/",
      entries: [
        { name: "app.tar.gz", size: "1024" },
        { name: "config.env", size: "64" },
        { name: "invalid", size: "not-a-number" }
      ],
      targets: [
        { endpoint: { id: "sftp:target-a", label: "Target A" }, destinationPath: "/opt/app/" },
        { endpoint: { id: "sftp:target-b", label: "Target B" }, destinationPath: "/srv/releases" },
        { endpoint: sourceEndpoint, destinationPath: "/same-endpoint" }
      ],
      conflictPolicy: "overwrite"
    });

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.destination.id)).toEqual(["sftp:target-a", "sftp:target-b"]);
    expect(groups[0]?.inputs).toHaveLength(2);
    expect(groups[0]?.inputs[0]).toMatchObject({
      batchId: "sftp-dist:release-42::target::sftp%3Atarget-a",
      source: { name: "app.tar.gz", size: 1024, path: "/tmp/release/app.tar.gz" },
      destinationPath: "/opt/app",
      conflictPolicy: "overwrite"
    });
    expect(groups[1]?.inputs[1]).toMatchObject({
      source: { name: "config.env", size: 64, path: "/tmp/release/config.env" },
      destinationPath: "/srv/releases"
    });
  });

  it("preserves byte progress and partial status for mixed terminal outcomes", () => {
    const task = (status: FileTransferStatus, size: number, confirmedBytes: number) =>
      ({ status, source: { size }, confirmedBytes }) as FileTransferTask;
    const tasks = [task("completed", 100, 100), task("canceled", 150, 0)];

    expect(finishedTransferCount(tasks)).toBe(2);
    expect(sftpTransferProgress(tasks)).toBe(40);
    expect(sftpTransferGroupStatus(tasks)).toBe("partial");
  });

  it("keeps byte progress while a group still has active tasks", () => {
    const tasks = [
      { status: "completed", source: { size: 100 }, confirmedBytes: 100 },
      { status: "transferring", source: { size: 150 }, confirmedBytes: 0 }
    ] as FileTransferTask[];

    expect(finishedTransferCount(tasks)).toBe(1);
    expect(sftpTransferProgress(tasks)).toBe(40);
    expect(sftpTransferGroupStatus(tasks)).toBe("transferring");
  });
});

describe("sFTP feature tour", () => {
  it("covers the primary file-management workflow in both languages", () => {
    const translate = (messages: unknown) => (key: string) => {
      const value = key.split(".").reduce<unknown>((current, segment) => {
        if (!current || typeof current !== "object") return undefined;
        return (current as Record<string, unknown>)[segment];
      }, messages);
      if (typeof value !== "string") throw new TypeError(`Missing translation: ${key}`);
      return value;
    };
    const chineseSteps = buildSftpTourSteps(translate(zhMessages));
    const englishSteps = buildSftpTourSteps(translate(enMessages));

    expect(SFTP_TOUR_STORAGE_KEY).toBe("koko:sftp-tour:v3");
    expect(chineseSteps).toHaveLength(6);
    expect(englishSteps).toHaveLength(chineseSteps.length);
    expect(chineseSteps.map((step) => typeof step.element)).toEqual([
      "function",
      "function",
      "function",
      "function",
      "function",
      "function"
    ]);
    expect(chineseSteps[0]?.popover?.title).toBe("SFTP 文件工作区");
    expect(englishSteps[0]?.popover?.title).toBe("SFTP file workspace");
    expect(chineseSteps[4]?.popover?.title).toBe("添加远程 SFTP");
    expect(chineseSteps[5]?.popover?.title).toBe("下载与传输中心");
    expect(chineseSteps[5]?.popover?.description).toContain("zip");
    expect(chineseSteps[5]?.popover?.description).toContain("传输中心");
    expect(englishSteps[5]?.popover?.description).toContain("zip");
    expect(englishSteps[5]?.popover?.description).toContain("Transfer Center");
    expect(chineseSteps[5]?.popover?.side).toBe("top");
  });

  it("keeps the SFTP interaction translation trees aligned", () => {
    const leafKeys = (value: unknown, prefix = ""): string[] => {
      if (!value || typeof value !== "object") return [prefix];
      return Object.entries(value).flatMap(([key, child]) => leafKeys(child, prefix ? `${prefix}.${key}` : key));
    };
    const zhKoko = zhMessages.koko;
    const enKoko = enMessages.koko;

    for (const section of ["fileManagement", "localFile", "sftpTransferCenter", "sftpTour"] as const) {
      expect(leafKeys(enKoko[section]).sort()).toEqual(leafKeys(zhKoko[section]).sort());
    }
  });
});

describe("sftp wire errors", () => {
  const t = (key: string) => key;

  it("classifies koko SSH_FX err strings", () => {
    expect(classifySftpWireError({ err: 'sftp: "Permission denied" (SSH_FX_PERMISSION_DENIED)' })).toBe(
      "permission_denied"
    );
    expect(classifySftpWireError({ err: 'sftp: "No such file" (SSH_FX_NO_SUCH_FILE)' })).toBe("path_not_found");
    expect(classifySftpWireError({ err: "operation unsupported" })).toBe("unsupported");
    expect(classifySftpWireError({ err: "connection lost" })).toBe("connection_lost");
    expect(classifySftpWireError({ error_code: "sftp_file_conflict", err: "remote file changed" })).toBe("conflict");
    expect(classifySftpWireError({ err: "file already exists" })).toBe("already_exists");
    expect(classifySftpWireError({ err: 'sftp: "File already exists" (SSH_FX_FILE_ALREADY_EXISTS)' })).toBe(
      "already_exists"
    );
    expect(classifySftpWireError({ err: "Session expired or not found" })).toBe("session_expired");
    expect(isSftpDisconnectCause(new Error("connection lost"))).toBe(true);
    expect(isSftpDisconnectCause(new Error(SFTP_REQUEST_TIMEOUT_ERROR))).toBe(true);
    expect(isSftpDisconnectCause(new Error("file already exists"))).toBe(false);
  });

  it("maps classified errors to file-management copy", () => {
    expect(sftpOperationErrorMessage(new Error(SFTP_OPERATION_UNSUPPORTED_ERROR), t)).toBe(
      "koko.fileManagement.operationUnsupported"
    );
    expect(sftpOperationErrorMessage(new Error(SFTP_CONNECTION_LOST_ERROR), t)).toBe(
      "koko.fileManagement.connectionClosed"
    );
    expect(sftpOperationErrorMessage(new SftpPermissionDeniedError(), t)).toBe(
      "koko.fileManagement.pathPermissionDenied"
    );
    expect(sftpOperationErrorMessage(new Error("file already exists"), t)).toBe("koko.sftpEditor.nameAlreadyExists");
    expect(sftpOperationErrorMessage(new Error("Session expired or not found"), t)).toBe("koko.fileManagement.expired");
  });
});

describe("sftp upload permission", () => {
  it("requires an explicit write permission in the connection capabilities", () => {
    expect(sftpCanUpload(null)).toBe(false);
    expect(
      sftpCanUpload(
        parseSftpCapabilities(
          JSON.stringify({
            capabilities: {
              web_sftp: {
                schema_version: 1,
                file_editor: {
                  enabled: false,
                  read: true,
                  write: false,
                  save: { version: 1, expected_version: true, force: true, max_bytes: 10 }
                }
              }
            }
          })
        )
      )
    ).toBe(false);
    const writable = parseSftpCapabilities(
      JSON.stringify({
        capabilities: {
          web_sftp: {
            schema_version: 1,
            file_editor: {
              enabled: true,
              read: true,
              write: true,
              save: { version: 1, expected_version: true, force: true, max_bytes: 10 }
            }
          }
        }
      })
    );
    expect(sftpCanUpload(writable)).toBe(true);
  });
});
