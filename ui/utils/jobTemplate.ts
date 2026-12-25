import { scriptModules } from "./jobScript";

export const jobModules = [...scriptModules, "huawei"];
export type JobSource = "script" | "project" | "inline";
export interface JobOption {
  id: string;
  name: string;
  address?: string;
}
type Link = string | JobOption | null;
type Choice = string | { value: string };
interface Targets {
  assets?: string[];
  nodes?: string[];
  groups?: unknown[];
  vars?: Record<string, unknown>;
  ranges?: unknown[];
}
export interface JobRecord {
  id: string;
  name: string;
  date_updated?: string;
  instant?: boolean;
  type: Choice;
  args?: string | null;
  module?: Choice | null;
  script?: Link;
  script_revision?: number | null;
  project?: Link;
  playbook?: Link;
  project_revision?: number | null;
  playbook_entry?: string;
  inventory?: Link;
  inventory_revision?: number | null;
  inventory_credentials?: string[];
  targets?: Targets;
  target_refs?: { assets?: Record<string, JobOption> } | null;
  assets?: string[];
  nodes?: Link[];
  target_group?: string;
  account_mode?: Choice;
  account_overrides?: unknown[];
  runas?: string;
  runas_policy?: Choice;
  timeout?: number;
  chdir?: string | null;
  comment?: string | null;
  is_periodic?: boolean;
  periodic_display?: string;
  variable_sets?: JobOption[];
  credentials?: JobOption[];
  variable?: unknown[];
  run_options?: Record<string, unknown>;
  latest_revision?: { version: number } | null;
  has_unpublished_changes?: boolean;
}
const value = (choice?: Choice | null) => (typeof choice === "string" ? choice : choice?.value);
export const resourceId = (link?: Link) => (typeof link === "string" ? link : link?.id || "");

export function jobEditorRoute(url: URL) {
  if (url.hash) return;
  const params = new URLSearchParams(url.search);
  params.delete("oid");
  if (url.pathname === "/jobs/job-templates/create") {
    const script = params.get("script") || "";
    const project = params.get("project") || "";
    if (params.size && (params.size !== 1 || !/^[\w-]+$/.test(script || project))) return;
    return { id: "", edit: true, script, project };
  }
  const match = url.pathname.match(/^\/jobs\/job-templates\/([\w-]+)\/update$/);
  if (match && !params.size && match[1] !== "create") return { id: match[1]!, edit: true, script: "", project: "" };
}

export function jobDraft(record?: JobRecord, preset?: { script: string; project: string }) {
  const script = record ? resourceId(record.script) : preset?.script || "";
  const project = record ? resourceId(record.project || record.playbook) : preset?.project || "";
  const source: JobSource = (record ? value(record.type) === "playbook" : !!project)
    ? "project"
    : script
      ? "script"
      : "inline";
  const inventory = resourceId(record?.inventory);
  return {
    name: record?.name || "",
    source,
    script,
    project,
    entry: record?.playbook_entry || "",
    args: record?.args || "",
    module: value(record?.module) || "shell",
    inventory,
    useInventory: !!inventory,
    assets: [...(record?.targets?.assets ?? record?.assets ?? [])],
    credentials: [...(record?.inventory_credentials || [])],
    group: record?.target_group || "",
    account: value(record?.account_mode) || "inherit",
    runas: record?.runas ?? "root",
    policy: value(record?.runas_policy) || "skip",
    timeout: record?.timeout ?? -1,
    chdir: record?.chdir || "",
    comment: record?.comment || ""
  };
}
export type JobForm = ReturnType<typeof jobDraft>;

export function advancedTargets(record?: JobRecord) {
  const targets = record?.targets;
  return !!(
    targets?.ranges?.length ||
    targets?.groups?.length ||
    targets?.nodes?.length ||
    record?.nodes?.length ||
    Object.keys(targets?.vars || {}).length ||
    record?.account_overrides?.length ||
    value(record?.account_mode) === "custom"
  );
}

// Preview and save must resolve the same inventory, group, account and source revision.
export function targetPreview(form: JobForm, record?: JobRecord) {
  const inventory = form.useInventory ? form.inventory : null;
  const script = form.source === "script" ? form.script : null;
  const advanced = advancedTargets(record);
  return {
    type: form.source === "project" ? "playbook" : "adhoc",
    module: form.module,
    script,
    script_revision: script && script === resourceId(record?.script) ? (record?.script_revision ?? null) : null,
    inventory,
    inventory_revision:
      inventory && inventory === resourceId(record?.inventory) ? (record?.inventory_revision ?? null) : null,
    targets: advanced ? record?.targets : { assets: inventory ? [] : form.assets, nodes: [], groups: [], vars: {} },
    target_group: form.source === "project" || (!inventory && !advanced) ? "" : form.group,
    account_mode: form.account,
    account_overrides: record?.account_overrides || [],
    runas: form.runas.trim(),
    runas_policy: form.policy
  };
}

export function jobPayload(form: JobForm, record?: JobRecord) {
  const {
    type,
    module,
    script,
    script_revision,
    inventory,
    inventory_revision,
    targets,
    account_mode,
    account_overrides,
    ...execution
  } = targetPreview(form, record);
  const project = form.source === "project" ? form.project : null;
  const previous = jobDraft(record);
  const changeSource =
    !record ||
    form.source !== previous.source ||
    (form.source === "inline" && (form.args !== previous.args || module !== previous.module)) ||
    (form.source === "script" && script !== previous.script) ||
    (form.source === "project" && (project !== previous.project || form.entry !== previous.entry));
  const changeTargets =
    !record ||
    (!advancedTargets(record) &&
      (form.useInventory !== previous.useInventory ||
        form.account !== previous.account ||
        (form.useInventory
          ? inventory !== previous.inventory ||
            JSON.stringify(form.credentials) !== JSON.stringify(previous.credentials)
          : JSON.stringify(form.assets) !== JSON.stringify(previous.assets))));
  // A source switch must clear stale references, including pins, in the same PATCH.
  // Leave schedules, variables, bindings and advanced target rules to their own editors.
  return {
    ...(!record ? { instant: false, is_periodic: false, run_after_save: false } : {}),
    ...(changeSource
      ? {
          type,
          module,
          script,
          script_revision,
          project,
          project_revision: project && project === previous.project ? (record?.project_revision ?? null) : null,
          playbook_entry: project ? form.entry : "",
          args: form.source === "inline" ? form.args : ""
        }
      : {}),
    ...(changeTargets
      ? {
          inventory,
          inventory_revision,
          targets,
          account_mode,
          account_overrides,
          inventory_credentials: inventory ? form.credentials : []
        }
      : {}),
    ...execution,
    name: form.name.trim(),
    timeout: form.timeout,
    chdir: project ? "" : form.chdir.trim(),
    comment: form.comment
  };
}

export function sameJobDraft(a: JobRecord, b: JobRecord) {
  const snapshot = (r: JobRecord) =>
    JSON.stringify([
      r.id,
      r.date_updated,
      r.latest_revision?.version,
      jobDraft(r),
      r.script_revision,
      r.project_revision,
      r.inventory_revision,
      r.targets,
      r.account_overrides,
      r.variable_sets,
      r.credentials,
      r.variable,
      r.run_options,
      r.is_periodic
    ]);
  return snapshot(a) === snapshot(b);
}
