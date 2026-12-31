import type { TerminalAlarmRule } from "~/shared/terminalAlarms";
import type { CompletionSources } from "~/shared/terminalCompletion";
import type { TerminalHighlightRule } from "~/shared/terminalHighlights";
import type { Extension } from "@codemirror/state";
import type { ITheme } from "@xterm/xterm";
import type { Component, InjectionKey, Ref } from "vue";

import { inject } from "vue";

export interface KokoWorkspaceTabPayload {
  id?: string;
  token?: KokoWorkspaceTabPayload;
  endpointUrl?: string;
  sftpParent?: string;
  actions?: Array<string | { value?: string; label?: string }>;
}

export interface KokoWorkspaceTab {
  id: string;
  assetId: string;
  assetName?: string;
  assetPlatform?: string;
  assetType?: string;
  assetCategory?: string;
  protocol?: string;
  account?: string;
  payload?: KokoWorkspaceTabPayload;
}

export type KokoTerminalCommandProfile =
  | "linux"
  | "windows"
  | "mysql"
  | "postgresql"
  | "redis"
  | "mongodb"
  | "oracle"
  | "dameng"
  | "sqlserver";

const SENSITIVE_TERMINAL_COMMAND_PATTERNS = [
  /(?:^|[^a-z0-9])(?:password|passwd|token|secret|api[_-]?key|authorization)(?:[^a-z0-9]|$)/i,
  /(?:^|\s)--?(?:password|passwd|pass|token|secret|api[_-]?key)(?:=|\s)/i,
  /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i,
  /\b(?:MYSQL_PWD|PGPASSWORD|REDISCLI_AUTH|AWS_SECRET_ACCESS_KEY|AZURE_CLIENT_SECRET)\s*=/i,
  /(?:^|\s)-u\s*[^\s:]+:\S+/i,
  /(?:^|\s)AUTH\s+\S+/i,
  /\bHELLO\s+\d+\s+AUTH\s+\S+/i,
  /\bdb\.auth\s*\(/i,
  /(?:^|\s)(?:CONNECT|sqlplus)\s+\S+\/\S+/i
];

function hasExecutableShortOption(command: string, executable: RegExp, option: RegExp) {
  return command.split(/&&|\|\||[;&|]/).some((segment) => {
    const match = executable.exec(segment);
    return Boolean(match && option.test(segment.slice(match.index + match[0].length)));
  });
}

function hasShortOptionCredential(command: string) {
  if (hasExecutableShortOption(command, /\bsshpass(?:\.exe)?\b/i, /(?:^|\s)-p(?:=|\s+)?\S+/)) return true;
  if (hasExecutableShortOption(command, /\bredis-cli(?:\.exe)?\b/i, /(?:^|\s)-a(?:=|\s+)?\S+/)) return true;
  if (hasExecutableShortOption(command, /\bsqlcmd(?:\.exe)?\b/i, /(?:^|\s)-P(?:=|\s+)?\S+/)) return true;
  return hasExecutableShortOption(
    command,
    /\b(?:mysql|mariadb|mysqldump|mysqladmin|mysqlsh|mycli)(?:\.exe)?\b/i,
    /(?:^|\s)-p(?:=|\s+)?\S+/
  );
}

function isTerminalCommandControlCharacter(value: string) {
  const code = value.codePointAt(0) || 0;
  return code < 32 || code === 127;
}

export function isSafeTerminalCommandHistory(command: unknown): command is string {
  return (
    typeof command === "string" &&
    command.length > 0 &&
    command.length <= 512 &&
    !Array.from(command).some(isTerminalCommandControlCharacter) &&
    !hasShortOptionCredential(command) &&
    !SENSITIVE_TERMINAL_COMMAND_PATTERNS.some((pattern) => pattern.test(command))
  );
}

export interface CommandSuggestionTurn {
  role: "user" | "assistant";
  content: string;
}
export interface AiCommandSuggestion {
  command: string;
  description: string;
  risk: "low" | "medium" | "high";
}
export interface KokoTerminalCommandSuggestionsAdapter {
  sources?: () => CompletionSources;
  listMode?: () => boolean;
  aiEnabled?: () => boolean;
  askAi?: (
    question: string,
    environment: KokoTerminalCommandProfile,
    history: CommandSuggestionTurn[],
    signal: AbortSignal,
    sessionId?: string
  ) => Promise<AiCommandSuggestion[]>;
  enabled: () => boolean;
  scope: () => string;
  loadHistory: (scope: string, profile: KokoTerminalCommandProfile) => Promise<string[]>;
  recordHistory: (scope: string, profile: KokoTerminalCommandProfile, command: string) => Promise<void>;
  clearHistory: (scope: string) => Promise<void>;
  /** The user's single-line snippets for this profile, offered after history. */
  snippets?: (profile: KokoTerminalCommandProfile) => Array<{ name: string; command: string }>;
  subscribeHistory?: (
    scope: string,
    profile: KokoTerminalCommandProfile,
    listener: (history: string[]) => void
  ) => () => void;
}

export interface KokoTerminalAlarmsAdapter {
  rules: () => readonly TerminalAlarmRule[];
  /** Called for each output line of a pane that matches a rule. */
  report: (paneId: string, rule: TerminalAlarmRule, line: string) => void;
}

export interface KokoTerminalActivityAdapter {
  /** Called when a pane's terminal renders output after its connection warm-up; the output itself is not passed. */
  report: (paneId: string) => void;
  /** Called when a pane's terminal closes, including before a reconnect. */
  clear: (paneId: string) => void;
}

export interface KokoEndpoint {
  host?: string;
  port?: string | number;
  http_port?: string | number;
  https_port?: string | number;
  value?: string;
}

export interface KokoSftpAsset {
  id: string;
  name: string;
}

export interface KokoSftpAccount {
  alias: string;
  date_expired: string;
  has_secret: boolean;
  has_username: boolean;
  id: string;
  name: string;
  secret_type: string;
  username: string;
  actions: Array<{ label: string; value: string }>;
}

export interface KokoSftpProtocol {
  name: string;
  port: number;
  public: boolean;
  setting?: unknown;
}

export interface KokoPreparedSftpAsset extends KokoSftpAsset {
  address: string;
  platform: string;
  zone: string;
  isActive: boolean;
  category: string;
  type: string;
  user?: string;
  comment?: string;
  permedAccounts?: KokoSftpAccount[];
  permedProtocols?: KokoSftpProtocol[];
}

export interface KokoSftpConnectionChoice {
  account: string;
  accountId?: string;
  accountMode?: "hosted" | "dynamic" | "manual" | "anonymous";
  manualUsername?: string;
  manualPassword?: string;
  hostedSecret?: string;
  inputSecretType?: string;
  personalCredentialId?: string;
  personalCredentialVersion?: number;
  personalCredentialSecretType?: string;
  savePersonalCredential?: boolean;
  dynamicPassword?: string;
}

export interface KokoSftpHostAdapter {
  organizationSelector: Component;
  assetTree: Component;
  currentOrganization: Ref<{ id: string; name: string } | null>;
  prepareAsset: (asset: KokoSftpAsset) => Promise<KokoPreparedSftpAsset>;
  useSessionCreator: () => (
    asset: KokoPreparedSftpAsset,
    connection?: KokoSftpConnectionChoice
  ) => Promise<{ tokenId: string }>;
  exchangeConnectToken: (tokenId: string) => Promise<{ id: string }>;
}

export interface KokoThemeAdapter {
  xterm: () => ITheme;
  codeMirror: () => Extension;
  codeMirrorSyntax: () => Extension;
  codeFontSize: () => number;
  ensureCodeMirror?: () => Promise<void>;
}

export interface KokoLocalFileEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymlink?: boolean;
}

