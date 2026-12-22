import type { CompletionSources } from "~/shared/terminalCompletion";
import type { ConnectorTerminalProfile } from "@jumpserver/connectors-core";
import type { AiCommandSuggestion, KokoTerminalCommandProfile } from "#koko/host";
import type { TerminalCommandSpec } from "./terminalCommandSpecs";
import { isSafeTerminalCommandHistory } from "#koko/host";
import { getTerminalCommandSpecSuggestions } from "./terminalCommandSpecs";

export interface TerminalCommandSuggestion {
  command: string;
  source: "history" | "snippet" | "spec" | "catalog" | "ask" | "ai";
  risk?: AiCommandSuggestion["risk"];
  /** Snippet name shown next to the command. */
  label?: string;
  /** What a spec subcommand, option or value does, shown under the command. */
  description?: string;
}

export interface TerminalCommandSnippet {
  name: string;
  command: string;
}

const MAX_SUGGESTIONS = 50;
const MAX_RECENT_SUGGESTIONS = 20;

/** History scope of one asset inside a user's history scope; ranked before the user's other history. */
export function terminalCommandAssetHistoryScope(scope: string, assetId?: string) {
  return scope && assetId ? `${scope}::asset::${assetId}` : "";
}

const CATALOGS: Record<KokoTerminalCommandProfile, string[]> = {
  linux: [
    "ls",
    "lsblk",
    "lsof",
    "cd",
    "pwd",
    "cat",
    "less",
    "head",
    "tail",
    "grep",
    "find",
    "cp",
    "mv",
    "rm",
    "mkdir",
    "touch",
    "chmod",
    "chown",
    "ps",
    "top",
    "df",
    "du",
    "free",
    "uname",
    "whoami",
    "ip",
    "ping",
    "curl",
    "wget",
    "ssh",
    "scp",
    "tar",
    "systemctl",
    "journalctl",
    "docker",
    "kubectl",
    "git"
  ],
  windows: [
    "Get-ChildItem",
    "Get-Content",
    "Get-Process",
    "Get-Service",
    "Get-Location",
    "Set-Location",
    "Copy-Item",
    "Move-Item",
    "Remove-Item",
    "New-Item",
    "Select-String",
    "Test-Connection",
    "Resolve-DnsName",
    "Invoke-WebRequest",
    "dir",
    "cd",
    "type",
    "copy",
    "move",
    "del",
    "mkdir",
    "tasklist",
    "systeminfo",
    "ipconfig",
    "ping",
    "whoami"
  ],
  mysql: [
    "SELECT",
    "SHOW",
    "DESCRIBE",
    "EXPLAIN",
    "USE",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "SET",
    "START TRANSACTION",
    "COMMIT",
    "ROLLBACK",
    "source",
    "status",
    "help",
    "quit"
  ],
  postgresql: [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "EXPLAIN",
    "SET",
    "SHOW",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "\\d",
    "\\dt",
    "\\l",
    "\\c",
    "\\x",
    "\\timing",
    "\\q"
  ],
  redis: [
    "GET",
    "SET",
    "DEL",
    "EXISTS",
    "EXPIRE",
    "TTL",
    "KEYS",
    "SCAN",
    "TYPE",
    "MGET",
    "MSET",
    "HGET",
    "HSET",
    "HGETALL",
    "LPUSH",
    "LRANGE",
    "SADD",
    "SMEMBERS",
    "ZADD",
    "ZRANGE",
    "INFO",
    "MONITOR",
    "AUTH",
    "SELECT",
    "QUIT"
  ],
  mongodb: [
    "show dbs",
    "show collections",
    "use",
    "db.getCollectionNames",
    "db.createCollection",
    "db.dropDatabase",
    "db.stats",
    "db.runCommand",
    "help",
    "exit"
  ],
  oracle: [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "DESCRIBE",
    "EXPLAIN PLAN",
    "SET",
    "SHOW",
    "COMMIT",
    "ROLLBACK",
    "CONNECT",
    "SPOOL",
    "@",
    "EXIT"
  ],
  dameng: [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "DESC",
    "EXPLAIN",
    "SET",
    "COMMIT",
    "ROLLBACK",
    "CONNECT",
    "START",
    "EXIT"
  ],
  sqlserver: [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "EXEC",
    "DECLARE",
    "SET",
    "USE",
    "BEGIN TRANSACTION",
    "COMMIT",
    "ROLLBACK",
    "GO",
    ":r",
    ":setvar",
    "QUIT"
  ]
};

