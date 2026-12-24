export enum SftpMessageType {
  Connect = "CONNECT",
  Ping = "PING",
  Pong = "PONG",
  Data = "SFTP_DATA",
  Binary = "SFTP_BINARY",
  MCPManifest = "mcp.manifest",
  MCPRequest = "mcp.request",
  MCPResponse = "mcp.response",
  MCPCancel = "mcp.cancel",
  MCPCancelResult = "mcp.cancel_result",
  Error = "ERROR",
  Close = "CLOSE",
  Closed = "closed"
}

export enum SftpCommand {
  List = "list",
  Download = "download",
  Upload = "upload",
  Save = "save",
  TransferPrepare = "transfer_prepare",
  TransferRead = "transfer_read",
  TransferWrite = "transfer_write",
  TransferStatus = "transfer_status",
  TransferCommit = "transfer_commit",
  TransferCancel = "transfer_cancel",
  MakeDirectory = "mkdir",
  Rename = "rename",
  Remove = "rm"
}

export enum SftpDataStatus {
  Ok = "ok"
}

export enum SftpControlData {
  Pong = "pong"
}

export enum SftpWebSocketProtocol {
  Koko = "JMS-KOKO"
}

export enum SftpSocketFailureCode {
  ConnectionFailed = "connection_failed",
  ConnectionClosed = "connection_closed",
  ConnectionReset = "connection_reset",
  MalformedMessage = "malformed_message",
  SendFailed = "send_failed"
}

export const SFTP_REQUEST_TIMEOUT_ERROR = "sftp_request_timeout";
export const SFTP_FILE_CONFLICT_ERROR = "sftp_file_conflict";
export const SFTP_FILE_EXISTS_ERROR = "sftp_file_exists";
export const SFTP_PATH_NOT_FOUND_ERROR = "sftp_path_not_found";
export const SFTP_PERMISSION_DENIED_ERROR = "sftp_permission_denied";
export const SFTP_OPERATION_UNSUPPORTED_ERROR = "sftp_operation_unsupported";
export const SFTP_CONNECTION_LOST_ERROR = "sftp_connection_lost";
export const SFTP_INVALID_NAME_ERROR = "sftp_invalid_name";

export type SftpWireErrorKind =
  | "permission_denied"
  | "path_not_found"
  | "conflict"
  | "already_exists"
  | "unsupported"
  | "connection_lost"
  | "session_expired"
  | "invalid_name";

export function classifySftpWireError(message: { error_code?: string; err?: string }): SftpWireErrorKind | null {
  const code = (message.error_code || "").toLowerCase();
  const err = (message.err || "").toLowerCase();
  if (code === SFTP_FILE_CONFLICT_ERROR || err.includes("remote file changed")) return "conflict";
  if (
    code === SFTP_FILE_EXISTS_ERROR ||
    err.includes("file already exists") ||
    err.includes("ssh_fx_file_already_exists")
  )
    return "already_exists";
  if (
    code === SFTP_PERMISSION_DENIED_ERROR ||
    err.includes("permission denied") ||
    err.includes("ssh_fx_permission_denied")
  )
    return "permission_denied";
  if (
    code === SFTP_PATH_NOT_FOUND_ERROR ||
    err === "file does not exist" ||
    err === "no such file" ||
    err.includes("ssh_fx_no_such_file")
  )
    return "path_not_found";
  if (
    code === SFTP_OPERATION_UNSUPPORTED_ERROR ||
    err.includes("operation unsupported") ||
    err.includes("ssh_fx_op_unsupported")
  )
    return "unsupported";
  if (
    code === SFTP_CONNECTION_LOST_ERROR ||
    err.includes("connection lost") ||
    err.includes("ssh_fx_connection_lost") ||
    err.includes("no connection") ||
    err.includes("ssh_fx_no_connection")
  )
    return "connection_lost";
  if (err.includes("session expired") || err.includes("file management session has expired")) return "session_expired";
  if (code === SFTP_INVALID_NAME_ERROR || err === SFTP_INVALID_NAME_ERROR) return "invalid_name";
  return null;
}

