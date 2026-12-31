export interface TaskTarget {
  path: string;
}

// Keep the selected organization and let Lina restore its own workspace.
export function jobConsoleLink(org: string) {
  return `/ui/#/jobs/overview${org ? `?oid=${encodeURIComponent(org)}` : ""}`;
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
export function taskTarget(input: string): TaskTarget | null {
  if (!/^\/tickets\/(my-tickets|assigned-tickets|tickets)(?:[/?#]|$)/.test(input)) return null;
  const url = new URL(input, "https://luna.invalid");
  if (url.pathname !== input.split(/[?#]/)[0] || /[%\\]/.test(url.pathname)) return null;
  url.searchParams.delete("workspace");
  return { path: url.pathname.replace(/\/$/, "") + url.search + url.hash };
}

export function editorLink(target: TaskTarget, org: string) {
  const url = new URL(target.path, "https://luna.invalid");
  if (org && !url.searchParams.has("oid")) url.searchParams.set("oid", org);
  return `/ui/?surface=luna#${url.pathname}${url.search}${url.hash}`;
}
