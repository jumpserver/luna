import { expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useWorkbenchList } from "./useWorkbenchList";

it("discards old pages on filter changes and moves back after removing the last result", async () => {
  const scope = effectScope();
  const filter = ref("all");
  const pending = Promise.withResolvers<{ count: number; results: string[] }>();
  const load = vi.fn().mockResolvedValue({ count: 21, results: ["new"] });
  const data = scope.run(() => useWorkbenchList<string>(load, filter))!;
  await nextTick();
  load.mockReturnValueOnce(pending.promise);
  data.page.value = 2;
  await nextTick();
  expect(load).toHaveBeenLastCalledWith({ limit: 20, offset: 20 });
  filter.value = "ssh";
  await nextTick();
  pending.resolve({ count: 32, results: ["old"] });
  await nextTick();
  expect(data.page.value).toBe(1);
  expect(data.rows.value).toEqual(["new"]);
  load.mockResolvedValueOnce({ count: 20, results: [] });
  data.page.value = 2;
  await nextTick();
  await nextTick();
  expect(data.page.value).toBe(1);
  expect(load).toHaveBeenLastCalledWith({ limit: 20, offset: 0 });
  scope.stop();
});

it("loads five recent entries for a home card and ignores responses after leaving the account", async () => {
  const scope = effectScope();
  const pending = Promise.withResolvers<{ count: number; results: string[] }>();
  const load = vi.fn().mockReturnValue(pending.promise);
  const list = scope.run(() => useWorkbenchList<string>(load, undefined, 5))!;
  expect(load).toHaveBeenCalledWith({ limit: 5, offset: 0 });
  scope.stop();
  pending.resolve({ count: 1, results: ["previous account"] });
  await nextTick();
  expect(list.rows.value).toEqual([]);
  expect(list.count.value).toBe(0);
});
