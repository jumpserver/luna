import type { GoProgramArgument, GoProgramDetail, GoProgramParameter, GoProgramRequest } from "./api";
import { quoteIdentifier } from "./workspace";
import { objectKey } from "./catalogIdentity";
import { needsRecordColumns } from "./programActions";

export type ProgramBottomPanel = "parameters" | "results" | "logs" | null;
export interface ProgramInvokeDraft {
  signature: string;
  arguments: GoProgramArgument[];
  resultColumns: NonNullable<GoProgramRequest["result_columns"]>;
}

export function programInvocationSignature(detail: GoProgramDetail) {
  return JSON.stringify([
    objectKey({ ...detail, label: "" }),
    detail.oid,
    (detail.parameters || []).map((p) => [
      p.position,
      p.name,
      p.mode,
      p.type?.schema,
      p.type?.name,
      p.type_kind,
      p.data_type,
      p.character_set,
      p.collation,
      !!p.has_default
    ]),
    needsRecordColumns(detail)
  ]);
}

export function invocationInputs(detail: GoProgramDetail) {
  return (detail.parameters || []).filter((p) => ["IN", "INOUT", "VARIADIC"].includes(p.mode));
}

export function newInvokeDraft(detail: GoProgramDetail, dialect?: string): ProgramInvokeDraft {
  return {
    signature: programInvocationSignature(detail),
    arguments: invocationInputs(detail).map((p) => ({
      mode: p.has_default && dialect !== "mysql" ? "default" : "value",
      value: "",
      ...(p.type_kind === "p" ? { actual_type: { schema: "pg_catalog", name: "" } } : {})
    })),
    resultColumns: []
  };
}

// An empty text argument is data. Let the native engine diagnose nonempty values, including invalid casts.
export function missingInvocationValue(detail: GoProgramDetail, draft: ProgramInvokeDraft) {
  return invocationInputs(detail).findIndex((p, i) => {
    const arg = draft.arguments[i];
    const type = p.data_type || p.type?.name || "";
    return arg?.mode === "value" && !(arg.value ?? "").trim().length &&
      /^(?:smallint|integer|bigint|int[248]?|tinyint|mediumint|decimal|numeric|real|double|float|bool|bit|date|time|interval|uuid|json)/i.test(type);
  });
}

export function copyInvokeDraft(draft: ProgramInvokeDraft): ProgramInvokeDraft {
  return {
    signature: draft.signature,
    arguments: draft.arguments.map((arg) => ({ ...arg, ...(arg.actual_type ? { actual_type: { ...arg.actual_type } } : {}) })),
    resultColumns: draft.resultColumns.map((col) => ({ name: col.name, type: { ...col.type } }))
  };
}

// Display-only SQL. The server independently prepares a structured request and binds the submitted values.
function displayedArgument(parameter: GoProgramParameter, arg: GoProgramArgument, postgres: boolean) {
  if (arg.mode === "null") return "NULL";
  const value = arg.value ?? "";
  const numeric = /^(?:smallint|integer|bigint|int[248]?|tinyint|mediumint|decimal|numeric|real|double|float)/i.test(parameter.data_type || parameter.type?.name || "");
  if (numeric && /^[-+]?\d+(?:\.\d+)?$/.test(value)) return value;
  const escaped = value.replaceAll("'", "''");
  if (!value.includes("\\")) return "'" + escaped + "'";
  if (postgres) return "E'" + escaped.replaceAll("\\", "\\\\") + "'";
  const hex = Array.from(new TextEncoder().encode(value), (b) => b.toString(16).padStart(2, "0")).join("");
  return "CONVERT(X'" + hex + "' USING utf8mb4)";
}

export function invocationSQL(detail: GoProgramDetail, draft: ProgramInvokeDraft, dialect: string) {
  const pg = dialect === "postgresql";
  const quote = (name: string) => quoteIdentifier(name, dialect);
  const qualified = (schema: string, name: string) => [schema, name].map(quote).join(".");
  const call = detail.ref.kind === "procedure";
  const bindings: string[] = [];
  const outputs: string[] = [];
  const args: string[] = [];
  let input = 0;
  let omitted = false;
  for (const p of detail.parameters || []) {
    if (p.mode === "TABLE" || (p.mode === "OUT" && !call)) continue;
    const arg = p.mode === "OUT" ? { mode: "null" } as const : draft.arguments[input++];
    if (!arg) continue;
    if (arg.mode === "default") { omitted = true; continue; }
    const literal = displayedArgument(p, arg, pg);
    if (!pg && call && (p.mode === "OUT" || p.mode === "INOUT")) {
      const variable = "@" + p.mode.toLowerCase() + "_" + p.position;
      bindings.push(variable + " = " + literal);
      outputs.push(variable + " AS " + quote(p.name || "$" + p.position));
      args.push(variable);
      continue;
    }
    const type = "actual_type" in arg && arg.actual_type || p.type;
    const cast = pg && type?.schema && type.name ? "::" + qualified(type.schema, type.name) : "";
    const prefix = omitted && p.name ? quote(p.name) + " => " : p.mode === "VARIADIC" ? "VARIADIC " : "";
    args.push(prefix + literal + cast);
  }
  const columns = pg && draft.resultColumns.length ? " AS r(" + draft.resultColumns.map((col) => quote(col.name) + " " + qualified(col.type.schema, col.type.name)).join(", ") + ")" : "";
  const command = call ? "CALL " : pg ? "SELECT * FROM " : "SELECT ";
  const statement = command + qualified(detail.ref.schema, detail.ref.name) + "(" + args.join(", ") + ")" + columns + ";";
  return bindings.length ? ["SET " + bindings.join(", ") + ";", statement, "SELECT " + outputs.join(", ") + ";"].join("\n") : statement;
}

function validArgument(parameter: GoProgramParameter, argument?: GoProgramArgument) {
  if (!argument) return false;
  if (argument.mode === "default") return !!parameter.has_default;
  return parameter.type_kind !== "p" || !!(argument.actual_type?.schema.trim() && argument.actual_type.name.trim());
}

export function programInvokeRequest(
  detail: GoProgramDetail,
  draft: ProgramInvokeDraft,
  baseline?: string
): GoProgramRequest | null {
  if (!detail.actions.includes("invoke") || draft.signature !== programInvocationSignature(detail)) return null;
  const inputs = invocationInputs(detail);
  if (inputs.length !== draft.arguments.length || !inputs.every((p, i) => validArgument(p, draft.arguments[i])))
    return null;
  const needsColumns = needsRecordColumns(detail);
  if (
    needsColumns &&
    (!draft.resultColumns.length ||
      draft.resultColumns.length > 100 ||
      draft.resultColumns.some((col) => !col.name.trim() || !col.type.schema.trim() || !col.type.name.trim()))
  )
    return null;
  return {
    action: "invoke",
    ref: detail.ref,
    ...(detail.oid ? { oid: detail.oid } : {}),
    ...(baseline ? { baseline } : {}),
    arguments: draft.arguments.map((a) => ({
      mode: a.mode,
      ...(a.mode === "value" ? { value: a.value ?? "" } : {}),
      ...(a.mode !== "default" && a.actual_type ? { actual_type: { ...a.actual_type } } : {})
    })),
    ...(needsColumns
      ? { result_columns: draft.resultColumns.map((col) => ({ name: col.name, type: { ...col.type } })) }
      : {})
  };
}
