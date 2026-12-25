export interface TaskTarget {
  path: string;
  space?: string;
  assets?: { id: string; name: string; address?: string }[];
}

export interface JobSpace {
  id: string;
  name: string;
  type: string | { value: string };
  my_actions: (string | { value: string })[];
  capabilities?: { ops?: { quick_run?: boolean } };
}

export function spaceRef(space: JobSpace) {
  return (typeof space.type === "string" ? space.type : space.type.value) === "personal" ? "personal" : space.id;
}

export function spaceAllows(space: JobSpace, action: string) {
  return space.my_actions?.some((item) => (typeof item === "string" ? item : item.value) === action);
}

export function jobHeaders(space: string): Record<string, string> {
  return space === "personal" ? {} : { "X-JMS-WORKSPACE": space };
}

export const jobSections = (t: (key: string) => string) =>
  [
    ["overview", "i-lucide-layout-dashboard", t("Jobs.Overview"), ""],
    ["quick-job", "i-lucide-square-terminal", t("Workbench.QuickRun"), "add_jobexecution|filemanager"],
    ["job-templates", "i-lucide-calendar-clock", t("Jobs.Manage"), "view_jobtemplate"],
    ["executions", "i-lucide-history", t("Jobs.History"), "view_jobexecution"],
    ["scripts", "i-lucide-files", t("Jobs.Sources"), "view_script|view_project"],
    ["inventories", "i-lucide-boxes", t("Jobs.Environment"), "view_inventory|view_variableset|view_credential"],
    ["library", "i-lucide-store", t("Jobs.Market"), "view_script|view_project"]
  ] as const;

export function commandAccess(perms: Set<string>) {
  return ["ops.view_jobtemplate", "ops.add_jobtemplate", "ops.add_jobexecution"].every((perm) => perms.has(perm));
}

export function jobAccess(perms: Set<string>, rules: string) {
  return (
    !rules ||
    rules
      .split("|")
      .some((rule) =>
        rule === "add_jobexecution"
          ? commandAccess(perms)
          : perms.has(rule === "filemanager" ? "rbac.view_filemanager" : `ops.${rule}`)
      )
  );
}

export const taskSection = (path: string) => path.split(/[/?#]/)[2] || "";
export function ticketPath(row: { id: string; type?: { value?: string } }, org?: string) {
  const segment =
    new Map([
      ["apply_asset", "request-host-perm/"],
      ["login_asset_confirm", "login-host-confirm/"],
      ["login_confirm", "login-confirm/"],
      ["command_confirm", "command-confirm/"]
    ]).get(row.type?.value || "") || "";
  return `/tickets/tickets/${segment}${encodeURIComponent(row.id)}${org ? `?oid=${encodeURIComponent(org)}` : ""}`;
}

// Accept only user pages. Never turn arbitrary incoming URLs into editor sources.
export function taskTarget(input: string, fallback = "personal"): TaskTarget | null {
  if (
    !/^\/(jobs\/(overview|quick-job|job-templates|executions|scripts|projects|inventories|variable-sets|credentials|library)|tickets\/(my-tickets|assigned-tickets|tickets))(?:[/?#]|$)/.test(
      input
    )
  )
    return null;
  const url = new URL(input, "https://luna.invalid");
  if (url.pathname !== input.split(/[?#]/)[0] || /[%\\]/.test(url.pathname)) return null;
  const space = url.searchParams.get("workspace") ?? fallback;
  if (space !== "personal" && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(space)) return null;
  url.searchParams.delete("workspace");
  return {
    path: url.pathname.replace(/\/$/, "") + url.search + url.hash,
    ...(input.startsWith("/jobs/") ? { space } : {})
  };
}

export function editorLink(target: TaskTarget, org: string) {
  const url = new URL(target.path, "https://luna.invalid");
  if (target.space) url.searchParams.set("workspace", target.space);
  if (org && (target.space || !url.searchParams.has("oid"))) url.searchParams.set("oid", org);
  return `/ui/?surface=luna#${url.pathname}${url.search}${url.hash}`;
}