export function isSftpDisconnectCause(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  const kind = classifySftpWireError({ error_code: message, err: message });
  return (
    kind === "connection_lost" ||
    kind === "session_expired" ||
    message === SFTP_REQUEST_TIMEOUT_ERROR ||
    message === SftpSocketFailureCode.SendFailed ||
    message === SftpSocketFailureCode.ConnectionClosed ||
    message === SftpSocketFailureCode.ConnectionFailed ||
    message === SftpSocketFailureCode.ConnectionReset
  );
}

export function sftpOperationErrorMessage(cause: unknown, t: (key: string) => string) {
  const message = cause instanceof Error ? cause.message : String(cause);
  switch (classifySftpWireError({ error_code: message, err: message })) {
    case "permission_denied":
      return t("koko.fileManagement.pathPermissionDenied");
    case "path_not_found":
      return t("koko.fileManagement.pathNotFound");
    case "unsupported":
      return t("koko.fileManagement.operationUnsupported");
    case "connection_lost":
      return t("koko.fileManagement.connectionClosed");
    case "already_exists":
      return t("koko.sftpEditor.nameAlreadyExists");
    case "session_expired":
      return t("koko.fileManagement.expired");
    case "invalid_name":
      return t("koko.fileManagement.invalidName");
    default:
      return message === SFTP_REQUEST_TIMEOUT_ERROR ? t("koko.fileManagement.requestTimeout") : message;
  }
}

export interface SftpFileEntry {
  name: string;
  size: string;
  perm: string;
  mod_time: string;
  type: string;
  is_dir: boolean;
  version?: string;
}

export interface SftpFileEditorCapability {
  enabled: boolean;
  read: boolean;
  write: boolean;
  save: {
    version: number;
    expected_version: boolean;
    force: boolean;
    max_bytes: number;
  };
}

export interface SftpCapabilities {
  schema_version: number;
  transfer_binary?: boolean;
  /** Koko streams one zip for several paths (`download` with `paths`). */
  download_archive?: boolean;
  file_editor: SftpFileEditorCapability;
}

interface SftpMessageBase {
  id: string;
  data?: string;
  raw?: string | number[] | Uint8Array;
  err?: string;
  error_code?: string;
  current_path?: string;
  version?: number;
  resource_session_id?: string;
}

export interface SftpDataMessage extends SftpMessageBase {
  type: SftpMessageType.Data;
  cmd: SftpCommand;
}

export interface SftpBinaryMessage extends SftpMessageBase {
  type: SftpMessageType.Binary;
}

export interface SftpMcpMessage extends SftpMessageBase {
  type:
    | SftpMessageType.MCPManifest
    | SftpMessageType.MCPRequest
    | SftpMessageType.MCPResponse
    | SftpMessageType.MCPCancel
    | SftpMessageType.MCPCancelResult;
  data: string;
  version: number;
  resource_session_id: string;
}

export interface SftpControlMessage extends SftpMessageBase {
  type:
    | SftpMessageType.Connect
    | SftpMessageType.Ping
    | SftpMessageType.Pong
    | SftpMessageType.Error
    | SftpMessageType.Close
    | SftpMessageType.Closed;
}

export type SftpWireMessage = SftpDataMessage | SftpBinaryMessage | SftpMcpMessage | SftpControlMessage;
export type SftpIncomingMessage = SftpWireMessage;

export interface SftpSocketFailure {
  code: SftpSocketFailureCode;
  message: string;
}

export interface SftpFileOperations {
  listDirectory: (path: string, options?: { background?: boolean; messageId?: string }) => Promise<SftpFileEntry[]>;
  createDirectory: (name: string) => Promise<void>;
  createDirectoryAt: (path: string) => Promise<void>;
  createFileAt: (path: string) => Promise<void>;
  renameEntry: (entry: SftpFileEntry, name: string) => Promise<void>;
  renamePath: (path: string, name: string) => Promise<void>;
  removeEntry: (entry: SftpFileEntry) => Promise<void>;
  removePath: (path: string) => Promise<void>;
  downloadEntry: (entry: SftpFileEntry) => Promise<void>;
  downloadPath: (path: string, isDir: boolean) => Promise<void>;
  /** Streams one zip of `paths`; `write` receives it in order (else it is saved in the browser). Resolves to its name. */
  downloadArchive: (
    paths: string[],
    options?: { onProgress?: (receivedBytes: number) => void; write?: (chunk: Uint8Array) => Promise<void> }
  ) => Promise<string>;
  readFile: (entry: SftpFileEntry, targetPath?: string) => Promise<Blob>;
  uploadFile: (file: File, targetPath?: string) => Promise<void>;
  uploadBlob: (fileName: string, blob: Blob, targetPath?: string) => Promise<void>;
  saveFile: (
    path: string,
    bytes: Uint8Array,
    options?: { expectedVersion?: string; force?: boolean }
  ) => Promise<SftpFileEntry>;
}

