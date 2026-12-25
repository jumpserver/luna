import type { ScriptRecord } from "./jobScript";
import { describe, expect, it } from "vitest";
import { sameScriptDraft, scriptDraft, scriptPayload, scriptRoute } from "./jobScript";
import { validScriptVariables } from "./snippetVariables";

const field = { name: "Branch", var_name: "branch", type: { value: "text" }, default_value: "dev" };
const record: ScriptRecord = {
  id: "test",
  name: "Demo",
  args: "echo demo",
  module: { value: "shell" },
  variable: [field]
};

describe("workbench scripts", () => {
  it("only handles standard script routes", () => {
    const route = (path: string) => scriptRoute(new URL(path, "https://luna.invalid"));
    expect(route("/jobs/scripts/create")).toEqual({ id: "", edit: true });
    expect(route("/jobs/scripts/test?oid=org")).toEqual({ id: "test", edit: false });
    expect(route("/jobs/scripts/test/update")).toEqual({ id: "test", edit: true });
    for (const path of [
      "/jobs/scripts",
      "/jobs/scripts/test?drawer=version",
      "/jobs/scripts/create?clone=x",
      "/jobs/projects/test",
      "/jobs/scripts/test/revisions"
    ])
      expect(route(path)).toBeUndefined();
  });
  it("does not submit unrelated variables when editing code", () => {
    const form = scriptDraft(record);
    form.args = "echo new";
    expect(scriptPayload(form, record)).toEqual({ name: "Demo", module: "shell", args: "echo new", comment: "" });
    form.variables![0]!.defaultValue = "main";
    expect(scriptPayload(form, record).variable).toMatchObject([
      { var_name: "branch", type: "text", default_value: "main" }
    ]);
    form.variables = [];
    expect(scriptPayload(form, record).variable).toEqual([]);
  });
  it.each([
    { type: "secret" },
    { type: "multi_select" },
    { group: "team" },
    { rules: { pattern: "abc" } },
    { has_secret_default: true },
    { default_value: 2 },
    { var_name: "" }
  ])("preserves advanced fields %j", (patch) => {
    const saved = { ...record, variable: [field, { ...field, ...patch }] };
    const form = scriptDraft(saved);
    expect(form.variables).toBeNull();
    expect(scriptPayload(form, saved)).not.toHaveProperty("variable");
  });
  it("detects another writer before saving or publishing", () => {
    expect(sameScriptDraft(record, { ...record, module: "shell" })).toBe(true);
    expect(sameScriptDraft(record, { ...record, args: "updated" })).toBe(false);
    expect(sameScriptDraft(record, { ...record, variable: [] })).toBe(false);
    expect(sameScriptDraft(record, { ...record, latest_revision: { version: 2 } })).toBe(false);
  });
  it("rejects conflicting parameter names and missing select options", () => {
    const item = scriptDraft(record).variables![0]!;
    expect(validScriptVariables([item])).toBe(true);
    expect(validScriptVariables([item, { ...item, varName: "jms_branch" }])).toBe(false);
    expect(validScriptVariables([{ ...item, type: "select" }])).toBe(false);
  });
});
