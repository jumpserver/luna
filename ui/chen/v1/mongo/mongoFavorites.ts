import { newChenRequestId } from "../requestId";

export interface MongoFavoriteScope {
  userId: string;
  connectionId: string;
  orgId?: string;
  current?: () => boolean;
}

export interface MongoFavorite {
  id: string;
  name: string;
  filter: string;
  createdAt: number;
  isOwner?: boolean;
  shared?: boolean;
}

export const favoritePageSize = 10;
interface FavoritePage {
  entries: MongoFavorite[];
  total: number;
  page: number;
}
type MaybePromise<T> = T | Promise<T>;

export interface MongoFavoriteStore {
  list: (scope: MongoFavoriteScope, page: number) => MaybePromise<FavoritePage>;
  find: (scope: MongoFavoriteScope, id: string) => MaybePromise<MongoFavorite | undefined>;
  save: (scope: MongoFavoriteScope, filter: string, name?: string, shared?: boolean) => MaybePromise<void>;
  rename: (scope: MongoFavoriteScope, id: string, name: string) => MaybePromise<boolean>;
  remove: (scope: MongoFavoriteScope, id: string) => MaybePromise<boolean>;
}

function createEntry(filter: string, name = ""): MongoFavorite {
  return { id: newChenRequestId(), name, filter, createdAt: Date.now() };
}

function pageNumber(total: number, requested: number) {
  return Math.max(1, Math.min(requested, Math.ceil(total / favoritePageSize)));
}

export function createMongoSessionFavorites(): MongoFavoriteStore {
  const collections = new Map<string, Map<string, MongoFavorite>>();
  function collection(scope: MongoFavoriteScope) {
    const key = JSON.stringify([scope.userId, scope.connectionId]);
    let records = collections.get(key);
    if (!records) {
      records = new Map();
      collections.set(key, records);
    }
    return records;
  }
  return {
    list(scope, requested) {
      const values = Array.from(collection(scope).values()).reverse();
      const page = pageNumber(values.length, requested);
      const start = (page - 1) * favoritePageSize;
      return { entries: values.slice(start, start + favoritePageSize), total: values.length, page };
    },
    find: (scope, id) => collection(scope).get(id),
    save(scope, filter, name) {
      const entry = createEntry(filter, name);
      collection(scope).set(entry.id, entry);
    },
    rename(scope, id, name) {
      const entries = collection(scope);
      const prev = entries.get(id);
      if (!prev) return false;
      entries.set(id, { ...prev, name });
      return true;
    },
    remove: (scope, id) => collection(scope).delete(id)
  };
}

const recordsName = "filters";

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
  migrate = false
): Promise<T> {
  if (typeof indexedDB === "undefined") throw new Error("IndexedDB unavailable");
  const opening = indexedDB.open("chen:mongodb:favorites", 1);
  opening.onupgradeneeded = () => {
    const records = opening.result.createObjectStore(recordsName, { keyPath: ["userId", "connectionId", "id"] });
    records.createIndex("created", ["userId", "connectionId", "createdAt", "id"]);
    opening.result.createObjectStore("imports");
  };
  const db = await request(opening);
  try {
    const tx = db.transaction(migrate ? [recordsName, "imports"] : recordsName, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
    });
    const [result] = await Promise.all([run(tx.objectStore(recordsName)), done]);
    return result;
  } finally {
    db.close();
  }
}

function parseFavorite(value: unknown): MongoFavorite | undefined {
  if (!value || typeof value !== "object") return;
  if (!("id" in value) || typeof value.id !== "string" || !value.id) return;
  if (!("name" in value) || typeof value.name !== "string") return;
  if (!("filter" in value) || typeof value.filter !== "string") return;
  if (!("createdAt" in value) || typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) return;
  return { id: value.id, name: value.name, filter: value.filter, createdAt: value.createdAt };
}

function indexPage(index: IDBIndex, range: IDBKeyRange, offset: number): Promise<MongoFavorite[]> {
  const cursor = index.openCursor(range, "prev");
  const entries: MongoFavorite[] = [];
  return new Promise((resolve, reject) => {
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return resolve(entries);
      if (offset) {
        current.advance(offset);
        offset = 0;
        return;
      }
      const entry = parseFavorite(current.value);
      if (entry) entries.push(entry);
      if (entries.length === favoritePageSize) resolve(entries);
      else current.continue();
    };
  });
}

function primaryKey(scope: MongoFavoriteScope, id: string) {
  return [scope.userId, scope.connectionId, id];
}

// Only an explicit save in the device workspace reaches this store.
export const deviceMongoFavorites: MongoFavoriteStore = {
  list(scope, requested) {
    return transaction("readonly", async (store) => {
      const range = IDBKeyRange.bound([scope.userId, scope.connectionId, 0], [scope.userId, scope.connectionId, []]);
      const index = store.index("created");
      const total = await request(index.count(range));
      const page = pageNumber(total, requested);
      const entries = await indexPage(index, range, (page - 1) * favoritePageSize);
      return { entries, total, page };
    });
  },
  find(scope, id) {
    return transaction("readonly", async (store) => parseFavorite(await request(store.get(primaryKey(scope, id)))));
  },
  save(scope, filter, name) {
    const value = { ...scope, ...createEntry(filter, name) };
    return transaction("readwrite", async (store) => {
      await request(store.add(value));
    });
  },
  rename(scope, id, name) {
    return transaction("readwrite", async (store) => {
      const prev = parseFavorite(await request(store.get(primaryKey(scope, id))));
      if (!prev) return false;
      await request(store.put({ ...scope, ...prev, name }));
      return true;
    });
  },
  remove(scope, id) {
    return transaction("readwrite", async (store) => {
      const key = primaryKey(scope, id);
      if (!(await request(store.count(key)))) return false;
      await request(store.delete(key));
      return true;
    });
  }
};

export const legacyPreviewScope: Readonly<MongoFavoriteScope> = {
  userId: "chen-local-preview",
  connectionId: "chen-local-preview"
};

export async function migratePreviewFavorites(
  scope: MongoFavoriteScope,
  source: { database: string; collection: string }
) {
  if (scope.userId !== legacyPreviewScope.userId || scope.connectionId !== legacyPreviewScope.connectionId) return;
  if (typeof window === "undefined") return;
  const sourceKey = `chen:mongo-preview:favorites:v1:${JSON.stringify([source.database, source.collection])}`;
  const raw = window.localStorage.getItem(sourceKey);
  if (!raw || raw.length > 760000) return;
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;
  const values: MongoFavorite[] = [];
  const now = Date.now();
  // Old previews stored newest first and capped each collection at twenty entries.
  for (const [index, item] of list.slice(0, 20).entries()) {
    if (!item || typeof item.name !== "string" || typeof item.query?.filter !== "string") continue;
    values.push({ id: newChenRequestId(), name: item.name, filter: item.query.filter, createdAt: now - index });
  }
  if (!values.length) return;
  await transaction(
    "readwrite",
    async (store) => {
      const imports = store.transaction.objectStore("imports");
      if (await request(imports.count(sourceKey))) return;
      await Promise.all(values.map((entry) => request(store.add({ ...scope, ...entry }))));
      await request(imports.put(true, sourceKey));
    },
    true
  );
}