export interface KokoLocalFileInfo {
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtime: Date | null;
}

export interface KokoLocalFilesAdapter {
  isAvailable: () => boolean;
  homeDir: () => Promise<string>;
  desktopDir: () => Promise<string>;
  downloadDir: () => Promise<string>;
  join: (...paths: string[]) => Promise<string>;
  dirname: (path: string) => Promise<string>;
  readDir: (path: string) => Promise<KokoLocalFileEntry[]>;
  stat: (path: string) => Promise<KokoLocalFileInfo>;
  statBatch: (path: string, names: string[]) => Promise<(KokoLocalFileInfo | null)[]>;
  extractZip?: (archivePath: string, destination: string) => Promise<void>;
  readFile: (path: string, range?: { offset: number; length: number }) => Promise<Uint8Array<ArrayBuffer>>;
  writeFile: (path: string, data: Uint8Array, range?: { offset: number }) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  mkdir: (path: string, options?: { recursive?: boolean }) => Promise<void>;
  rename: (oldPath: string, newPath: string) => Promise<void>;
  remove: (path: string, options?: { recursive?: boolean }) => Promise<void>;
  startAccessingSecurityScopedResource: (path: string) => Promise<void>;
  stopAccessingSecurityScopedResource: (path: string) => Promise<void>;
  chooseFolder: (title: string) => Promise<string | string[] | null>;
  revealItemInDir: (path: string) => Promise<void>;
}

