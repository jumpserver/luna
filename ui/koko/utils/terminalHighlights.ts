import type { CompiledTerminalHighlightRule, TerminalHighlightRule } from "~/shared/terminalHighlights";
import type { IBufferCell, IDecoration, IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { watch } from "vue";
import { compileTerminalHighlightRules, findTerminalHighlightSpans } from "~/shared/terminalHighlights";

interface RowRange {
  from: number;
  to: number;
}

interface CellRef {
  row: number;
  col: number;
  width: number;
}

/** Decorations of one logical line, including its wrapped rows. */
interface DecoratedLine {
  /** Follows the first row as the buffer scrolls. */
  marker: IMarker;
  /** Text when decorated; an unchanged line on the active page is not decorated again. */
  text: string;
  rowMarkers: IMarker[];
  decorations: IDecoration[];
}

const SCAN_DELAY_MS = 40;
// Single huge lines (minified JSON, base64) are skipped so a user regex cannot stall the UI.
const MAX_LINE_LENGTH = 8000;

/**
 * Colors rule matches with xterm decorations; the data written to the terminal is not changed.
 *
 * Only the viewport plus one screen above and below is decorated, because xterm keeps a trim listener per marker and
 * decorating the whole scrollback makes every new line expensive once it is full. Scrollback lines do not change, so
 * they are scanned once; lines on the active page can be rewritten by programs and are rescanned when their text
 * changes. The alternate screen is scanned the same way. Rule, size and buffer changes rebuild everything. Hidden
 * terminals are not scanned until they are visible again.
 */
export class TerminalHighlighter {
  private rules: CompiledTerminalHighlightRule[] = [];
  private lines: DecoratedLine[] = [];
  /** First and last scrollback row already scanned, on logical line boundaries. */
  private scannedFrom: IMarker | null = null;
  private scannedTo: IMarker | null = null;
  /** First row of the active page at the previous scan; rows that scrolled off it since then are checked again. */
  private pageTop: IMarker | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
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
      terminal.onWriteParsed(() => this.schedule()),
      terminal.onScroll(() => this.schedule()),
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
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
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

  private schedule() {
    if (!this.visible) {
      this.pending = true;
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scan();
    }, SCAN_DELAY_MS);
  }

  private disposeLine(line: DecoratedLine) {
    for (const decoration of line.decorations) decoration.dispose();
    for (const marker of line.rowMarkers) marker.dispose();
  }

  private clearAll() {
    for (const line of this.lines) this.disposeLine(line);
    this.lines = [];
    this.resetScanned();
    this.pageTop?.dispose();
    this.pageTop = null;
  }

  private resetScanned() {
    this.scannedFrom?.dispose();
    this.scannedTo?.dispose();
    this.scannedFrom = null;
    this.scannedTo = null;
  }

  private scan() {
    const buffer = this.terminal.buffer.active;
    if (this.full || this.rules.length === 0) this.clearAll();
    this.full = false;
    if (this.rules.length === 0) return;

    const pageStart = buffer.type === "alternate" ? buffer.baseY : this.logicalStart(buffer.baseY);
    const scrollback = this.scrollbackRange(pageStart);
    const byStart = this.keepLines(pageStart, scrollback);
    this.refreshRange(pageStart, Math.min(buffer.baseY + this.terminal.rows - 1, buffer.length - 1), byStart);
    this.refreshScrollback(scrollback, pageStart, byStart);
    this.pageTop?.dispose();
    this.pageTop = buffer.type === "normal" ? (this.marker(pageStart) ?? null) : null;
  }

  /** Scrollback kept decorated: from one screen above the viewport to one screen below it, up to the active page. */
  private scrollbackRange(pageStart: number): RowRange | null {
    const buffer = this.terminal.buffer.active;
    const rows = this.terminal.rows;
    if (buffer.type !== "normal" || pageStart === 0) return null;
    const from = this.logicalStart(Math.max(0, buffer.viewportY - rows));
    const to = this.logicalEnd(Math.min(pageStart - 1, buffer.viewportY + 2 * rows - 1), pageStart);
    return to < from ? null : { from, to };
  }

  /** Releases lines outside the active page and the scrollback range; xterm disposes trimmed rows itself. */
  private keepLines(pageStart: number, scrollback: RowRange | null) {
    const byStart = new Map<number, DecoratedLine>();
    this.lines = this.lines.filter((line) => {
      const y = line.marker.line;
      const inScrollback = scrollback !== null && y >= scrollback.from && y <= scrollback.to;
      const keep = !line.marker.isDisposed && y >= 0 && (y >= pageStart || inScrollback);
      if (keep) byStart.set(y, line);
      else this.disposeLine(line);
      return keep;
    });
    return byStart;
  }

  /** Scans scrollback rows not scanned yet, and rows that left the active page since the previous scan. */
  private refreshScrollback(scrollback: RowRange | null, pageStart: number, byStart: Map<number, DecoratedLine>) {
    const scannedFrom = this.alive(this.scannedFrom);
    const scannedTo = this.alive(this.scannedTo);
    this.resetScanned();
    if (!scrollback) return;
    const { from, to } = scrollback;
    if (scannedFrom === null || scannedTo === null || scannedTo < from || scannedFrom > to) {
      this.refreshRange(from, to, byStart);
    } else {
      if (from < scannedFrom) this.refreshRange(from, scannedFrom - 1, byStart);
      if (to > scannedTo) this.refreshRange(scannedTo + 1, to, byStart);
      const previousTop = this.alive(this.pageTop);
      if (previousTop !== null && previousTop < pageStart) {
        this.refreshRange(Math.max(from, previousTop), Math.min(to, pageStart - 1), byStart);
      }
    }
    this.scannedFrom = this.marker(from) ?? null;
    this.scannedTo = this.marker(to) ?? null;
  }

  private alive(marker: IMarker | null) {
    return marker && !marker.isDisposed && marker.line >= 0 ? marker.line : null;
  }

  private logicalStart(y: number) {
    const buffer = this.terminal.buffer.active;
    while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
    return y;
  }

  /** Last row of the logical line containing `y`, before `limit`. */
  private logicalEnd(y: number, limit: number) {
    const buffer = this.terminal.buffer.active;
    while (y + 1 < limit && buffer.getLine(y + 1)?.isWrapped) y++;
    return y;
  }

  private refreshRange(from: number, to: number, byStart: Map<number, DecoratedLine>) {
    const buffer = this.terminal.buffer.active;
    const end = Math.min(to, buffer.length - 1);
    let y = this.logicalStart(Math.max(0, from));
    while (y <= end) {
      const rows = [y];
      let next = y + 1;
      while (next < buffer.length && buffer.getLine(next)?.isWrapped) rows.push(next++);
      this.refreshLogicalLine(rows, byStart);
      y = next;
    }
  }

  private refreshLogicalLine(rows: number[], byStart: Map<number, DecoratedLine>) {
    const buffer = this.terminal.buffer.active;
    const text = rows
      .map((row, index) => buffer.getLine(row)?.translateToString(index === rows.length - 1) ?? "")
      .join("");
    const existing = byStart.get(rows[0]!);
    if (existing?.text === text) return;
    if (existing) {
      this.disposeLine(existing);
      this.lines.splice(this.lines.indexOf(existing), 1);
      byStart.delete(rows[0]!);
    }
    if (!text.trim() || text.length > MAX_LINE_LENGTH) return;
    if (findTerminalHighlightSpans(text, this.rules).length === 0) return;

    const { text: cellText, cells } = this.readCells(rows);
    const markers = new Map<number, IMarker>();
    const decorations: IDecoration[] = [];
    for (const span of findTerminalHighlightSpans(cellText, this.rules)) {
      this.decorateSpan(cells, span.start, span.end, span.rule, markers, decorations);
    }
    const first = markers.get(rows[0]!) ?? this.marker(rows[0]!);
    if (!first) {
      for (const decoration of decorations) decoration.dispose();
      for (const marker of markers.values()) marker.dispose();
      return;
    }
    markers.set(rows[0]!, first);
    const line: DecoratedLine = { marker: first, text, rowMarkers: [...markers.values()], decorations };
    this.lines.push(line);
    byStart.set(rows[0]!, line);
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
        // One entry per UTF-16 unit, so match indexes map to cells.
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
