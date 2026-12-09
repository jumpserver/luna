import type { ChenStoredEntry } from "./localHistory";
import { describe, expect, it } from "vitest";
import { MAX_AGE_MS, MAX_ENTRIES, MAX_SQL_LENGTH, pruneEntries, upsertEntry } from "./localHistory";

const context = { database: "db", schema: "" };
const entry = (id: string, at: number, sql = "select 1"): ChenStoredEntry => ({
  id,
  kind: "draft",
  sql,
  context,
  at
});

describe("localHistory upsertEntry", () => {
  it("replaces an entry with the same id and keeps newest first", () => {
    const list = [entry("a", 2), entry("b", 1)];
    const next = upsertEntry(list, entry("b", 3, "select 2"), 10);
    expect(next.map((item) => [item.id, item.sql])).toEqual([
      ["b", "select 2"],
      ["a", "select 1"]
    ]);
  });

  it("drops the entry when the SQL is blank or too long", () => {
    const list = [entry("a", 2)];
    expect(upsertEntry(list, entry("a", 3, "  \n"), 10)).toEqual([]);
    expect(upsertEntry(list, entry("a", 3, "x".repeat(MAX_SQL_LENGTH + 1)), 10)).toEqual([]);
  });
});

describe("localHistory pruneEntries", () => {
  it("removes expired entries and caps the list", () => {
    const now = MAX_AGE_MS + 1000;
    const list = Array.from({ length: MAX_ENTRIES + 5 }, (_, index) => entry(String(index), now - index));
    list.push(entry("old", 0));
    const next = pruneEntries(list, now);
    expect(next).toHaveLength(MAX_ENTRIES);
    expect(next.some((item) => item.id === "old")).toBe(false);
    expect(next[0]!.id).toBe("0");
  });
});
