import { compareResultValues, decimal, resultValueText } from "../resultGrid";
import { bsonScalar, record } from "./mongoDocumentTree";

// Local type order. Keep non-finite values out of the finite decimal comparator.
enum Rank {
  MinKey,
  Missing,
  Null,
  NaN,
  NegativeInfinity,
  Number,
  Infinity,
  String,
  Object,
  Array,
  Binary,
  ObjectId,
  Boolean,
  Date,
  Timestamp,
  RegExp,
  Code,
  MaxKey
}
type SortKey =
  | [rank: Exclude<Rank, Rank.Timestamp>, text?: string]
  | [rank: Rank.Timestamp, seconds: number, increment: number];

function numberKey(text: string): SortKey {
  if (text === "NaN") return [Rank.NaN];
  if (text === "-Infinity") return [Rank.NegativeInfinity];
  if (text === "Infinity" || text === "+Infinity") return [Rank.Infinity];
  // A malformed wrapper must never switch between numeric and text order depending on its peer.
  return decimal(text) ? [Rank.Number, text] : [Rank.Object, text];
}

function objectKey(value: object): SortKey {
  if (Array.isArray(value)) return [Rank.Array, resultValueText(value)];
  const scalar = bsonScalar(value);
  switch (scalar?.type) {
    case "Int32":
    case "Int64":
    case "Double":
    case "Decimal128":
      return numberKey(scalar.text);
    case "MinKey":
      return [Rank.MinKey];
    case "MaxKey":
      return [Rank.MaxKey];
    case "Symbol":
      return [Rank.String, scalar.text];
    case "ObjectId":
      return [Rank.ObjectId, scalar.text.toLowerCase()];
    case "Date": {
      // BSON milliseconds may be outside the range of a JavaScript Date.
      const date = record(value) ? value.$date : undefined;
      if (record(date) && typeof date.$numberLong === "string" && /^-?\d+$/.test(date.$numberLong))
        return [Rank.Date, date.$numberLong];
      const millis = Date.parse(scalar.text);
      if (Number.isFinite(millis)) return [Rank.Date, String(millis)];
      break;
    }
    case "UUID":
    case "Binary":
      return [Rank.Binary, resultValueText(value)];
    case "Timestamp": {
      const ts = record(value) ? value.$timestamp : undefined;
      if (record(ts) && typeof ts.t === "number" && typeof ts.i === "number") return [Rank.Timestamp, ts.t, ts.i];
      break;
    }
    case "RegExp":
      return [Rank.RegExp, scalar.text];
    case "Code":
      return [Rank.Code, scalar.text];
  }
  return [Rank.Object, resultValueText(value)];
}

export function createBsonComparator() {
  // Editing replaces the document. Reuse keys for unchanged objects without retaining old pages.
  const keys = new WeakMap<object, SortKey>();
  function key(value: unknown): SortKey {
    if (value === undefined) return [Rank.Missing];
    if (value === null) return [Rank.Null];
    if (typeof value === "number") return numberKey(String(value));
    if (typeof value === "boolean") return [Rank.Boolean, value ? "1" : "0"];
    if (typeof value !== "object") return [Rank.String, String(value)];
    let cached = keys.get(value);
    if (!cached) {
      cached = objectKey(value);
      keys.set(value, cached);
    }
    return cached;
  }
  return (left: unknown, right: unknown) => {
    const [a, x, i] = key(left);
    const [b, y, j] = key(right);
    if (a === Rank.Timestamp && b === Rank.Timestamp) return x - y || i - j;
    return a - b || compareResultValues(x, y, a === Rank.Number || a === Rank.Date);
  };
}
