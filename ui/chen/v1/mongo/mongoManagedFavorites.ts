import { apiRequest, ApiRequestError, chenFavoritesPath as path, isChenFavoriteOrg } from "~/composables/useApiRequest";
import type { ApiRequest } from "~/composables/useApiRequest";
import { parseSessionDate } from "~/utils/replayWallClock";
import { favoritePageSize } from "./mongoFavorites";
import type { MongoFavorite, MongoFavoriteScope, MongoFavoriteStore } from "./mongoFavorites";

const query = { module: "mongodb_filter" };

interface FilterSnippet {
  id: string;
  content: string;
  name: string;
  date_created: string;
  is_owner: boolean;
  scope: string | { value: string };
}

function favorite(raw: FilterSnippet): MongoFavorite {
  const created = parseSessionDate(raw.date_created.replaceAll("/", "-"));
  if (!created) throw new Error("Invalid favorite creation time");
  return {
    id: raw.id,
    filter: raw.content,
    name: raw.name,
    createdAt: created.utcMs,
    isOwner: raw.is_owner === true,
    shared: (typeof raw.scope === "string" ? raw.scope : raw.scope?.value) === "public"
  };
}

function detailPath(id: string) {
  return `${path + encodeURIComponent(id)}/`;
}

async function existing<T>(request: Promise<T>): Promise<T | undefined> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) return undefined;
    throw error;
  }
}

// A page correction can run after the user switches accounts. Never fall back to a shared org cookie.
async function managedRequest<T>(scope: MongoFavoriteScope, request: ApiRequest) {
  if (!isChenFavoriteOrg(scope.orgId) || !scope.current?.()) throw new Error("Inactive MongoDB favorites scope");
  return apiRequest<T>({ ...request, orgId: scope.orgId });
}

export const managedMongoFavorites: MongoFavoriteStore = {
  async list(scope, requested) {
    let page = Math.max(1, Math.trunc(requested));
    const fetchPage = () =>
      managedRequest<{ count: number; results: FilterSnippet[] }>(scope, {
        method: "GET",
        path,
        query: { ...query, limit: favoritePageSize, offset: (page - 1) * favoritePageSize }
      });
    let data = await fetchPage();
    const lastPage = Math.max(1, Math.ceil(data.count / favoritePageSize));
    if (page > lastPage) {
      page = lastPage;
      if (data.count) data = await fetchPage();
    }
    return { entries: data.results.map(favorite), total: data.count, page };
  },
  async find(scope, id) {
    const record = await existing(managedRequest<FilterSnippet>(scope, { method: "GET", path: detailPath(id), query }));
    return record && favorite(record);
  },
  async save(scope, filter, name = "", shared = false) {
    await managedRequest(scope, {
      method: "POST",
      path,
      query,
      body: { module: query.module, scope: shared ? "public" : "private", name, content: filter }
    });
  },
  async rename(scope, id, name) {
    return (
      (await existing(managedRequest(scope, { method: "PATCH", path: detailPath(id), query, body: { name } }))) !==
      undefined
    );
  },
  async remove(scope, id) {
    return (
      (await existing(managedRequest(scope, { method: "DELETE", path: detailPath(id), query }).then(() => true))) ===
      true
    );
  }
};
