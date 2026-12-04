import { describe, expect, it } from "vitest";
import type { GoEditMetadata, GoRows } from "./api";
import { createEditDraft, stageDeleteRows, stageDuplicateRows } from "./dataEditing";

const rows: GoRows = {
  id: "result_1",
  columns: [
    { name: "id", data_type: "INT" },
    { name: "name", data_type: "VARCHAR" }
  ],
  rows: [
    [1, "a"],
    [2, "b"]
  ],
  offset: 0,
  total_rows: 2,
  truncated: false
};
const metadata = (mode: GoEditMetadata["mode"]): GoEditMetadata => ({
  supported: true,
  mode,
  schema: "",
  table: "items",
  columns: [
    {
      index: 0,
      name: "id",
      data_type: "INT",
      editable: false,
      insertable: false,
      nullable: false,
      primary_key: true,
      generated: true
    },
    {
      index: 1,
      name: "name",
      data_type: "VARCHAR",
      editable: true,
      insertable: true,
      nullable: true,
      primary_key: false,
      generated: false
    }
  ],
  row_refs: ["r1", "r2"],
  version: "result_1"
});

describe("stageDeleteRows", () => {
  it.each(["table", "query"] as const)("stages deletions for a %s result", (mode) => {
    const draft = createEditDraft();
    draft.metadata = metadata(mode);
    expect(stageDeleteRows(draft, rows, [1])).toBe(true);
    expect(draft.changes).toEqual({ r2: { op: "delete", row_ref: "r2" } });
  });

  it("refuses without edit metadata or after a save that needs a refresh", () => {
    const draft = createEditDraft();
    expect(stageDeleteRows(draft, rows, [0])).toBe(false);
    draft.metadata = metadata("query");
    draft.refreshRequired = true;
    expect(stageDeleteRows(draft, rows, [0])).toBe(false);
    expect(draft.changes).toEqual({});
  });
});

describe("stageDuplicateRows", () => {
  it("copies insertable values and leaves the generated key to the database", () => {
    const draft = createEditDraft();
    draft.metadata = metadata("query");
    expect(stageDuplicateRows(draft, rows, [1], () => "new_1")).toBe(true);
    expect(draft.inserts).toEqual([{ id: "new_1", values: { 1: "b" } }]);
  });

  it("refuses without insertable columns, a selected existing row or after CSV import", () => {
    const draft = createEditDraft();
    draft.metadata = {
      ...metadata("query"),
      columns: metadata("query").columns.map((c) => ({ ...c, insertable: false }))
    };
    expect(stageDuplicateRows(draft, rows, [0], () => "x")).toBe(false);
    draft.metadata = metadata("table");
    expect(stageDuplicateRows(draft, rows, [5], () => "x")).toBe(false);
    draft.source = "csv";
    expect(stageDuplicateRows(draft, rows, [0], () => "x")).toBe(false);
    expect(draft.inserts).toEqual([]);
  });
});
