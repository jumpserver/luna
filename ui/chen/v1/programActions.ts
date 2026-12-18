import type {
  GoCatalogCapabilities,
  GoProgramAction,
  GoProgramDefinition,
  GoProgramDetail,
  GoProgramIdentity,
  GoProgramIntent,
  GoProgramKind
} from "./api";

import { ChenGoError } from "./api";

export function isProgramKind(kind?: string): kind is GoProgramKind {
  return kind === "procedure" || kind === "function" || kind === "trigger" || kind === "event";
}

export function isPostgresRoutine(dialect: string | undefined, kind: GoProgramKind): kind is "function" | "procedure" {
  return dialect === "postgresql" && (kind === "function" || kind === "procedure");
}

export function isMySQLRoutine(dialect: string | undefined, kind: GoProgramKind): kind is "function" | "procedure" {
  return dialect === "mysql" && (kind === "function" || kind === "procedure");
}

export function supportsMySQLRoutineEditor(
  dialect: string | undefined,
  kind: GoProgramKind,
  caps?: GoCatalogCapabilities
) {
  return isMySQLRoutine(dialect, kind) && !!caps?.collections.routine?.actions.includes(`${kind}SourceEditor`);
}

export function definitionStatusMessage(status: Exclude<GoProgramDefinition["status"], "complete">) {
  if (status === "unsupported") return "Chen.ProgramUnsupported";
  if (status === "truncated") return "Chen.GoOverviewDDLTruncated";
  return "Chen.ProgramDefinitionUnavailable";
}

export function needsRecordColumns(detail?: GoProgramDetail) {
  if (detail?.ref.kind !== "function") return false;
  const type = detail.properties.return_type_ref;
  return (
    typeof type === "object" &&
    type !== null &&
    !Array.isArray(type) &&
    type.schema === "pg_catalog" &&
    type.name === "record" &&
    !detail.parameters?.some((p) => ["OUT", "TABLE", "INOUT"].includes(p.mode))
  );
}

export function newProgramActionLabel(kind: GoProgramKind, t: (key: string) => string) {
  switch (kind) {
    case "function":
      return t("Chen.ProgramNewFunction");
    case "procedure":
      return t("Chen.ProgramNewProcedure");
    case "trigger":
      return t("Chen.ProgramNewTrigger");
    default:
      return t("Chen.ProgramAction.create");
  }
}

const icons: Record<GoProgramAction, string> = {
  fetchCursor: "i-lucide-list-end",
  readDefinition: "i-lucide-file-text",
  create: "i-lucide-plus",
  edit: "i-lucide-pencil",
  drop: "i-lucide-trash-2",
  invoke: "i-lucide-play",
  setState: "i-lucide-toggle-right",
  rename: "i-lucide-text-cursor-input"
};

export function programActions(
  object: GoProgramIdentity,
  actions: string[],
  ready: boolean,
  translate: (key: string) => string,
  select: (intent: GoProgramIntent) => void
) {
  const editComment = actions.includes("editComment") && ["function", "procedure"].includes(object.ref.kind);
  return (Object.keys(icons) as GoProgramAction[])
    .filter((action) => actions.includes(action) || (action === "edit" && editComment))
    .map((action) => ({
      label:
        action === "create"
          ? newProgramActionLabel(object.ref.kind, translate)
          : action === "edit" && editComment
            ? translate("Chen.ProgramEditComment")
            : translate(`Chen.ProgramAction.${action}`),
      icon: icons[action],
      disabled: !ready,
      onSelect: () => {
        if (ready) select({ ref: object.ref, oid: object.oid, action });
      }
    }));
}

// The execution's terminal event can precede release of its console metadata lock.
// Only these read-only requests can be repeated. Other errors reach the caller immediately.
export async function readProgramMetadata<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch (cause) {
      if (!(cause instanceof ChenGoError) || cause.code !== "console_busy" || attempt >= 4) throw cause;
      await new Promise<void>((resolve) => setTimeout(resolve, 75 * 2 ** attempt));
    }
  }
}
