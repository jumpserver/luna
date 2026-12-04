// Fill several result cells at once: paste over a selection, clear it or type
// one value into all of it. Pure helpers; the grid applies the cells it returns.
import { resultTypeBadge } from "./resultGrid";

export interface ResultFillBounds {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  displayedColIds: string[];
}

export interface ResultFillCell {
  rowIndex: number;
  colId: string;
  value: string;
}

// Read clipboard text as tab-separated rows. Quoted values follow formatChenTsv
// (and spreadsheets): "a""b" is a"b and may hold tabs or line breaks. A quote
// that does not close is taken literally, so any text pastes.
export function parseResultClipboard(text: string): string[][] {
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let index = 0;
  while (index <= source.length) {
    let value: string;
    const close = source[index] === '"' ? closingQuote(source, index) : -1;
    if (close !== -1) {
      value = source.slice(index + 1, close).replaceAll('""', '"');
      index = close + 1;
    } else {
      const end = nextSeparator(source, index);
      value = source.slice(index, end);
      index = end;
    }
    row.push(value);
    const separator = source[index];
    index += 1;
    if (separator !== "\t") {
      rows.push(row);
      row = [];
      if (separator === undefined) break;
    }
  }
  return rows;
}

function nextSeparator(source: string, from: number) {
  for (let index = from; index < source.length; index++) {
    if (source[index] === "\t" || source[index] === "\n") return index;
  }
  return source.length;
}

// The closing quote of a quoted value, only if a separator or the end follows it.
function closingQuote(source: string, open: number) {
  for (let index = open + 1; index < source.length; index++) {
    if (source[index] !== '"') continue;
    if (source[index + 1] === '"') {
      index++;
      continue;
    }
    const next = source[index + 1];
    return next === undefined || next === "\t" || next === "\n" ? index : -1;
  }
  return -1;
}

// Which cells a paste fills: one value fills the whole selection; a block pasted
// on a single cell starts there (cut at the last row and column); a block pasted
// on a larger selection repeats until it fills it.
export function resultFillCells(bounds: ResultFillBounds, rowCount: number, values: string[][]): ResultFillCell[] {
  const height = values.length;
  const width = Math.max(0, ...values.map((row) => row.length));
  if (!height || !width) return [];
  const single = bounds.minRow === bounds.maxRow && bounds.minCol === bounds.maxCol;
  const block = height > 1 || width > 1;
  const maxRow = single && block ? Math.min(rowCount - 1, bounds.minRow + height - 1) : bounds.maxRow;
  const maxCol =
    single && block ? Math.min(bounds.displayedColIds.length - 1, bounds.minCol + width - 1) : bounds.maxCol;
  const cells: ResultFillCell[] = [];
  for (let row = bounds.minRow; row <= maxRow; row++) {
    for (let col = bounds.minCol; col <= maxCol; col++) {
      const source = values[(row - bounds.minRow) % height]!;
      cells.push({
        rowIndex: row,
        colId: bounds.displayedColIds[col]!,
        value: source[(col - bounds.minCol) % width] ?? ""
      });
    }
  }
  return cells;
}

// A number pasted into a numeric column, as the database expects it. Spreadsheets
// and Navicat in Spanish copy "3266,40" or "1.234,5"; MariaDB would reject them.
// Returns null when the text is not a number in either form.
export function resultNumericValue(text: string): string | null {
  const value = text.trim();
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return value;
  if (/^[+-]?\d+,\d+$/.test(value)) return value.replace(",", ".");
  if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(value)) return value.replaceAll(".", "").replace(",", ".");
  return null;
}

export function isNumericResultType(type: string) {
  return resultTypeBadge(type) === "123";
}
