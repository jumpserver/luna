import type { Terminal } from "@xterm/xterm";

/** A desktop notification requested by remote output; both fields are sanitized and length-capped. */
export interface TerminalNotification {
  title: string;
  body: string;
}

const TITLE_MAX = 120;
const BODY_MAX = 500;
const LIMIT_WINDOW_MS = 10_000;
const LIMIT_MAX = 4;
const OSC99_PENDING_MAX = 16;
const OSC99_PART_MAX = 4096;

const isHiddenChar = (code: number) =>
  code < 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069);

/** Drops C0/C1 controls and bidi overrides, collapses whitespace and caps the length in code points. */
export function sanitizeNotificationText(value: string, max: number) {
  let text = "";
  for (const char of value.slice(0, max * 4)) text += isHiddenChar(char.codePointAt(0)!) ? " " : char;
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  const capped =
    chars.length <= max
      ? chars
      : [
          ...chars
            .slice(0, max - 1)
            .join("")
            .trimEnd(),
          "…"
        ];
  return capped.join("");
}

/** OSC 9 (iTerm2/Windows Terminal). ConEmu uses `9;<digit>` for progress and other commands, which are ignored. */
export function parseOsc9(data: string): TerminalNotification | null {
  if (/^\d+(?:;|$)/.test(data) || !data.trim()) return null;
  return { title: "", body: data };
}

/** OSC 777 (urxvt/VTE): `notify;<title>;<body>`; other 777 commands are ignored. */
export function parseOsc777(data: string): TerminalNotification | null {
  const match = /^notify;(.*)$/is.exec(data);
  if (!match) return null;
  const rest = match[1]!;
  const separator = rest.indexOf(";");
  if (separator < 0) return rest.trim() ? { title: "", body: rest } : null;
  return { title: rest.slice(0, separator), body: rest.slice(separator + 1) };
}

function decodeBase64(value: string) {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.codePointAt(0)!));
  } catch {
    return "";
  }
}

/** OSC 99 (kitty): `<key=value:...>;<payload>`, where `d=0` chunks with the same `i` are joined until the last one. */
export function createOsc99Assembler() {
  const pending = new Map<string, TerminalNotification>();
  return (data: string): TerminalNotification | null => {
    const separator = data.indexOf(";");
    if (separator < 0) return null;
    const fields = new Map(
      data
        .slice(0, separator)
        .split(":")
        .map((token) => [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)] as const)
    );
    const id = fields.get("i") ?? "";
    const part = fields.get("p") ?? "title";
    // Icons, buttons, queries and close requests are not shown.
    if (part !== "title" && part !== "body") {
      if (part === "close") pending.delete(id);
      return null;
    }
    const payload = data.slice(separator + 1);
    const entry = pending.get(id) ?? { title: "", body: "" };
    pending.delete(id);
    entry[part] = (entry[part] + (fields.get("e") === "1" ? decodeBase64(payload) : payload)).slice(0, OSC99_PART_MAX);
    if (fields.get("d") === "0") {
      pending.set(id, entry);
      if (pending.size > OSC99_PENDING_MAX) pending.delete(pending.keys().next().value!);
      return null;
    }
    return entry;
  };
}

/** Parses OSC 9/99/777 payloads of one terminal, allowing at most 4 notifications per 10 seconds. */
export function createTerminalNotificationReader(now = Date.now) {
  const sent: number[] = [];
  const osc99 = createOsc99Assembler();
  return (ident: 9 | 99 | 777, data: string): TerminalNotification | null => {
    const parse = { 9: parseOsc9, 777: parseOsc777, 99: osc99 }[ident];
    const parsed = parse(data);
    if (!parsed) return null;
    const title = sanitizeNotificationText(parsed.title, TITLE_MAX);
    const body = sanitizeNotificationText(parsed.body, BODY_MAX);
    if (!title && !body) return null;
    const time = now();
    while (sent.length && time - sent[0]! >= LIMIT_WINDOW_MS) sent.shift();
    if (sent.length >= LIMIT_MAX) return null;
    sent.push(time);
    return body ? { title, body } : { title: "", body: title };
  };
}

/** Reports OSC 9, 99 and 777 notifications written to the terminal; returns a function that stops watching. */
export function watchTerminalNotifications(terminal: Terminal, report: (notification: TerminalNotification) => void) {
  const read = createTerminalNotificationReader();
  const handlers = ([9, 99, 777] as const).map((ident) =>
    terminal.parser.registerOscHandler(ident, (data) => {
      const notification = read(ident, data);
      if (notification) report(notification);
      return true;
    })
  );
  return () => {
    for (const handler of handlers) handler.dispose();
  };
}
