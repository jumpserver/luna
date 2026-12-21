import { expect, it } from "vitest";
import { definitionOffset, definitionSelection } from "./definitionPosition";

it("maps only a server position in the exact submitted definition to Monaco offsets", () => {
  const sql = "斯🎯\n失";
  const offset = (position: number) => definitionOffset(sql, { sql, position });
  expect([1, 2, 3, 4, 5].map(offset)).toEqual([0, 1, 3, 4, 5]);
  for (const position of [0, -2, 6, 1.5, Infinity]) expect(offset(position)).toBeUndefined();
  expect(definitionOffset(sql, { sql: "old", position: 3 })).toBeUndefined();
  expect(definitionOffset(sql)).toBeUndefined();
});

it("selects the identifier beginning at the reported position and otherwise preserves the caret", () => {
  const sql = '🎯 SELECT "未知""积分" + 12';
  const select = (position: number) => definitionSelection(sql, { sql, position })!;
  const quoted = select(10);
  expect(sql.slice(quoted.start, quoted.end)).toBe('"未知""积分"');
  const operator = select(19);
  expect(operator.start).toBe(operator.end);
  expect(definitionSelection(sql, { sql: "unrelated", position: 10 })).toBeUndefined();
});
