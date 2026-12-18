import type { MongoQueryDraft, MongoQueryField } from "./mongoQuery";

export type MongoValue = string | number | boolean | null | MongoValue[] | MongoDocument;
export interface MongoDocument {
  [key: string]: MongoValue;
}

export interface MongoQuery extends Partial<MongoQueryDraft> {
  database: string;
  collection: string;
  onDispatch?: () => void;
  cursor?: string | null;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface MongoPage {
  offset: number;
  documents: MongoDocument[];
  hasMore: boolean;
  nextCursor: string | null;
  skippedOversize: number;
  total?: number;
  matchedTotal?: number;
}

type Field = MongoQueryField;

export class MongoOperationError extends Error {
  readonly code: string;
  readonly field?: Field;
  constructor(code: string, message: string, field?: Field) {
    super(message);
    this.name = "MongoOperationError";
    this.code = code;
    this.field = field;
  }
}

type Translate = (key: string) => string;

class MongoInputError extends MongoOperationError {
  constructor(
    field: Field,
    readonly describe: (t: Translate) => string
  ) {
    super(
      `invalid_${field}`,
      describe((key) => key),
      field
    );
  }
}

function invalid(field: Field, describe: (t: Translate) => string): never {
  throw new MongoInputError(field, describe);
}

export function operationError(error: unknown, t: Translate) {
  if (error instanceof MongoInputError) return error.describe(t);
  return error instanceof Error ? error.message : String(error);
}

export const isDoc = (v: unknown): v is MongoDocument => !!v && typeof v === "object" && !Array.isArray(v);
export const blocked = new Set(["__proto__", "prototype", "constructor"]);
export const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// Normalized significant digits and decimal-point position compare BSON numeric
// types exactly, including signed int64 values outside JavaScript's safe range.
export function parts(raw: string) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m) return null;
  const digits = m[2]! + (m[3] ?? "");
  const first = digits.search(/[1-9]/);
  const exp = Number(m[4] ?? 0);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 6200) return null;
  if (first < 0) return { sign: 0, pos: 0, digits: "0" };
  return {
    sign: m[1] === "-" ? -1 : 1,
    pos: m[2]!.length + exp - first,
    digits: digits.slice(first).replace(/0+$/, "")
  };
}
export function numCmp(a: string, b: string): number {
  const x = parts(a)!;
  const y = parts(b)!;
  if (x.sign !== y.sign) return x.sign - y.sign;
  if (x.pos !== y.pos) return x.sign * (x.pos - y.pos);
  const l = Math.max(x.digits.length, y.digits.length);
  const dx = x.digits.padEnd(l, "0");
  const dy = y.digits.padEnd(l, "0");
  return x.sign * (dx < dy ? -1 : dx > dy ? 1 : 0);
}
const bsonConstructors = new Map([
  ["ObjectId", "$oid"],
  ["ISODate", "$date"],
  ["NumberInt", "$numberInt"],
  ["NumberLong", "$numberLong"],
  ["NumberDecimal", "$numberDecimal"]
]);

function quotedValue(token: string): string {
  if (token.startsWith('"')) return JSON.parse(token);
  const body = token.slice(1, -1).replace(/\\[\s\S]|"/g, (escape) => {
    if (escape === "\\'") return "'";
    return escape === '"' ? '\\"' : escape;
  });
  return JSON.parse(`"${body}"`);
}