const messageTypes = new Set<string>(Object.values(SftpMessageType));
const commands = new Set<string>(Object.values(SftpCommand));

function optionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function optionalRaw(value: unknown): string | number[] | Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "number")) return value;
  return undefined;
}

export function isSftpCommand(value: unknown): value is SftpCommand {
  return typeof value === "string" && commands.has(value);
}

export function isSftpMessageType(value: unknown): value is SftpMessageType {
  return typeof value === "string" && messageTypes.has(value);
}

export function isSftpMcpMessageType(value: unknown): value is SftpMcpMessage["type"] {
  return (
    value === SftpMessageType.MCPManifest ||
    value === SftpMessageType.MCPRequest ||
    value === SftpMessageType.MCPResponse ||
    value === SftpMessageType.MCPCancel ||
    value === SftpMessageType.MCPCancelResult
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function sftpCanUpload(capabilities: SftpCapabilities | null | undefined) {
  return capabilities?.file_editor.write !== false;
}

export function parseSftpCapabilities(data?: string): SftpCapabilities | null {
  if (!data) return null;

  try {
    const connectInfo = JSON.parse(data) as unknown;
    if (!isRecord(connectInfo) || !isRecord(connectInfo.capabilities)) return null;
    const capability = connectInfo.capabilities.web_sftp;
    if (!isRecord(capability) || !isRecord(capability.file_editor)) return null;

    const editor = capability.file_editor;
    const save = editor.save;
    const schemaVersion = capability.schema_version;
    if (
      !isRecord(save) ||
      typeof schemaVersion !== "number" ||
      !Number.isInteger(schemaVersion) ||
      schemaVersion !== 1 ||
      typeof editor.enabled !== "boolean" ||
      typeof editor.read !== "boolean" ||
      typeof editor.write !== "boolean" ||
      typeof save.version !== "number" ||
      !Number.isInteger(save.version) ||
      save.version !== 1 ||
      typeof save.expected_version !== "boolean" ||
      typeof save.force !== "boolean" ||
      typeof save.max_bytes !== "number" ||
      !Number.isSafeInteger(save.max_bytes) ||
      save.max_bytes <= 0
    ) {
      return null;
    }

    return {
      schema_version: schemaVersion,
      transfer_binary: capability.transfer_binary === true,
      download_archive: capability.download_archive === 1,
      file_editor: {
        enabled: editor.enabled,
        read: editor.read,
        write: editor.write,
        save: {
          version: save.version,
          expected_version: save.expected_version,
          force: save.force,
          max_bytes: save.max_bytes
        }
      }
    };
  } catch {
    return null;
  }
}

export function parseSftpIncomingMessage(raw: unknown): SftpIncomingMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const message = raw as Record<string, unknown>;
  if (typeof message.id !== "string" || !isSftpMessageType(message.type)) return null;

  const base = {
    id: message.id,
    data: optionalString(message.data),
    raw: optionalRaw(message.raw),
    err: optionalString(message.err),
    error_code: optionalString(message.error_code),
    current_path: optionalString(message.current_path),
    version: typeof message.version === "number" ? message.version : undefined,
    resource_session_id: optionalString(message.resource_session_id)
  };

  if (message.type === SftpMessageType.Data) {
    if (!isSftpCommand(message.cmd)) return null;
    return { ...base, type: message.type, cmd: message.cmd };
  }

  if (message.type === SftpMessageType.Binary) return { ...base, type: message.type };
  if (isSftpMcpMessageType(message.type)) {
    if (typeof message.data !== "string" || typeof message.version !== "number") return null;
    if (typeof message.resource_session_id !== "string" || !message.resource_session_id) return null;
    return {
      ...base,
      type: message.type,
      data: message.data,
      version: message.version,
      resource_session_id: message.resource_session_id
    };
  }
  return { ...base, type: message.type };
}
