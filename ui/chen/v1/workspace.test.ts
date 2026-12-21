import { describe, expect, it } from "vitest";
import { archiveConnection, createQueryTab, queryDirty } from "./workspace";

describe("workspace query state", () => {
  it("treats a generated preview SELECT as clean but a generated query draft as dirty", () => {
    const preview = createQueryTab("orders", { database: "db", schema: "db" }, "SELECT * FROM orders", true);
    preview.kind = "preview";
    expect(queryDirty(preview)).toBe(false);
    const draft = createQueryTab("orders", { database: "db", schema: "db" }, "SELECT * FROM orders", true);
    expect(queryDirty(draft)).toBe(true);
  });

  it("keeps connection snapshots bounded in count and rows", () => {
    const query = createQueryTab("q", { database: "db", schema: "db" });
    query.rows = {
      id: "r",
      columns: [{ name: "id", data_type: "int" }],
      rows: Array.from({ length: 250 }, (_, i) => [i]),
      offset: 0,
      total_rows: 250,
      truncated: false
    };
    for (let i = 0; i < 12; i++) {
      query.console = { id: `c${i}`, state: "lost", database: "db", schema: "db" };
      archiveConnection(query, "s");
    }
    expect(query.history).toHaveLength(10);
    expect(query.history?.[0]?.consoleId).toBe("c2");
    expect(query.history?.[0]?.rows).toHaveLength(100);
    expect(query.history?.[0]?.truncated).toBe(true);
  });
});
