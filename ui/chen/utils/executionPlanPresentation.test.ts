import { describe, expect, it } from "vitest";
import { chenPlanFactLabelKey } from "~/chen/utils/executionPlanPresentation";

describe("chenPlanFactLabelKey", () => {
  it.each([
    ["Join Type", "ExecutionPlan.factJoinType"],
    ["Sort Key", "ExecutionPlan.factSortKey"],
    ["Strategy", "ExecutionPlan.factStrategy"],
    ["Group Key", "ExecutionPlan.factGroupKey"],
    ["Index Name", "ExecutionPlan.factIndexName"],
    ["CTE Name", "ExecutionPlan.factCteName"],
    ["Subplan Name", "ExecutionPlan.factSubplanName"],
    ["Parent Relationship", "ExecutionPlan.factParentRelationship"],
    ["Hash Cond", "ExecutionPlan.factHashCondition"],
    ["Join Filter", "ExecutionPlan.factJoinFilter"],
    ["Merge Cond", "ExecutionPlan.factMergeCondition"],
    ["Index Cond", "ExecutionPlan.factIndexCondition"],
    ["Filter", "ExecutionPlan.factFilter"],
    ["Output", "ExecutionPlan.factOutput"],
    ["Startup Cost", "ExecutionPlan.factStartupCost"]
  ])("maps %s to its translation key", (key, expected) => {
    expect(chenPlanFactLabelKey(key)).toBe(expected);
  });

  it("leaves unknown technical keys untranslated", () => {
    expect(chenPlanFactLabelKey("Predicate[0]")).toBeUndefined();
  });
});
