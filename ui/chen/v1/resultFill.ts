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

export interface ResultFillCell<T = string> {
  rowIndex: number;
  colId: string;
  value: T;
}

// Read clipboard text as tab-separated rows. Quoted values follow formatChenTsv
// (and spreadsheets): "a""b" is a"b and may hold tabs or line breaks. A quote
// that does not close is taken literally, so any text pastes.
export function parseResultClipboard(text: string): string[][] {
  const source = text.replace(/(?:\r\n?|\n)$/, "");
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
    if (separator === "\r" && source[index] === "\n") index++;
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
    if (source[index] === "\t" || source[index] === "\n" || source[index] === "\r") return index;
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
    return next === undefined || next === "\t" || next === "\n" || next === "\r" ? index : -1;
  }
  return -1;
}

// Which cells a paste fills: one value fills the whole selection; a block pasted
// on a single cell starts there (cut at the last row and column); a block pasted
// on a larger selection repeats until it fills it.
export function resultFillCells<T>(bounds: ResultFillBounds, rowCount: number, values: T[][]): ResultFillCell<T>[] {
  const height = values.length;
  const width = values[0]?.length || 0;
  if (!width || values.some((row) => row.length !== width)) return [];
  const single = bounds.minRow === bounds.maxRow && bounds.minCol === bounds.maxCol;
  const block = height > 1 || width > 1;
  const maxRow = single && block ? Math.min(rowCount - 1, bounds.minRow + height - 1) : bounds.maxRow;
  const maxCol =
    single && block ? Math.min(bounds.displayedColIds.length - 1, bounds.minCol + width - 1) : bounds.maxCol;
  const cells: ResultFillCell<T>[] = [];
  for (let row = bounds.minRow; row <= maxRow; row++) {
    for (let col = bounds.minCol; col <= maxCol; col++) {
      const source = values[(row - bounds.minRow) % height]!;
      cells.push({
        rowIndex: row,
        colId: bounds.displayedColIds[col]!,
        value: source[(col - bounds.minCol) % width]!
      });
    }
  }
  return cells;
}

// A number pasted into a numeric column, as the database expects it. Spreadsheets
// and Navicat in Spanish copy "3266,40" or "1.234,5"; MariaDB would reject them.
// Returns null when the text is not a number in either form.
export function resultNumericValue(text: string, type = ""): string | null {
  const value = text.trim();
  // A single comma followed by three digits may be a grouping separator.
  if (/^[+-]?\d{1,3},\d{3}$/.test(value)) return null;
  let normalized = value;
  if (/^[+-]?\d+,\d+$/.test(value)) normalized = value.replace(",", ".");
  else if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+|\.\d{3})$/.test(value))
    normalized = value.replaceAll(".", "").replace(",", ".");
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(normalized);
  if (!parts || (!parts[2] && !parts[3])) return null;
  if (/\b(?:u?int\d*|integer|tinyint|smallint|mediumint|bigint|serial\d*|bigserial|smallserial)\b/i.test(type)) {
    // Check integrality without rounding a BIGINT through JavaScript's Number.
    const digits = parts[2]! + (parts[3] || "");
    const point = parts[2]!.length + Number(parts[4] || 0);
    if (/[1-9]/.test(digits.slice(Math.max(0, point)))) return null;
  }
  return normalized;
}

export function isNumericResultType(type: string) {
  return resultTypeBadge(type) === "123";
}
