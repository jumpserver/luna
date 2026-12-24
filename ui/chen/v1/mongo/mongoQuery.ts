export const emptyMongoQuery = {
  filter: "",
  projection: "",
  sort: "",
  collation: "",
  hint: "",
  skip: "",
  limit: "",
  maxTimeMS: ""
};

export type MongoQueryDraft = typeof emptyMongoQuery;
export interface MongoQueryExecution {
  id: string;
  query: MongoQueryDraft;
  started: number;
  status: "running" | "succeeded" | "failed" | "canceled";
}
export type MongoQueryField = keyof MongoQueryDraft;

export function isMongoFieldInvalid(field: MongoQueryField, value: string): boolean {
  if (field === "skip" || field === "limit" || field === "maxTimeMS") {
    const text = value.trim();
    return !!text && (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)));
  }
  return hasMongoSyntaxError(value);
}

const queryFields = Object.keys(emptyMongoQuery) as MongoQueryField[];

export function mongoFieldLabels(t: (key: string) => string) {
  return {
    filter: t("Chen.Filter"),
    projection: t("Chen.MongoQuery.Project"),
    sort: t("Chen.MongoQuery.Sort"),
    collation: t("Chen.MongoQuery.Collation"),
    hint: t("Chen.MongoQuery.IndexHint"),
    skip: t("Chen.MongoQuery.Skip"),
    limit: t("Chen.MongoQuery.Limit"),
    maxTimeMS: t("Chen.MongoQuery.MaxTimeMS")
  };
}

export function describeMongoQuery(query: MongoQueryDraft, t: (key: string) => string) {
  const labels = mongoFieldLabels(t);
  return queryFields
    .filter((key) => key === "filter" || query[key].trim())
    .map((key) => `${labels[key]}   ${query[key].trim() || "{}"}`)
    .join("\n");
}

export function mongoQueryInvalidField(draft: MongoQueryDraft): MongoQueryField | undefined {
  return queryFields.find((field) => isMongoFieldInvalid(field, draft[field]));
}

// Only flag unfinished delimiters. Operators, BSON values and option semantics
// belong to query execution, including expressions the client does not know.
export function hasMongoSyntaxError(text: string): boolean {
  const closing: string[] = [];
  let quote = "";
  let regexClass = false;
  let previous = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (char === "\\") index++;
      else if (quote === "/" && char === "[") regexClass = true;
      else if (quote === "/" && char === "]") regexClass = false;
      else if (char === quote && !regexClass) quote = "";
      continue;
    }
    if (/\s/.test(char)) continue;
    if (char === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index + 2);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) return true;
      index = end + 1;
      continue;
    }
    if (char === '"' || char === "'" || (char === "/" && /[:,[(]/.test(previous))) quote = char;
    else if (char === "{") closing.push("}");
    else if (char === "[") closing.push("]");
    else if (char === "(") closing.push(")");
    else if ("}])".includes(char) && closing.pop() !== char) return true;
    previous = char;
  }
  return !!quote || closing.length > 0;
}
