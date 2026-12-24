import { ChenGoError } from "../api";
import type { ChenGoApi } from "../api";
import { emptyMongoQuery } from "./mongoQuery";
import type { MongoQueryDraft, MongoQueryField } from "./mongoQuery";
import {
  isDoc,
  isWritableMongoId,
  sameMongoId,
  MongoOperationError,
  observedFields,
  parseQueryValue
} from "./mongoBson";
import type {
  MongoCollectionMetadata,
  MongoDocument,
  MongoPage,
  MongoQuery,
  MongoSchemaField,
  MongoValue
} from "./mongoBson";
import type { MongoPipelineRequest, MongoPipelinePage } from "./mongoPipeline";

export type MongoWrite =
  | { operation: "insert"; document: MongoDocument }
  | { operation: "replace"; id: MongoValue; document: MongoDocument }
  | { operation: "update"; id: MongoValue; update: MongoDocument }
  | { operation: "delete"; id: MongoValue };
export interface MongoWriteReceipt {
  id?: MongoValue;
  affected: number;
}
export interface MongoSource {
  find: (query: MongoQuery) => Promise<MongoPage>;
  metadata: (database: string, collection: string, signal: AbortSignal) => Promise<MongoCollectionMetadata | undefined>;
  sample: (
    database: string,
    collection: string,
    signal: AbortSignal
  ) => Promise<{ fields: string[]; sampled: number; schema: MongoSchemaField[] }>;
  pipeline?: (
    database: string,
    collection: string,
    request: MongoPipelineRequest,
    signal: AbortSignal
  ) => Promise<MongoPipelinePage>;
  explain?: (
    database: string,
    collection: string,
    request: MongoQueryDraft | MongoPipelineRequest,
    signal: AbortSignal
  ) => Promise<unknown>;
  writeActions?: readonly string[];
  write?: (
    database: string,
    collection: string,
    change: MongoWrite,
    signal: AbortSignal,
    requestId?: string
  ) => Promise<MongoWriteReceipt>;
}
export const mongoOperations = [
  "databases",
  "collections",
  "find",
  "metadata",
  "sample",
  "aggregate",
  "preview",
  "explain",
  "insert",
  "update",
  "replace",
  "delete"
] as const;
export type MongoOperation = (typeof mongoOperations)[number];

interface MongoResponse {
  names?: string[];
  documents?: MongoDocument[];
  documentCount?: number;
  indexCount?: number;
  indexes?: MongoDocument[];
  validator?: MongoDocument;
  validationLevel?: string;
  validationAction?: string;
  total?: number;
  matchedTotal?: number;
  hasMore?: boolean;
  nextOffset?: number;
  skippedOversize?: number;
  plan?: MongoDocument;
  sampled?: number;
  id?: MongoValue;
  requestId?: string;
  affected?: number;
  allowedWrites?: string[];
}
function findArguments(query: Partial<MongoQueryDraft>) {
  const body: Record<string, unknown> = {};
  for (const field of ["filter", "projection", "sort", "collation", "hint"] as const) {
    const value = query[field]?.trim();
    if (value) body[field] = parseQueryValue(field, value);
  }
  for (const field of ["skip", "limit", "maxTimeMS"] as const) {
    if (query[field]?.trim()) body[field] = Number(query[field]);
  }
  return body;
}
function pipelineArguments(request: MongoPipelineRequest) {
  return {
    pipeline: parseQueryValue("filter", request.pipeline),
    ...findArguments({ maxTimeMS: request.maxTimeMS, collation: request.collation }),
    allowDiskUse: request.allowDiskUse
  };
}

