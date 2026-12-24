import { describe, expect, it, vi } from "vitest";
import { nextTick, shallowRef } from "vue";
import { useSearchEnter } from "~/composables/useSearchEnter";

function setup() {
  const query = shallowRef("");
  const completedQuery = shallowRef("");
  const results = shallowRef<string[]>([]);
  const open = vi.fn();
  const { onEnter, pendingQuery } = useSearchEnter({
    query: () => query.value,
    completedQuery: () => completedQuery.value,
    results: () => results.value,
    open
  });
  const complete = async (text: string, items: string[]) => {
    results.value = items;
    completedQuery.value = text;
    await nextTick();
  };
  const enter = (init: Partial<KeyboardEvent> = {}) => {
    const event = { isComposing: false, repeat: false, preventDefault: vi.fn(), ...init } as unknown as KeyboardEvent;
    onEnter(event);
    return event;
  };
  return { query, open, pendingQuery, complete, enter };
}

describe("search Enter", () => {
  it("opens the first result when the results already match the typed text", async () => {
    const { query, open, complete, enter } = setup();
    query.value = " web ";
    await complete("web", ["web-01", "web-02"]);

    const event = enter();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenCalledExactlyOnceWith("web-01");
  });

  it("waits for the search of the typed text instead of opening an older result", async () => {
    const { query, open, pendingQuery, complete, enter } = setup();
    query.value = "10.0.0.1";
    await complete("10.0.0.1", ["10.0.0.1"]);
    query.value = "10.0.0.14";
    await nextTick();

    enter();
    expect(open).not.toHaveBeenCalled();
    expect(pendingQuery.value).toBe("10.0.0.14");

    await complete("10.0.0.14", ["10.0.0.14", "10.0.0.145"]);
    expect(open).toHaveBeenCalledExactlyOnceWith("10.0.0.14");
    expect(pendingQuery.value).toBe("");
  });

  it("drops a pending Enter when the text changes", async () => {
    const { query, open, pendingQuery, complete, enter } = setup();
    query.value = "db";
    await nextTick();
    enter();

    query.value = "db-0";
    await nextTick();
    expect(pendingQuery.value).toBe("");
    await complete("db-0", ["db-01"]);
    expect(open).not.toHaveBeenCalled();
  });

  it("ignores empty text, IME composition, key repeat and searches without results", async () => {
    const { query, open, pendingQuery, complete, enter } = setup();
    expect(enter().preventDefault).not.toHaveBeenCalled();

    query.value = "web";
    await complete("web", ["web-01"]);
    enter({ isComposing: true });
    enter({ repeat: true });
    expect(open).not.toHaveBeenCalled();

    query.value = "nothing";
    await nextTick();
    enter();
    await complete("nothing", []);
    expect(open).not.toHaveBeenCalled();
    expect(pendingQuery.value).toBe("");
  });
});