// Translate literal spellings only. The JSON parser still owns the grammar,
// and number tokens reach the precision checks below without JS evaluation.
export function normalizeInput(raw: string): string {
  const tokens =
    /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|([$_\p{L}][$_\p{L}\p{N}]*)\s*\(\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')\s*\)|([$_\p{L}][$_\p{L}\p{N}]*)(?=\s*:)/gu;
  return raw.replace(tokens, (token: string, call?: string, arg?: string, key?: string) => {
    if (key) return JSON.stringify(key);
    if (call && arg) {
      const tag = bsonConstructors.get(call);
      return tag ? JSON.stringify({ [tag]: quotedValue(arg) }) : token;
    }
    return token.startsWith("'") ? JSON.stringify(quotedValue(token)) : token;
  });
}

export function parseQueryValue(field: Field, input: string, forDocument = false): MongoValue {
  if (input.length > (forDocument ? 1024 * 1024 : 256 * 1024)) invalid(field, (t) => t("Chen.Mongo.Large"));
  if (!input.trim()) return {};
  let raw: string;
  try {
    raw = normalizeInput(input);
  } catch {
    invalid(field, (t) => t("Chen.Mongo.Quotes"));
  }
  // Inspect number tokens before JSON.parse can silently round their values.
  const lex = /"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]]/g;
  const stack: (Set<string> | null)[] = [];
  const sortKeys: string[] = [];
  let nodes = 0;
  let doubleText = "";
  let start = 0;
  for (const match of raw.matchAll(lex)) {
    const t = match[0];
    if (++nodes > 100000 || stack.length > 100) invalid(field, (t) => t("Chen.Mongo.Depth"));
    if (t === "{") stack.push(new Set());
    else if (t === "[") stack.push(null);
    else if (t === "]" || t === "}") stack.pop();
    else if (t.startsWith('"')) {
      if (!/^\s*:/.test(raw.slice(match.index! + t.length))) continue;
      let key: string;
      try {
        key = JSON.parse(t) as string;
      } catch {
        invalid(field, (t) => t("Chen.Mongo.Object"));
      }
      const keys = stack[stack.length - 1];
      if (blocked.has(key) || keys?.has(key)) invalid(field, (t) => t("Chen.Mongo.UnsupportedField"));
      keys?.add(key);
      if (field === "sort" && stack.length === 1) sortKeys.push(key);
    } else {
      const n = Number(t);
      if (
        !Number.isFinite(n) ||
        (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
        !parts(t) ||
        numCmp(t, String(n)) !== 0
      )
        invalid(field, (t) => t("Chen.Mongo.Precision"));
      // JSON.stringify would serialize 1.0, 2e3 and -0.0 as integers.
      if ((forDocument || field === "filter") && Number.isInteger(n) && /[.eE]/.test(t)) {
        doubleText += raw.slice(start, match.index) + JSON.stringify({ $numberDouble: t });
        start = match.index + t.length;
      }
    }
  }
  try {
    const value = JSON.parse(raw);
    if (sortKeys.length && isDoc(value)) {
      // MongoDB treats sort order as significant. Use KoKo's ordered form
      // when the browser has moved numeric field names to the front.
      const actual = Object.keys(value);
      if (sortKeys.some((key, i) => key !== actual[i])) return sortKeys.map((key) => [key, value[key]!]);
    }
    return start ? JSON.parse(doubleText + raw.slice(start)) : value;
  } catch {
    invalid(field, (t) => t("Chen.Mongo.Syntax"));
  }
}

export function parseDoc(field: Field, raw = ""): MongoDocument {
  const doc = parseQueryValue(field, raw);
  if (!isDoc(doc)) invalid(field, (t) => t("Chen.Mongo.Object"));
  return doc;
}

// BSON object equality depends on field order. JavaScript moves array-index
// keys to the front, so a document containing those keys is not a safe selector.
export function isWritableMongoId(value: MongoValue): boolean {
  if (Array.isArray(value)) return value.every(isWritableMongoId);
  if (!isDoc(value)) return true;
  return Object.entries(value).every(
    ([key, child]) => !(/^(0|[1-9]\d*)$/.test(key) && Number(key) < 4294967295) && isWritableMongoId(child)
  );
}

export const numFields = ["$numberInt", "$numberLong", "$numberDouble", "$numberDecimal"];
// KoKo echoes canonical EJSON. Inserts may start with relaxed JSON literals.
export function sameMongoId(expected: MongoValue, actual: MongoValue): boolean {
  if (expected === actual) return true;
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) && expected.length === actual.length && expected.every((v, i) => sameMongoId(v, actual[i]!))
    );
  if (!isDoc(actual)) return false;
  if (typeof expected === "number") {
    const key = Number.isInteger(expected)
      ? expected >= -2147483648 && expected <= 2147483647
        ? "$numberInt"
        : "$numberLong"
      : "$numberDouble";
    return tag(actual) === key && typeof actual[key] === "string" && Number(actual[key]) === expected;
  }
  if (!isDoc(expected)) return false;
  const keys = Object.keys(expected);
  const received = Object.keys(actual);
  if (keys.length !== received.length || !keys.every((key, i) => received[i] === key)) return false;
  const wrapper = tag(expected);
  if (wrapper && typeof expected[wrapper] === "string") {
    const a = expected[wrapper];
    const b = actual[wrapper];
    if (wrapper === "$date" && isDoc(b)) return String(Date.parse(a)) === b.$numberLong;
    if (typeof b !== "string") return false;
    if (wrapper === "$oid") return a.toLowerCase() === b.toLowerCase();
    if (wrapper === "$numberDouble") return Object.is(Number(a), Number(b));
    if (numFields.includes(wrapper) && parts(a) && parts(b)) return numCmp(a, b) === 0;
  }
  return keys.every((key) => sameMongoId(expected[key]!, actual[key]!));
}