type ApprovalKind = "command_warning_confirmation_required" | "command_review_required";
export type RequestMongoApproval = (
  kind: ApprovalKind,
  operation: MongoOperation,
  body: object,
  signal?: AbortSignal
) => Promise<boolean>;
export function createMongoSource(
  api: ChenGoApi,
  sessionId: string,
  operations: readonly string[],
  approve?: RequestMongoApproval,
  assertReady?: () => void
) {
  async function call(operation: MongoOperation, body: object, signal?: AbortSignal): Promise<MongoResponse> {
    const confirmation: { confirm_warnings?: boolean; submit_review?: boolean } = {};
    for (;;) {
      // A pause may arrive between a preview or confirmation and the actual request.
      assertReady?.();
      try {
        return await api.mongoOperation<MongoResponse>(sessionId, operation, { ...body, ...confirmation }, signal);
      } catch (error) {
        if (!(error instanceof ChenGoError)) throw error;
        const code = error.code;
        if (
          approve &&
          ((code === "command_warning_confirmation_required" && !confirmation.confirm_warnings) ||
            (code === "command_review_required" && !confirmation.submit_review)) &&
          (await approve(code, operation, body, signal))
        ) {
          if (code === "command_review_required") confirmation.submit_review = true;
          else confirmation.confirm_warnings = true;
          continue;
        }
        const field =
          error.field && Object.hasOwn(emptyMongoQuery, error.field) ? (error.field as MongoQueryField) : undefined;
        throw new MongoOperationError(error.code, error.message, field);
      }
    }
  }
  const source: MongoSource = {
    async find(query) {
      const args = findArguments(query);
      query.onDispatch?.();
      const value = await call(
        "find",
        {
          database: query.database,
          collection: query.collection,
          ...args,
          pageSize: query.pageSize,
          offset: Number(query.cursor ?? 0)
        },
        query.signal
      );
      return {
        offset: Number(query.cursor ?? 0),
        documents: value.documents ?? [],
        skippedOversize: value.skippedOversize ?? 0,
        hasMore: !!value.hasMore,
        nextCursor: !value.hasMore || value.nextOffset == null ? null : String(value.nextOffset),
        total: value.total,
        matchedTotal: value.matchedTotal
      };
    },
    async metadata(database, collection, signal) {
      if (!operations.includes("metadata")) return undefined;
      const value = await call("metadata", { database, collection }, signal);
      return {
        documentCount: value.documentCount,
        indexCount: value.indexCount ?? value.indexes?.length,
        indexes: (value.indexes ?? []).flatMap((entry) =>
          typeof entry.name === "string" && isDoc(entry.key)
            ? [{ name: entry.name, key: entry.key, unique: entry.name === "_id_" || entry.unique === true }]
            : []
        ),
        validator: value.validator,
        validationLevel: value.validationLevel,
        validationAction: value.validationAction,
        allowedWrites: value.allowedWrites
      };
    },
    async sample(database, collection, signal) {
      const value = await call("sample", { database, collection, pageSize: 20 }, signal);
      const docs = value.documents ?? [];
      const schema = observedFields(docs, 20);
      return { fields: schema.map((f) => f.path), sampled: value.sampled ?? docs.length, schema };
    },
    async pipeline(database, collection, request, signal) {
      const value = await call(
        request.preview ? "preview" : "aggregate",
        {
          database,
          collection,
          ...pipelineArguments(request),
          pageSize: request.preview ? 5 : 25,
          offset: Number(request.cursor ?? 0)
        },
        signal
      );
      return {
        documents: value.documents ?? [],
        skippedOversize: value.skippedOversize ?? 0,
        hasMore: !!value.hasMore,
        nextCursor: !value.hasMore || value.nextOffset == null ? null : String(value.nextOffset)
      };
    },
    async explain(database, collection, request, signal) {
      const args = "pipeline" in request ? pipelineArguments(request) : findArguments(request);
      const result = await call("explain", { database, collection, ...args }, signal);
      return result.plan;
    },
    async write(database, collection, change, signal, requestId) {
      const { operation, ...args } = change;
      const expected = change.operation === "insert" ? change.document._id : change.id;
      if (expected !== undefined && (Array.isArray(expected) || !isWritableMongoId(expected)))
        throw new MongoOperationError("invalid_id", "This BSON identifier cannot be represented safely.");
      let receipt: MongoResponse | undefined;
      try {
        receipt = await call(operation, { database, collection, ...args, request_id: requestId }, signal);
      } catch (error) {
        if (error instanceof MongoOperationError && error.code !== "http_error" && !signal.aborted) throw error;
        // A lost or malformed response can follow a committed write. Never replay it here.
      }
      if (
        receipt?.requestId !== requestId ||
        receipt?.id === undefined ||
        Array.isArray(receipt.id) ||
        (expected === undefined
          ? !isDoc(receipt.id) ||
            Object.keys(receipt.id).length !== 1 ||
            typeof receipt.id.$oid !== "string" ||
            !/^[a-f0-9]{24}$/i.test(receipt.id.$oid)
          : !sameMongoId(expected, receipt.id))
      )
        throw new MongoOperationError("write_outcome_unknown", "The receipt does not identify this write.");
      if (operation !== "insert" && receipt.affected === 0)
        throw new MongoOperationError("not_found", "The document no longer exists.");
      if (receipt.affected !== 1)
        throw new MongoOperationError("write_outcome_unknown", "No valid write receipt was received.");
      return { id: receipt.id, affected: receipt.affected };
    }
  };
  source.writeActions = operations.filter((op) => ["insert", "replace", "update", "delete"].includes(op));
  if (!source.writeActions.length) delete source.write;
  if (!operations.includes("aggregate")) delete source.pipeline;
  if (!operations.includes("explain")) delete source.explain;
  return {
    source,
    databases: async (signal: AbortSignal) => (await call("databases", {}, signal)).names ?? [],
    collections: async (database: string, signal: AbortSignal) =>
      (await call("collections", { database }, signal)).names ?? []
  };
}