export interface KokoHostAdapter {
  createTicket: (request: { baseUrl: string; tokenId: string }) => Promise<{ ticket?: string }>;
  getSmartEndpoint: (
    request: { protocol: string; assetId: string; token: string },
    orgId?: string
  ) => Promise<KokoEndpoint>;
  getWindowOrigin: () => string;
  isDesktopRuntime: () => boolean;
  markSessionConnected: (tabId: string) => void;
  markSessionDisconnected: (tabId: string, reason?: string, options?: { dismissible?: boolean }) => void;
  markSessionFailed: (tab: Pick<KokoWorkspaceTab, "id" | "assetId" | "protocol" | "account">, reason?: string) => void;
  registerSessionCloseGuard?: (tabId: string, guard: () => boolean | Promise<boolean>) => () => void;
  setSessionDetails: (tabId: string, details: Record<string, unknown>) => void;
  clearSessionDetails: (tabId: string) => void;
  canSplitSession: (tabId: string, direction: "horizontal" | "vertical") => boolean;
  splitSession: (tabId: string, direction: "horizontal" | "vertical") => void;
  localFiles: KokoLocalFilesAdapter;
  terminalCommandSuggestions?: KokoTerminalCommandSuggestionsAdapter;
  terminalActivity?: KokoTerminalActivityAdapter;
  terminalHighlightRules?: () => readonly TerminalHighlightRule[];
  terminalAlarms?: KokoTerminalAlarmsAdapter;
  /** Called for an OSC 9/99/777 notification from a pane's output; title and body are already sanitized. */
  notifyTerminal?: (paneId: string, notification: { title: string; body: string }) => void;
  sftp: KokoSftpHostAdapter;
  theme: KokoThemeAdapter;
}

export const kokoHostAdapterKey: InjectionKey<KokoHostAdapter> = Symbol("koko-host-adapter");
let kokoThemeAdapter: KokoThemeAdapter | undefined;

export function configureKokoThemeAdapter(adapter: KokoThemeAdapter) {
  kokoThemeAdapter = adapter;
}

export function getKokoThemeAdapter() {
  if (!kokoThemeAdapter) throw new Error("Koko theme adapter not configured");
  return kokoThemeAdapter;
}

export function useKokoHostAdapter() {
  const adapter = inject(kokoHostAdapterKey);
  if (!adapter) throw new Error("KokoHostAdapter not provided");

  return adapter;
}
