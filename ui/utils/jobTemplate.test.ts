import type { JobRecord } from "./jobTemplate";
import { describe, expect, it } from "vitest";
import { advancedTargets, jobDraft, jobEditorRoute, jobPayload, sameJobDraft, targetPreview } from "./jobTemplate";

const record: JobRecord = {
  id: "job1",
  name: "daily",
  type: { value: "adhoc" },
  module: { value: "shell" },
  script: { id: "s1", name: "script" },
  script_revision: 3,
  runas: "ops",
  runas_policy: { value: "skip" },
  is_periodic: true,
  inventory: { id: "env", name: "prod" },
  inventory_revision: 2,
  inventory_credentials: ["c1"],
  target_group: "web",
  targets: { assets: [], nodes: [], groups: [], vars: {} },
  latest_revision: { version: 1 }
};

describe("workbench job editor", () => {
  it("handles canonical create/edit and preselected resources, leaving legacy links intact", () => {
    const route = (path: string) => jobEditorRoute(new URL(path, "https://luna.invalid/jobs/job-templates/"));
    expect(route("create")?.id).toBe("");
    expect(route("create?script=s1")?.script).toBe("s1");
    expect(route("create?project=p1")?.project).toBe("p1");
    expect(route("job1/update?oid=org")?.id).toBe("job1");
    for (const path of [
      "job1",
      "create?script=s1&project=p1",
      "create?type=adhoc&id=x",
      "create?script=a%2Fb",
      "job1/update?drawer=advanced"
    ])
      expect(route(path)).toBeUndefined();
  });
  it("creates a reusable job, never silently running or scheduling it", () => {
    const draft = jobDraft(undefined, { script: "s1", project: "" });
    draft.name = " Test ";
    draft.assets = ["a1"];
    draft.args = "old";
    expect(jobPayload(draft)).toMatchObject({
      name: "Test",
      instant: false,
      is_periodic: false,
      run_after_save: false,
      type: "adhoc",
      script: "s1",
      args: "",
      targets: { assets: ["a1"] }
    });
  });
  it("keeps version pins for target preview and edits unrelated to the references", () => {
    const draft = jobDraft(record);
    expect(targetPreview(draft, record)).toMatchObject({
      script_revision: 3,
      inventory_revision: 2,
      target_group: "web",
      runas_policy: "skip"
    });
    draft.name = "renamed";
    const patch = jobPayload(draft, record);
    for (const field of [
      "script",
      "script_revision",
      "inventory",
      "inventory_revision",
      "inventory_credentials",
      "is_periodic",
      "owner",
      "run_as",
      "variable",
      "run_options",
      "credentials",
      "variable_sets"
    ])
      expect(patch).not.toHaveProperty(field);
  });
  it("clears the previous source and target pins together", () => {
    const form = jobDraft(record);
    form.source = "project";
    form.project = "p2";
    form.entry = "test.yml";
    form.useInventory = false;
    form.assets = ["a"];
    expect(jobPayload(form, record)).toMatchObject({
      type: "playbook",
      project: "p2",
      script: null,
      script_revision: null,
      inventory: null,
      inventory_revision: null,
      inventory_credentials: [],
      target_group: "",
      targets: { assets: ["a"] },
      playbook_entry: "test.yml",
      chdir: ""
    });
    form.source = "inline";
    form.args = "echo demo";
    expect(jobPayload(form, record)).toMatchObject({
      type: "adhoc",
      project: null,
      playbook_entry: "",
      args: "echo demo",
      target_group: ""
    });
    expect(targetPreview(form, record).target_group).toBe("");
  });
  it("retains complex selectors, variables and account rules", () => {
    const advanced = {
      ...record,
      inventory: null,
      targets: { nodes: ["n1"], groups: [{ name: "web" }], vars: { a: "b" } },
      account_mode: "custom",
      account_overrides: [{ kind: "nodes" }]
    };
    const form = jobDraft(advanced);
    expect(advancedTargets(advanced)).toBe(true);
    expect(targetPreview(form, advanced)).toMatchObject({
      targets: advanced.targets,
      account_overrides: advanced.account_overrides
    });
    const patch = jobPayload(form, advanced);
    for (const field of ["targets", "account_mode", "account_overrides", "inventory"])
      expect(patch).not.toHaveProperty(field);
  });
  it("checks versions and edits before publication without treating display-only metadata as changes", () => {
    expect(sameJobDraft(record, { ...record, target_refs: {} })).toBe(true);
    expect(sameJobDraft(record, { ...record, script_revision: 7 })).toBe(false);
    expect(sameJobDraft(record, { ...record, latest_revision: { version: 2 } })).toBe(false);
  });
});
