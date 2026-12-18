import type { SqlSnippetListParams, SqlSnippetPayload } from "~/composables/useApiRequest";

import { getCurrentScope, onScopeDispose, ref, watch } from "vue";
import { createSqlSnippet, deleteSqlSnippet, getSqlSnippets, updateSqlSnippet } from "~/composables/useApiRequest";

export interface ChenSqlSnippet {
  id: string;
  name: string;
  content: string;
  isOwner: boolean;
  isLegacy: boolean;
  module: string;
  shared: boolean;
}

// "exists": the user already has a snippet with that name in the same module and did not ask to replace it.
// "conflict": the user already has a snippet with that name in another module, so it must not be overwritten.
export type ChenSqlSnippetSaveResult = "created" | "replaced" | "exists" | "conflict";

interface ChenSqlSnippetRequests {
  list: (query: SqlSnippetListParams) => Promise<unknown>;
  create: (payload: SqlSnippetPayload) => Promise<unknown>;
  update: (id: string, payload: Required<SqlSnippetPayload>) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
}

export function chenSqlSnippetRequests(orgId: string): ChenSqlSnippetRequests {
  return {
    list: (query) => getSqlSnippets(query, orgId),
    create: (payload) => createSqlSnippet(payload, orgId),
    update: (id, payload) => updateSqlSnippet(id, payload, orgId),
    remove: (id) => deleteSqlSnippet(id, orgId)
  };
}

function rawSnippetList(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (Array.isArray((value as any)?.results)) return (value as any).results;
  return [];
}

function snippetModuleValue(module: unknown) {
  if (module && typeof module === "object" && "value" in module) {
    return String((module as { value?: unknown }).value || "");
  }
  return String(module || "");
}

function snippetCount(value: unknown, fallback: number) {
  const count = Number((value as any)?.count);
  return Number.isInteger(count) && count >= 0 ? count : fallback;
}

function toChenSqlSnippet(raw: any): ChenSqlSnippet | null {
  const id = String(raw?.id || "");
  if (!id) return null;

  return {
    id,
    name: String(raw?.name || id),
    content: String(raw.content ?? ""),
    isOwner: raw.is_owner === true,
    isLegacy: raw.is_legacy === true,
    module: snippetModuleValue(raw?.module),
    shared: snippetModuleValue(raw?.scope) === "public"
  };
}

export function normalizeChenSqlSnippets(value: unknown, dbType: string): ChenSqlSnippet[] {
  return rawSnippetList(value).flatMap((raw): ChenSqlSnippet[] => {
    const snippet = toChenSqlSnippet(raw);
    return snippet && snippet.module === dbType ? [snippet] : [];
  });
}

export function useChenSqlSnippets(getDbType: () => string, requests: ChenSqlSnippetRequests) {
  const pageSize = 10;
  const snippets = ref<ChenSqlSnippet[]>([]);
  const page = ref(1);
  const total = ref(0);
  const loading = ref(false);
  const saving = ref(false);
  const deletingId = ref("");

  let generation = 0;
  let loadSerial = 0;

  function reset() {
    generation += 1;
    loadSerial += 1;
    snippets.value = [];
    page.value = 1;
    total.value = 0;
    loading.value = false;
    saving.value = false;
    deletingId.value = "";
  }
  watch(getDbType, reset, { flush: "sync" });
  if (getCurrentScope()) onScopeDispose(reset);

  async function load(nextPage = page.value): Promise<void> {
    const serial = ++loadSerial;
    const dbType = getDbType();
    const current = () => serial === loadSerial && dbType === getDbType();
    page.value = Math.max(1, Math.trunc(nextPage));
    loading.value = true;
    try {
      const data = await requests.list({
        module: dbType,
        limit: pageSize,
        offset: (page.value - 1) * pageSize
      });
      if (!current()) return;
      const count = snippetCount(data, rawSnippetList(data).length);
      const lastPage = Math.max(1, Math.ceil(count / pageSize));
      if (page.value > lastPage) return load(lastPage);
      snippets.value = normalizeChenSqlSnippets(data, dbType);
      total.value = snippetCount(data, snippets.value.length);
    } catch (cause) {
      if (current()) {
        snippets.value = [];
        total.value = 0;
        throw cause;
      }
    } finally {
      if (current()) loading.value = false;
    }
  }

  // Names are unique across SQL dialects within one organization. Legacy copies never reserve a name.
  async function findOwn(name: string) {
    const data = await requests.list({ name, only_mine: true, is_legacy: false, limit: pageSize, offset: 0 });
    const match = rawSnippetList(data).find(
      (raw) => raw?.id && raw.name === name && !raw.is_legacy && raw.is_owner !== false
    );
    return match ? toChenSqlSnippet(match) : undefined;
  }

  async function save(
    name: string,
    args: string,
    shared = false,
    replace = false
  ): Promise<ChenSqlSnippetSaveResult | undefined> {
    if (saving.value) return;
    const started = generation;
    const module = getDbType();
    saving.value = true;
    try {
      const existing = await findOwn(name);
      if (started !== generation) return;
      if (existing && existing.module !== module) return "conflict";
      if (existing && !replace) return "exists";
      if (existing) {
        const scope = shared || existing.shared ? "public" : "private";
        await requests.update(existing.id, { name, args, module, scope });
        if (started === generation) return "replaced";
        return;
      }
      await requests.create({ name, args, module, scope: shared ? "public" : "private" });
      if (started === generation) return "created";
    } finally {
      if (started === generation) saving.value = false;
    }
  }

  async function remove(id: string) {
    if (deletingId.value || loading.value || !snippets.value.some((item) => item.id === id && item.isOwner)) return;
    const started = generation;
    deletingId.value = id;
    try {
      await requests.remove(id);
      if (started !== generation) return;
      if (snippets.value.length === 1 && page.value > 1) page.value -= 1;
      await load();
      return started === generation;
    } finally {
      if (started === generation) deletingId.value = "";
    }
  }

  return {
    reset,
    deletingId,
    loading,
    page,
    pageSize,
    saving,
    snippets,
    total,
    load,
    remove,
    save
  };
}
