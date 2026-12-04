import { describe, expect, it } from "vitest";
import { formatChenTsv } from "~/chen/utils/dataGridCopy";
import { isNumericResultType, parseResultClipboard, resultFillCells, resultNumericValue } from "./resultFill";

const columns = ["column_0", "column_1", "column_2", "column_3"];
const bounds = (minRow: number, maxRow: number, minCol: number, maxCol: number) => ({
  minRow,
  maxRow,
  minCol,
  maxCol,
  displayedColIds: columns
});
const values = (cells: { rowIndex: number; colId: string; value: string }[]) =>
  cells.map((cell) => `${cell.rowIndex}:${cell.colId}=${cell.value}`);

describe("parseResultClipboard", () => {
  it("reads one value, a row and a block", () => {
    expect(parseResultClipboard("3266,40")).toEqual([["3266,40"]]);
    expect(parseResultClipboard("a\tb\n")).toEqual([["a", "b"]]);
    expect(parseResultClipboard("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"]
    ]);
    expect(parseResultClipboard("a\t\tc")).toEqual([["a", "", "c"]]);
  });

  it("reads back what the grid copies, quotes and line breaks included", () => {
    const rows = [
      { a: 'say "hi"', b: "line 1\nline 2" },
      { a: "tab\there", b: "plain" }
    ];
    const fields = [{ name: "a" }, { name: "b" }];
    expect(parseResultClipboard(formatChenTsv(rows, fields))).toEqual([
      ['say "hi"', "line 1\nline 2"],
      ["tab\there", "plain"]
    ]);
  });

  it("keeps a quote that does not close a value", () => {
    expect(parseResultClipboard('"unclosed')).toEqual([['"unclosed']]);
    expect(parseResultClipboard('"a" b\tc')).toEqual([['"a" b', "c"]]);
  });
});

describe("resultFillCells", () => {
  it("fills the whole selection with one value", () => {
    expect(values(resultFillCells(bounds(1, 3, 1, 1), 10, [["x"]]))).toEqual([
      "1:column_1=x",
      "2:column_1=x",
      "3:column_1=x"
    ]);
  });

  it("places a block from a single selected cell, cut at the grid edges", () => {
    const block = [
      ["a", "b", "c"],
      ["d", "e", "f"]
    ];
    expect(values(resultFillCells(bounds(8, 8, 2, 2), 9, block))).toEqual(["8:column_2=a", "8:column_3=b"]);
  });

  it("repeats a block over a larger selection", () => {
    expect(values(resultFillCells(bounds(0, 2, 0, 1), 10, [["a", "b"]]))).toEqual([
      "0:column_0=a",
      "0:column_1=b",
      "1:column_0=a",
      "1:column_1=b",
      "2:column_0=a",
      "2:column_1=b"
    ]);
  });

  it("fills nothing for empty values", () => {
    expect(resultFillCells(bounds(0, 1, 0, 0), 10, [])).toEqual([]);
  });
});

describe("resultNumericValue", () => {
  it("keeps database numbers", () => {
    for (const value of ["2722", "-2722.000000", "1e3", ".5", "+7"]) expect(resultNumericValue(value)).toBe(value);
  });

  it("converts Spanish decimals and thousands", () => {
    expect(resultNumericValue("3266,40")).toBe("3266.40");
    expect(resultNumericValue("-22309,33")).toBe("-22309.33");
    expect(resultNumericValue("1.234,5")).toBe("1234.5");
    expect(resultNumericValue("1.234.567")).toBe("1234567");
  });

  it("rejects text that is not a number", () => {
    for (const value of ["", "abc", "1,2,3", "12 €", "1.2.3,4,5"]) expect(resultNumericValue(value)).toBeNull();
  });
});

it("recognises numeric column types", () => {
  expect(isNumericResultType("DECIMAL")).toBe(true);
  expect(isNumericResultType("INT UNSIGNED")).toBe(true);
  expect(isNumericResultType("VARCHAR")).toBe(false);
});
