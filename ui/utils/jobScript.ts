import { normalizeSnippetVariableDefinitions, serializeSnippetVariableDefinitions } from "./snippetVariables";

export const scriptModules = [
  "shell",
  "win_shell",
  "raw",
  "python",
  "mysql",
  "mariadb",
  "postgresql",
  "sqlserver",
  "oracle",
  "dameng",
  "oceanbase",
  "db2",
  "clickhouse"
];

export interface ScriptRecord {
  id: string;
  name: string;
  args: string;
  date_updated?: string;
  module: string | { value: string };
  comment?: string | null;
  latest_revision?: { version: number } | null;
  has_unpublished_changes?: boolean;
  variable?: {
    name: string;
    var_name: string;
    type: string | { value: string; label?: string };
    rules?: Record<string, unknown>;
    group?: string;
    default_value?: unknown;
    has_secret_default?: boolean;
  }[];
}

export function scriptRoute(url: URL) {
  // Keep clone, version and drawer links in the advanced editor.
  if ([...url.searchParams.keys()].some((key) => key !== "oid") || url.hash) return;
  if (url.pathname === "/jobs/scripts/create") return { id: "", edit: true };
  const match = url.pathname.match(/^\/jobs\/scripts\/([\w-]+)(\/update)?$/);
  if (match && match[1] !== "create") return { id: match[1]!, edit: !!match[2] };
}

export function scriptDraft(script?: ScriptRecord) {
  const raw = script?.variable || [];

  // The terminal editor only round-trips simple text and select parameters.
  const advanced = raw.some((field) => {
    const type = typeof field.type === "string" ? field.type : field.type?.value;
    return (
      !["text", "select"].includes(type) ||
      (field.default_value != null && typeof field.default_value !== "string") ||
      field.group ||
      field.has_secret_default ||
      Object.keys(field.rules || {}).length
    );
  });
  const variables = advanced ? null : normalizeSnippetVariableDefinitions(raw);
  return {
    name: script?.name || "",
    module: typeof script?.module === "string" ? script.module : script?.module?.value || "shell",
    args: script?.args || "",
    comment: script?.comment || "",
    variables: variables?.length === raw.length ? variables : null
  };
}

// Publishing freezes Core's current draft, not the editor buffer.
export function sameScriptDraft(a: ScriptRecord, b: ScriptRecord) {
  return (
    a.id === b.id &&
    a.date_updated === b.date_updated &&
    a.latest_revision?.version === b.latest_revision?.version &&
    a.name === b.name &&
    a.args === b.args &&
    a.comment === b.comment &&
    (typeof a.module === "string" ? a.module : a.module.value) ===
      (typeof b.module === "string" ? b.module : b.module.value) &&
    JSON.stringify(a.variable) === JSON.stringify(b.variable)
  );
}

export function scriptPayload(form: ReturnType<typeof scriptDraft>, previous?: ScriptRecord) {
  const { name, module, args, comment, variables } = form;
  const changed = variables && JSON.stringify(variables) !== JSON.stringify(scriptDraft(previous).variables);
  return {
    name: name.trim(),
    module,
    args,
    comment,
    ...(changed ? { variable: serializeSnippetVariableDefinitions(variables, "typed") } : {})
  };
}
