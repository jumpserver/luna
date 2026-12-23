import { describe, expect, it } from "vitest";
import type { GoEditMetadata, GoRows } from "./api";
import { createEditDraft, stageDeleteRows } from "./dataEditing";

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
  columns: [],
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