const CASE_INSENSITIVE_PROFILES = new Set<KokoTerminalCommandProfile>([
  "windows",
  "mysql",
  "postgresql",
  "redis",
  "mongodb",
  "oracle",
  "dameng",
  "sqlserver"
]);

export function resolveTerminalCommandProfile(profile: ConnectorTerminalProfile = {}): KokoTerminalCommandProfile {
  const protocol = String(profile.protocol || "").toLowerCase();
  if (protocol === "winrm") return "windows";
  if (protocol === "mariadb" || protocol === "mysql") return "mysql";
  if (protocol === "pg" || protocol === "postgres" || protocol === "postgresql") return "postgresql";
  if (["redis", "mongodb", "oracle", "dameng", "sqlserver"].includes(protocol)) {
    return protocol as KokoTerminalCommandProfile;
  }
  const platform =
    `${profile.assetPlatform || ""} ${profile.assetType || ""} ${profile.assetCategory || ""}`.toLowerCase();
  return /windows|winserver|powershell/.test(platform) ? "windows" : "linux";
}

function candidateForTypedCase(command: string, prefix: string, profile: KokoTerminalCommandProfile) {
  if (!CASE_INSENSITIVE_PROFILES.has(profile) || profile === "mongodb") return command;
  if (prefix === prefix.toLowerCase()) return command.toLowerCase();
  if (prefix === prefix.toUpperCase()) return command.toUpperCase();
  return command;
}

/**
 * Whole-line suggestions: history and snippets match the full typed line; command specs (looked up by `spec`) complete
 * the word under the cursor on Linux; catalog entries only complete the first word. `manual` (opened by shortcut) lists
 * recent history for an empty line.
 */
export function getTerminalCommandSuggestions(
  profile: KokoTerminalCommandProfile,
  prefix: string,
  history: string[],
  options: {
    snippets?: TerminalCommandSnippet[];
    manual?: boolean;
    sources?: CompletionSources;
    spec?: (name: string) => TerminalCommandSpec | undefined;
  } = {}
): TerminalCommandSuggestion[] {
  const seen = new Set<string>();
  const result: TerminalCommandSuggestion[] = [];
  const candidateHistory = options.sources?.history === false ? [] : history;
  if (!prefix) {
    if (!options.manual) return [];
    for (const command of candidateHistory) {
      if (result.length >= MAX_RECENT_SUGGESTIONS) break;
      if (!isSafeTerminalCommandHistory(command) || seen.has(command)) continue;
      seen.add(command);
      result.push({ command, source: "history" });
    }
    return result;
  }
  const insensitive = CASE_INSENSITIVE_PROFILES.has(profile);
  const normalize = (value: string) => (insensitive ? value.toLowerCase() : value);
  const normalizedPrefix = normalize(prefix);
  const push = (suggestion: TerminalCommandSuggestion) => {
    const normalized = normalize(suggestion.command);
    if (
      result.length >= MAX_SUGGESTIONS ||
      !normalized.startsWith(normalizedPrefix) ||
      normalized === normalizedPrefix ||
      seen.has(normalized)
    ) {
      return;
    }
    seen.add(normalized);
    result.push(suggestion);
  };

  for (const command of candidateHistory) {
    if (isSafeTerminalCommandHistory(command)) push({ command, source: "history" });
  }
  for (const snippet of options.sources?.snippet === false ? [] : options.snippets || []) {
    if (isSafeTerminalCommandHistory(snippet.command)) {
      push({ command: snippet.command, source: "snippet", label: snippet.name });
    }
  }
  if (options.spec && profile === "linux" && options.sources?.spec !== false) {
    for (const { command, description } of getTerminalCommandSpecSuggestions(prefix, options.spec)) {
      if (isSafeTerminalCommandHistory(command)) push({ command, source: "spec", description });
    }
  }
  if (options.sources?.catalog !== false && !/\s/.test(prefix)) {
    for (const command of CATALOGS[profile]) {
      push({ command: candidateForTypedCase(command, prefix, profile), source: "catalog" });
    }
  }
  return result;
}