const typedFields = new Set([...numFields, "$oid", "$date", "$binary", "$timestamp"]);
export function tag(doc: MongoDocument): string | undefined {
  let key: string | undefined;
  for (const k in doc) {
    if (!own(doc, k)) continue;
    if (key || !typedFields.has(k)) return;
    key = k;
  }
  return key;
}
export function isUsableFilterPath(path: string[]): boolean {
  return (
    path.length > 0 &&
    path.length <= 8 &&
    path.every(
      (part, i) =>
        part.length > 0 &&
        part.length <= 128 &&
        !part.startsWith("$") &&
        !blocked.has(part) &&
        !part.includes(".") &&
        Array.from(part).every((c) => c.charCodeAt(0) >= 32) &&
        (!/^\d+$/.test(part) || (i > 0 && /^(0|[1-9]\d{0,5})$/.test(part)))
    )
  );
}
export interface MongoCollectionMetadata {
  documentCount?: number;
  indexCount?: number;
  indexes: ReadonlyArray<{ name: string; key: Readonly<MongoDocument>; unique: boolean }>;
  validator?: MongoDocument | null;
  allowedWrites?: string[];
  validationLevel?: string;
  validationAction?: string;
}

export interface MongoSchemaField {
  path: string;
  types: string[];
  seen: number;
  typeCounts: { type: string; count: number }[];
  commonValues?: { label: string; count: number }[];
}
const bsonNames: Record<string, string> = {
  $oid: "ObjectId",
  $date: "Date",
  $numberDecimal: "Decimal128",
  $numberLong: "Int64",
  $numberInt: "Int32",
  $numberDouble: "Double",
  $binary: "Binary",
  $timestamp: "Timestamp"
};
function schemaType(value: MongoValue): string {
  if (value === null) return "Null";
  if (Array.isArray(value)) return "Array";
  if (isDoc(value)) return bsonNames[tag(value) ?? ""] ?? "Object";
  return typeof value === "number" ? "Double" : typeof value === "boolean" ? "Boolean" : "String";
}
// Keep only aggregate counts from the display-authorized sample. Never retain a document or a nested value.
function scalarLabel(value: MongoValue, type: string): string | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return value.length <= 64 ? JSON.stringify(value) : undefined;
  if (isDoc(value) && ["Int32", "Int64", "Double", "Decimal128"].includes(type)) {
    const number = value[Object.keys(value)[0]!];
    if (typeof number === "string" && number.length <= 64) return number;
  }
}
export function observedFields(
  documents: MongoDocument[],
  maxDocuments: number,
  distribution = true
): MongoSchemaField[] {
  const fields = new Map<string, { types: Map<string, number>; seen: number; values?: Map<string, number> }>();
  for (const doc of documents.slice(0, Math.min(maxDocuments, distribution ? 20 : 50))) {
    const seen = new Set<string>();
    let inspected = 0;
    function descend(value: MongoValue, parents: string[], depth: number) {
      if (depth >= 8 || inspected >= 512) return;
      if (Array.isArray(value)) {
        // Array indices vary between documents. MongoDB's dotted query traverses
        // every array element when the next component is a field name.
        for (const item of value.slice(0, 16)) {
          inspected++;
          descend(item, parents, depth + 1);
        }
      } else if (isDoc(value) && !tag(value)) {
        for (const key in value) {
          if (++inspected > 512) break;
          if (!own(value, key)) continue;
          const path = [...parents, key];
          if (!isUsableFilterPath(path)) continue;
          const name = path.join(".");
          let info = fields.get(name);
          if (!info) {
            if (fields.size >= 100) continue;
            info = { types: new Map(), seen: 0, values: distribution && !path.includes("_id") ? new Map() : undefined };
            fields.set(name, info);
          }
          const child = value[key]!;
          const type = schemaType(child);
          info.types.set(type, (info.types.get(type) ?? 0) + 1);
          if (info.values) {
            const label = scalarLabel(child, type);
            if (label === undefined || (!info.values.has(label) && info.values.size >= 8)) info.values = undefined;
            else info.values.set(label, (info.values.get(label) ?? 0) + 1);
          }
          if (!seen.has(name)) {
            seen.add(name);
            info.seen++;
          }
          descend(child, path, depth + 1);
        }
      }
    }
    descend(doc, [], 0);
  }
  return [...fields].map(([path, info]) => {
    const typeCounts = [...info.types].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count);
    const observations = typeCounts.reduce((sum, item) => sum + item.count, 0);
    const lowCardinality =
      info.values && info.values.size > 0 && observations >= 2 && info.values.size <= observations * 0.6;
    return {
      path,
      types: typeCounts.map((item) => item.type),
      seen: info.seen,
      typeCounts,
      commonValues: lowCardinality
        ? [...info.values!].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count)
        : undefined
    };
  });
}

export function inferFields(documents: MongoDocument[]): string[] {
  return observedFields(documents, 50, false).map(({ path }) => path);
}
