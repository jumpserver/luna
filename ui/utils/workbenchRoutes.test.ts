import { describe, expect, it } from "vitest";
import { editorLink, jobConsoleLink, taskTarget, ticketPath } from "./workbenchRoutes";

describe("luna workbench routing", () => {
  it("opens the standalone Lina job console without overriding the workspace", () => {
    expect(jobConsoleLink("org-1")).toBe("/ui/#/jobs/overview?oid=org-1");
    expect(jobConsoleLink("")).toBe("/ui/#/jobs/overview");
  });
  it("keeps the ticket organization and drops job workspace context", () => {
    const path = ticketPath({ id: "1", type: { value: "login_confirm" } }, "org1");
    const ticket = taskTarget(`${path}&workspace=personal`)!;
    expect(editorLink(ticket, "org2")).toBe("/ui/?surface=luna#/tickets/tickets/login-confirm/1?oid=org1");
  });
  it("preserves ticket drawer parameters and defaults to the current organization", () => {
    const target = taskTarget("/tickets/my-tickets?drawer=TicketDetail&drawerId=123")!;
    expect(editorLink(target, "org")).toBe(
      "/ui/?surface=luna#/tickets/my-tickets?drawer=TicketDetail&drawerId=123&oid=org"
    );
  });
  it.each([
    "/jobs/overview",
    "/jobs/quick-job?tab=file&workspace=personal",
    "/jobs/executions/123",
    "/jobs/scripts",
    "/tickets/tickets/../workflows",
    "/tickets/tickets/%2e%2e/workflows",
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