/** The next word of a suggestion suffix, up to and including the following space or slash. */
export function nextTerminalSuggestionChunk(suffix: string) {
  return /^\s*[^\s/]*[\s/]?/.exec(suffix)?.[0] || suffix;
}

export { isSafeTerminalCommandHistory } from "#koko/host";

function isControlCharacter(value: string) {
  const code = value.codePointAt(0) || 0;
  return code < 32 || code === 127;
}

type TerminalSuggestionKeyEvent = Pick<KeyboardEvent, "key" | "type"> &
  Partial<Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">>;

/**
 * Keys used while suggestions are open. Tab stays with the remote shell's own completion; → accepts the whole
 * suggestion and Ctrl+→ (⌥→ on macOS) its next word, like fish.
 */
export function terminalCommandSuggestionKeyAction(event: TerminalSuggestionKeyEvent, open: boolean, mac = false) {
  if (!open || event.type !== "keydown") return null;
  const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (event.key === "ArrowRight") {
    if (!modified) return "accept" as const;
    const wordModifier = mac ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey;
    return wordModifier && !event.metaKey && !event.shiftKey ? ("acceptWord" as const) : null;
  }
  if (modified) return null;
  if (event.key === "ArrowDown") return "next" as const;
  if (event.key === "ArrowUp") return "previous" as const;
  if (event.key === "Escape") return "close" as const;
  return null;
}

interface TerminalCommandEchoBuffer {
  baseY: number;
  cursorY: number;
  cursorX: number;
  cols?: number;
  getLine: (
    index: number
  ) => { translateToString: (trimRight?: boolean, start?: number, end?: number) => string } | undefined;
}

export function getTerminalCommandLineBeforeCursor(buffer: TerminalCommandEchoBuffer, endColumn = buffer.cursorX) {
  return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, endColumn) || "";
}

export function terminalCommandEchoContainsPrefix(buffer: TerminalCommandEchoBuffer, prefix: string) {
  if (!prefix) return false;
  const beforeCursor = getTerminalCommandLineBeforeCursor(buffer);
  if (beforeCursor.endsWith(prefix)) return true;
  const includingCursor = getTerminalCommandLineBeforeCursor(
    buffer,
    Math.min(buffer.cols ?? buffer.cursorX + 1, buffer.cursorX + 1)
  );
  if (includingCursor.endsWith(prefix)) return true;
  const previousIndex = buffer.baseY + buffer.cursorY - 1;
  if (previousIndex < 0) return false;
  const previous = buffer.getLine(previousIndex)?.translateToString(false) || "";
  return (previous + beforeCursor).endsWith(prefix) || (previous + includingCursor).endsWith(prefix);
}

export class TerminalCommandInputTracker {
  line = "";
  valid = true;

  /** The typed line without leading whitespace; empty when the line is unknown. */
  get prefix() {
    if (!this.valid) return "";
    return this.line.trimStart();
  }

  /** Remaining text of `command` after the typed prefix; empty when it does not continue the line. */
  suffix(command: string) {
    if (!this.valid) return "";
    const prefix = this.prefix;
    if (command.length <= prefix.length || command.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
      return "";
    }
    return command.slice(prefix.length);
  }

  /** Records text the client typed on the user's behalf. */
  append(text: string) {
    if (this.valid) this.line += text;
  }

  accept(command: string) {
    const suffix = this.suffix(command);
    this.append(suffix);
    return suffix;
  }

  handleData(data: string): { submitted?: string; changed: boolean } {
    if (data === "\r" || data === "\n") {
      const submitted = this.valid ? this.line.trim() : "";
      this.reset();
      return { submitted, changed: true };
    }
    if (data === "\x7F" || data === "\b") {
      if (this.valid) this.line = this.line.slice(0, -1);
      return { changed: true };
    }
    if (data === "\x15" || data === "\x03") {
      this.reset();
      return { changed: true };
    }
    // IMEs can commit a whole phrase in one xterm input event.
    if (data.length > 0 && data.length <= 512 && !Array.from(data).some(isControlCharacter)) {
      if (this.valid) this.line += data;
      return { changed: true };
    }
    this.valid = false;
    return { changed: true };
  }

  reset() {
    this.line = "";
    this.valid = true;
  }
}
