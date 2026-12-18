import type { CompiledTerminalHighlightRule, TerminalHighlightRule } from "~/shared/terminalHighlights";
import type { IBufferCell, IDecoration, IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { watch } from "vue";
import { compileTerminalHighlightRules, findTerminalHighlightSpans } from "~/shared/terminalHighlights";

interface CellRef {
  row: number;
  col: number;
  width: number;
}

/** A visible logical line (with its wrapped rows) that has matches, and the decorations drawn on it. */
interface ScannedLine {
  /** Follows the first row as the buffer scrolls. */
  marker: IMarker;
  /** Text when scanned; an unchanged line is not matched again. */
  text: string;
  rowMarkers: IMarker[];
  decorations: IDecoration[];
}

// Single huge lines (minified JSON, base64) are left plain.
const MAX_LINE_LENGTH = 8000;
// Streaming output is rescanned at most this often; scrolling back is rescanned on the next frame.
const OUTPUT_SCAN_MS = 100;

/**
 * Colors rule matches on the visible rows with xterm decorations; the data written to the terminal is not changed, so
 * copy/paste, search and recordings see the original output.
 *
 * Only the rows in the viewport are scanned: on the next frame after scrolling back, a resize or a rule change, and at
 * most every OUTPUT_SCAN_MS while output streams. Lines whose text did not change are not matched again, and lines
 * that leave the viewport release their decorations. Hidden terminals are not scanned until they are visible again.
 */
export class TerminalHighlighter {
  private rules: CompiledTerminalHighlightRule[];
  private lines: ScannedLine[] = [];
  /** Text of visible rows without matches, by first row, so they are not matched again. */
  private plain = new Map<number, string>();
  private frame = 0;
  private outputTimer: ReturnType<typeof setTimeout> | null = null;
  private full = true;
  private visible = true;
  private pending = false;
  private cell: IBufferCell | undefined;
  private readonly disposables: IDisposable[] = [];
  private readonly visibilityObserver: IntersectionObserver | null = null;

  constructor(
    private readonly terminal: Terminal,
    rules: readonly TerminalHighlightRule[] = []
  ) {
    this.rules = compileTerminalHighlightRules(rules);
    this.disposables.push(
      terminal.onWriteParsed(() => this.scheduleOutput()),
      // Output also scrolls the buffer; only a viewport moved away from the bottom is the user scrolling.
      terminal.onScroll(() => {
        const buffer = terminal.buffer.active;
        if (buffer.viewportY === buffer.baseY) this.scheduleOutput();
        else this.schedule();
      }),
      terminal.onResize(() => this.rebuild()),
      terminal.buffer.onBufferChange(() => this.rebuild())
    );
    if (terminal.element && typeof IntersectionObserver !== "undefined") {
      this.visibilityObserver = new IntersectionObserver((entries) => {
        this.setVisible(entries.some((entry) => entry.isIntersecting));
      });
      this.visibilityObserver.observe(terminal.element);
    }
    this.schedule();
  }

  setRules(rules: readonly TerminalHighlightRule[]) {
    this.rules = compileTerminalHighlightRules(rules);
    this.rebuild();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.outputTimer) clearTimeout(this.outputTimer);
    this.outputTimer = null;
    this.visibilityObserver?.disconnect();
    this.clearAll();
    for (const disposable of this.disposables) disposable.dispose();
  }

  private setVisible(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible && this.pending) {
      this.pending = false;
      this.schedule();
    }
  }

  private rebuild() {
    this.full = true;
    this.schedule();
  }

  private scheduleOutput() {
    if (this.outputTimer) return;
    this.outputTimer = setTimeout(() => {
      this.outputTimer = null;
      this.schedule();
    }, OUTPUT_SCAN_MS);
  }

  private schedule() {
    if (!this.visible) {
      this.pending = true;
      return;
    }
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.scan();
    });
  }

  private disposeLine(line: ScannedLine) {
    for (const decoration of line.decorations) decoration.dispose();
    for (const marker of line.rowMarkers) marker.dispose();
  }

  private clearAll() {
    for (const line of this.lines) this.disposeLine(line);
    this.lines = [];
    this.plain.clear();
  }

  private scan() {
    if (this.full || this.rules.length === 0) this.clearAll();
    this.full = false;
    if (this.rules.length === 0) return;

    const buffer = this.terminal.buffer.active;
    const top = this.logicalStart(buffer.viewportY);
    const bottom = Math.min(buffer.viewportY + this.terminal.rows - 1, buffer.length - 1);
    const byStart = new Map<number, ScannedLine>();
    const plain = this.plain;
    this.plain = new Map();
    this.lines = this.lines.filter((line) => {
      const y = line.marker.line;
      const keep = !line.marker.isDisposed && y >= top && y <= bottom;
      if (keep) byStart.set(y, line);
      else this.disposeLine(line);
      return keep;
    });

    let y = top;
    while (y <= bottom) {
      const rows = [y];
      while (y + rows.length < buffer.length && buffer.getLine(y + rows.length)?.isWrapped) rows.push(y + rows.length);
      this.refreshLine(rows, byStart, plain);
      y += rows.length;
    }
  }

  private logicalStart(y: number) {
    const buffer = this.terminal.buffer.active;
    while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
    return y;
  }

  private refreshLine(rows: number[], byStart: Map<number, ScannedLine>, plain: Map<number, string>) {
    const buffer = this.terminal.buffer.active;
    const text = rows
      .map((row, index) => buffer.getLine(row)?.translateToString(index === rows.length - 1) ?? "")
      .join("");
    const start = rows[0]!;
    const existing = byStart.get(start);
    if (existing?.text === text) return;
    // Row numbers shift when scrollback is trimmed; comparing the text catches that.
    if (!existing && plain.get(start) === text) {
      this.plain.set(start, text);
      return;
    }
    if (existing) {
      this.disposeLine(existing);
      this.lines.splice(this.lines.indexOf(existing), 1);
    }
    if (!text.trim() || text.length > MAX_LINE_LENGTH || findTerminalHighlightSpans(text, this.rules).length === 0) {
      this.plain.set(start, text);
      return;
    }

    const { text: cellText, cells } = this.readCells(rows);
    const markers = new Map<number, IMarker>();
    const decorations: IDecoration[] = [];
    for (const span of findTerminalHighlightSpans(cellText, this.rules)) {
      this.decorateSpan(cells, span.start, span.end, span.rule, markers, decorations);
    }
    const first = markers.get(start) ?? this.marker(start);
    if (!first) {
      for (const decoration of decorations) decoration.dispose();
      for (const marker of markers.values()) marker.dispose();
      return;
    }
    markers.set(start, first);
    this.lines.push({ marker: first, text, rowMarkers: [...markers.values()], decorations });
  }

  /** Reads cell by cell so every UTF-16 unit maps to its cell, including wide characters and emoji. */
  private readCells(rows: number[]) {
    const buffer = this.terminal.buffer.active;
    let text = "";
    const cells: CellRef[] = [];
    for (const row of rows) {
      const line = buffer.getLine(row);
      if (!line) continue;
      for (let col = 0; col < line.length; col++) {
        this.cell = line.getCell(col, this.cell);
        const cell = this.cell;
        if (!cell) continue;
        const width = cell.getWidth();
        if (width === 0) continue;
        const chars = cell.getChars() || " ";
        text += chars;
        for (let unit = chars.length; unit > 0; unit--) cells.push({ row, col, width });
      }
    }
    return { text, cells };
  }

  /** One decoration per row a match covers. */
  private decorateSpan(
    cells: CellRef[],
    start: number,
    end: number,
    rule: TerminalHighlightRule,
    markers: Map<number, IMarker>,
    decorations: IDecoration[]
  ) {
    let row = -1;
    let x = 0;
    let right = 0;
    const flush = () => {
      if (row >= 0) this.decorate(row, x, right - x, rule, markers, decorations);
    };
    for (let i = start; i < end; i++) {
      const cell = cells[i];
      if (!cell) continue;
      if (cell.row !== row) {
        flush();
        row = cell.row;
        x = cell.col;
        right = x;
      }
      right = Math.max(right, cell.col + cell.width);
    }
    flush();
  }

  private marker(row: number) {
    const buffer = this.terminal.buffer.active;
    return this.terminal.registerMarker(row - (buffer.baseY + buffer.cursorY));
  }

  /** Decorations on the same row share one marker. */
  private decorate(
    row: number,
    x: number,
    width: number,
    rule: TerminalHighlightRule,
    markers: Map<number, IMarker>,
    decorations: IDecoration[]
  ) {
    if (width <= 0) return;
    let marker = markers.get(row);
    if (!marker) {
      marker = this.marker(row);
      if (!marker) return;
      markers.set(row, marker);
    }
    // Bottom layer: the selection is drawn over rule colors. Search matches share this layer and the search addon
    // re-registers them 200 ms after output, after this scan, so they stay on top.
    const decoration = this.terminal.registerDecoration({
      marker,
      x,
      width,
      foregroundColor: rule.foreground ?? undefined,
      backgroundColor: rule.background ?? undefined,
      layer: "bottom"
    });
    if (decoration) decorations.push(decoration);
  }
}

/** Highlights an opened terminal with the current rules until the returned function is called. */
export function watchTerminalHighlights(terminal: Terminal, rules: () => readonly TerminalHighlightRule[]) {
  const highlighter = new TerminalHighlighter(terminal, rules());
  const stop = watch(rules, (next) => highlighter.setRules(next), { deep: true });
  return () => {
    stop();
    highlighter.dispose();
  };
}
