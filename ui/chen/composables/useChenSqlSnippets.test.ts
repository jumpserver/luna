import { describe, expect, it, vi } from "vitest";
import { useChenSqlSnippets } from "./useChenSqlSnippets";

function requestsWith(existing: unknown[]) {
  return {
    list: vi.fn(async () => ({ count: existing.length, results: existing })),
    create: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => ({}))
  };
}

const own = { id: "a1", name: "Report", args: "select 1", module: "mysql", scope: "private" };

describe("useChenSqlSnippets save", () => {
  it("creates a private snippet when the name is free", async () => {
    const requests = requestsWith([]);
    const snippets = useChenSqlSnippets(() => "mysql", requests);

    expect(await snippets.save("Report", "select 2")).toBe("created");
    expect(requests.list).toHaveBeenCalledWith(expect.objectContaining({ name: "Report", only_mine: true }));
    expect(requests.create).toHaveBeenCalledWith({
      name: "Report",
      args: "select 2",
      module: "mysql",
      scope: "private"
    });
  });

  it("reports an existing name instead of failing on the unique constraint", async () => {
    const requests = requestsWith([own]);
    const snippets = useChenSqlSnippets(() => "mysql", requests);

    expect(await snippets.save("Report", "select 2")).toBe("exists");
    expect(requests.create).not.toHaveBeenCalled();
    expect(requests.update).not.toHaveBeenCalled();
    expect(snippets.saving.value).toBe(false);
  });

  it("replaces the existing snippet when asked to", async () => {
    const requests = requestsWith([own]);
    const snippets = useChenSqlSnippets(() => "mysql", requests);

    expect(await snippets.save("Report", "select 2", false, true)).toBe("replaced");
    expect(requests.update).toHaveBeenCalledWith("a1", {
      name: "Report",
      args: "select 2",
      module: "mysql",
      scope: "private"
    });
    expect(requests.create).not.toHaveBeenCalled();
  });

  it("keeps a shared snippet shared when replacing it", async () => {
    const requests = requestsWith([{ ...own, scope: { value: "public", label: "Public" } }]);
    const snippets = useChenSqlSnippets(() => "mysql", requests);

    await snippets.save("Report", "select 2", false, true);
    expect(requests.update).toHaveBeenCalledWith("a1", expect.objectContaining({ scope: "public" }));
  });

  it("ignores a list match whose name differs", async () => {
    const requests = requestsWith([{ ...own, name: "report" }]);
    const snippets = useChenSqlSnippets(() => "mysql", requests);

    expect(await snippets.save("Report", "select 2")).toBe("created");
  });
});
