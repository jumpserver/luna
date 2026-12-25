import { describe, expect, it } from "vitest";
import { taskTarget, editorLink, ticketPath, spaceRef, spaceAllows, jobHeaders, jobAccess } from "./workbenchRoutes";
const team = "565240a4-5845-4331-9f6c-6e1c95c30aa4";
describe("luna workbench routing", () => {
  it("isolates workspace headers and actions", () => {
    const row = { id: team, type: { value: "team" }, name: "team", my_actions: [{ value: "view" }, "run"] };
    expect(jobHeaders(spaceRef(row))).toEqual({ "X-JMS-WORKSPACE": team });
    expect(jobHeaders(spaceRef({ ...row, type: "personal" }))).toEqual({});
    expect(spaceAllows(row, "run")).toBe(true);
    expect(spaceAllows(row, "view")).toBe(true);
    expect(spaceAllows(row, "edit")).toBe(false);
    expect(jobAccess(new Set(["ops.add_jobexecution"]), "add_jobexecution|filemanager")).toBe(false);
    expect(jobAccess(new Set(["rbac.view_filemanager"]), "add_jobexecution|filemanager")).toBe(true);
    expect(jobAccess(new Set(["ops.view_project"]), "view_script|view_project")).toBe(true);
  });
  it("keeps workspace choice across navigation without exposing it to tickets", () => {
    expect(taskTarget("/jobs/executions", team)?.space).toBe(team);
    expect(taskTarget("/jobs/executions?workspace=personal", team)?.space).toBe("personal");
    const ticket = taskTarget(ticketPath({ id: "1", type: { value: "login_confirm" } }, "org1"), team)!;
    expect(ticket.space).toBeUndefined();
    expect(editorLink(ticket, "org2")).toBe("/ui/?surface=luna#/tickets/tickets/login-confirm/1?oid=org1");
  });
  it("preserves drawer parameters and pins the editor to its own organization", () => {
    const target = taskTarget(`/jobs/scripts?drawer=AdhocDetail&drawerId=123&drawerTab=code&workspace=${team}`)!;
    expect(editorLink(target, "org")).toBe(
      `/ui/?surface=luna#/jobs/scripts?drawer=AdhocDetail&drawerId=123&drawerTab=code&workspace=${team}&oid=org`
    );
  });
  it.each([
    "https://site.example",
    "//site.example",
    "/jobs/scripts/../settings",
    "/jobs/scripts/%2e%2e/settings",
    "/jobs/settings",
    "/tickets/workflows",
    "/jobs/scripts?workspace=bad"
  ])("ignores non-user route %s", (path) => {
    expect(taskTarget(path)).toBeNull();
  });
});
