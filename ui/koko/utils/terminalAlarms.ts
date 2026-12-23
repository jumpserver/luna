import type { CompiledTerminalAlarmRule, TerminalAlarmRule } from "~/shared/terminalAlarms";
import type { IBuffer, IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { watch } from "vue";
import { compileTerminalAlarmRules, matchTerminalAlarmLine } from "~/shared/terminalAlarms";

const SCAN_DELAY_MS = 50;
// Output right after connecting (banner, MOTD, restored screen) is not reported.
const WARMUP_MS = 3000;
const MAX_LINE_LENGTH = 8000;
const ECHO_TTL_MS = 15_000;
const MAX_ECHOES = 20;

/** Text of the logical line on rows `from` to `to` of a buffer, with trailing spaces removed. */
function readLogicalLine(buffer: IBuffer, from: number, to: number) {
  let text = "";
  for (let row = from; row <= to; row++) text += buffer.getLine(row)?.translateToString(row === to) ?? "";
  return text.trimEnd();
}

/**
 * Finds the last occurrence of an alarm line in the normal buffer and returns it with up to `before` preceding lines,
 * keeping their indentation. Leading lines are dropped to stay within `maxChars`. A line no longer in the buffer is
 * returned alone. Reads the buffer only when called, so alarms keep no output.
 */
export function readTerminalAlarmContext(terminal: Terminal, line: string, { before = 20, maxChars = 4000 } = {}) {
  const buffer = terminal.buffer.normal;
  const lines: string[] = [];
  let end = buffer.length - 1;
  while (end >= 0 && lines.length <= before) {
    let start = end;
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
    const text = readLogicalLine(buffer, start, end);
    if (lines.length || text.trim() === line) lines.unshift(text);
    end = start - 1;
  }
  if (!lines.length) return line.slice(-maxChars);
  while (lines.length > 1 && lines.join("\n").length > maxChars) lines.shift();
  return lines.join("\n").slice(-maxChars);
}

/**
 * Checks each completed line of the normal buffer against alarm rules, including in hidden terminals.
 *
 * Lines are read from the buffer after xterm parses output, so escape sequences, carriage returns and wrapping are
 * already resolved. The alternate screen is skipped because full-screen programs redraw it. The line holding the cursor
 * when input with Enter is sent is the command echo and is skipped, as are later lines of multi-line input.
 */
export class TerminalAlarmDetector {
  private rules: CompiledTerminalAlarmRule[];
  /** First row not checked yet. */
  private next: IMarker | undefined;
  private readonly inputLines = new Set<IMarker>();
  private echoes: Array<{ text: string; until: number }> = [];
  private warmupEnds: number | undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly disposables: IDisposable[] = [];

  constructor(
    private readonly terminal: Terminal,
    rules: readonly TerminalAlarmRule[],
    private readonly onMatch: (rule: TerminalAlarmRule, line: string) => void,
    private readonly warmupMs = WARMUP_MS
  ) {
    this.rules = compileTerminalAlarmRules(rules);
    this.next = this.markerAt(0);
    this.disposables.push(
      terminal.onWriteParsed(() => {
        this.warmupEnds ??= Date.now() + this.warmupMs;
        this.schedule();
      })
    );
  }

  setRules(rules: readonly TerminalAlarmRule[]) {
    this.rules = compileTerminalAlarmRules(rules);
  }

  /** Called with every chunk of input sent to the session. */
  noteInput(data: string) {
    // Bracketed paste markers are not part of the echoed text.
    const lines = data
      .replaceAll("\x1B[200~", "")
      .replaceAll("\x1B[201~", "")
      .split(/\r\n?|\n/);
    if (lines.length < 2) return;
    const marker = this.terminal.registerMarker(0);
    if (marker) this.inputLines.add(marker);
    const until = Date.now() + ECHO_TTL_MS;
    for (const line of lines.slice(1, -1)) {
      const text = line.trim();
      if (text) this.echoes.push({ text, until });
    }
    this.echoes = this.echoes.slice(-MAX_ECHOES);
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.next?.dispose();
    for (const marker of this.inputLines) marker.dispose();
    this.inputLines.clear();
    for (const disposable of this.disposables) disposable.dispose();
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scan();
    }, SCAN_DELAY_MS);
  }

  private markerAt(row: number) {
    const buffer = this.terminal.buffer.active;
    return this.terminal.registerMarker(row - (buffer.baseY + buffer.cursorY));
  }

  private scan() {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== "normal") return;
    const now = Date.now();
    const report = this.warmupEnds !== undefined && now >= this.warmupEnds && this.rules.length > 0;
    this.echoes = this.echoes.filter((echo) => echo.until > now);
    const cursorRow = buffer.baseY + buffer.cursorY;
    // Trimmed scrollback restarts at the top; a cursor moved above the last check (clear, redraw) restarts there.
    const nextRow = this.next && !this.next.isDisposed && this.next.line >= 0 ? this.next.line : 0;
    let row = this.logicalStart(Math.min(nextRow, cursorRow));
    while (row < cursorRow) {
      let end = row;
      while (end + 1 < buffer.length && buffer.getLine(end + 1)?.isWrapped) end++;
      if (end >= cursorRow) break;
      const input = this.takeInputLine(row, end);
      if (report && !input) this.check(row, end);
      row = end + 1;
    }
    this.next?.dispose();
    this.next = this.markerAt(row);
  }

  private logicalStart(y: number) {
    const buffer = this.terminal.buffer.active;
    while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
    return y;
  }

  /** Whether an input marker falls on these rows; markers above them are stale and released. */
  private takeInputLine(from: number, to: number) {
    let found = false;
    for (const marker of this.inputLines) {
      if (!marker.isDisposed && marker.line > to) continue;
      found ||= !marker.isDisposed && marker.line >= from;
      marker.dispose();
      this.inputLines.delete(marker);
    }
    return found;
  }

  private check(from: number, to: number) {
    const line = readLogicalLine(this.terminal.buffer.active, from, to).trim();
    if (!line || line.length > MAX_LINE_LENGTH) return;
    const echo = this.echoes.findIndex((item) => line.includes(item.text));
    if (echo >= 0) {
      this.echoes.splice(echo, 1);
      return;
    }
    const rule = matchTerminalAlarmLine(line, this.rules);
    if (rule) this.onMatch(rule, line);
  }
}

/** Watches an opened terminal with the current rules; `noteInput` must see the input sent to the session. */
export function watchTerminalAlarms(
  terminal: Terminal,
  rules: () => readonly TerminalAlarmRule[],
  onMatch: (rule: TerminalAlarmRule, line: string) => void
) {
  const detector = new TerminalAlarmDetector(terminal, rules(), onMatch);
  const stop = watch(rules, (next) => detector.setRules(next), { deep: true });
  return {
    noteInput: (data: string) => detector.noteInput(data),
    stop: () => {
      stop();
      detector.dispose();
    }
  };
}
