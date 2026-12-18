export const maxTreeDepth = 12;
const maxAutomaticFields = 1200;
export const initialFieldCount = 12;
export const maxPageDocuments = 100;

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function documentKeys(value: unknown, limit: number): string[] {
  if (Array.isArray(value)) return Array.from({ length: Math.min(value.length, limit) }, (_, i) => String(i));
  const keys: string[] = [];
  if (record(value)) {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      keys.push(key);
      if (keys.length >= limit) break;
    }
  }
  return keys;
}

export function fieldValue(value: unknown, key: string) {
  if (Array.isArray(value)) return value[Number(key)] as unknown;
  return record(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

export function bsonScalar(value: unknown) {
  if (!record(value)) return;
  const keys = documentKeys(value, 2);
  if (keys.length !== 1) return;
  const tag = keys[0]!;
  const v = value[tag];
  const names: Record<string, string> = {
    $oid: "ObjectId",
    $numberInt: "Int32",
    $numberLong: "Int64",
    $numberDouble: "Double",
    $numberDecimal: "Decimal128",
    $uuid: "UUID",
    $symbol: "Symbol",
    $code: "Code"
  };
  if (Object.hasOwn(names, tag) && typeof v === "string")
    return { type: names[tag]!, text: v, tone: tag.startsWith("$number") ? "number" : "type" };
  if ((tag === "$minKey" && v === 1) || (tag === "$maxKey" && v === 1))
    return { type: tag === "$minKey" ? "MinKey" : "MaxKey", text: "1", tone: "constant" };
  if (tag === "$binary" && record(v) && typeof v.base64 === "string" && typeof v.subType === "string")
    return {
      type: "Binary",
      text: `${v.base64.slice(0, 80) + (v.base64.length > 80 ? "…" : "")} (${v.subType.slice(0, 2)})`,
      tone: "constant"
    };
  if (tag === "$timestamp" && record(v) && typeof v.t === "number" && typeof v.i === "number")
    return { type: "Timestamp", text: JSON.stringify({ t: v.t, i: v.i }), tone: "constant" };
  if (tag === "$regularExpression" && record(v) && typeof v.pattern === "string" && typeof v.options === "string")
    return { type: "RegExp", text: `/${v.pattern}/${v.options}`, tone: "constant" };
  if (tag === "$date") {
    const millis = record(v) ? v.$numberLong : undefined;
    if (typeof millis === "string" || typeof v === "string") {
      const date = new Date(typeof millis === "string" ? Number(millis) : String(v));
      return {
        type: "Date",
        text: Number.isFinite(date.getTime()) ? date.toISOString() : String(millis ?? v),
        tone: "constant"
      };
    }
  }
}

export function branch(value: unknown) {
  return (Array.isArray(value) || record(value)) && !bsonScalar(value);
}

export const pathKey = (row: number, path: readonly string[]) => JSON.stringify([row, ...path]);

// Plan the bulk operation before mounting recursive nodes. A wide/deep document can
// still be inspected in small batches without rendering its entire tree at once.
export function expansionPlan(docs: readonly unknown[]) {
  const opened = new Set<string>();
  const limits = new Map<string, number>();
  let available = maxAutomaticFields;
  let limited = docs.length > maxPageDocuments;
  function visit(value: unknown, row: number, path: string[]) {
    if (!branch(value)) return;
    const keys = documentKeys(value, available + 1);
    if (!keys.length) return;
    if (path.length > maxTreeDepth || !available) {
      limited = true;
      return;
    }
    const id = pathKey(row, path);
    opened.add(id);
    // Reserve visible sibling components before descending into any subtrees.
    const count = Math.min(keys.length, available);
    available -= count;
    if (count < keys.length) limited = true;
    limits.set(id, count);
    for (let i = 0; i < count; i++) visit(fieldValue(value, keys[i]!), row, [...path, keys[i]!]);
  }
  for (let row = 0; row < Math.min(docs.length, maxPageDocuments); row++) visit(docs[row], row, []);
  return { opened, limits, limited };
}
