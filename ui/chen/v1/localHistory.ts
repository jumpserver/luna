/**
 * Browser-side copy of SQL drafts and executions for the Chen workspace.
 *
 * Why: drafts and the execution history live only in memory, so a browser crash, a closed window or a
 * reboot loses unsaved SQL. This keeps the last entries per asset/account in localStorage so the history
 * popover can restore them in a later session. Off until the user turns it on; turning it off wipes what is stored.
 *
 * Use: `useChenLocalHistory(() => session)` in a component; `saveDraft`/`dropDraft` from the workspace,
 * `recordExecution` from the query pane, `entries` to list what earlier page loads left behind.
 */
import { useLocalStorage } from "@vueuse/core";
import type { MaybeRefOrGetter, Ref } from "vue";
import type { GoSession } from "./api";
import type { QueryContext } from "./workspace";
import { computed, ref, toValue } from "vue";

export interface ChenStoredEntry {
  id: string;
  kind: "draft" | "execution";
  sql: string;
  context: QueryContext;
  at: number;
  status?: string;
  title?: string;
}

const PREFIX = "jumpserver-client:chen-local-history:";
export const MAX_ENTRIES = 50;
export const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
// Longer statements (dumps, generated inserts) are not worth a slot in a ~5 MB per-origin quota.
export const MAX_SQL_LENGTH = 64 * 1024;

/** Insert or replace by id, newest first, dropping expired, empty and oversized entries. */
export function upsertEntry(list: ChenStoredEntry[], entry: ChenStoredEntry, now = Date.now()): ChenStoredEntry[] {
  const rest = list.filter((item) => item.id !== entry.id);
  const next = entry.sql.trim() && entry.sql.length <= MAX_SQL_LENGTH ? [entry, ...rest] : rest;
  return pruneEntries(next, now);
}

export function pruneEntries(list: ChenStoredEntry[], now = Date.now()): ChenStoredEntry[] {
  return list
    .filter((item) => now - item.at < MAX_AGE_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_ENTRIES);
}

function readEntries(key: string): ChenStoredEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? pruneEntries(parsed) : [];
  } catch {
    return [];
  }
}

function writeEntries(key: string, list: ChenStoredEntry[]) {
  try {
    if (list.length) localStorage.setItem(key, JSON.stringify(list));
    else localStorage.removeItem(key);
  } catch {
    // Quota exceeded: keep the newest half rather than nothing.
    try {
      localStorage.setItem(key, JSON.stringify(list.slice(0, Math.floor(list.length / 2))));
    } catch {
      /* storage unavailable: the in-memory history still works */
    }
  }
}

// One reactive copy per storage key, shared by every pane of the page and kept in sync across windows.
const stores = new Map<string, Ref<ChenStoredEntry[]>>();
// Drafts written by this page load: they belong to open tabs, so they are not offered as recovered.
const ownDraftIds = new Set<string>();
let listening = false;

function store(key: string) {
  let entries = stores.get(key);
  if (!entries) {
    entries = ref<ChenStoredEntry[]>(readEntries(key));
    stores.set(key, entries);
  }
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("storage", (event) => {
      if (event.key === null) for (const [name, item] of stores) item.value = readEntries(name);
      else if (event.key && stores.has(event.key)) stores.get(event.key)!.value = readEntries(event.key);
    });
  }
  return entries;
}

function clearAll() {
  for (const name of Object.keys(localStorage)) if (name.startsWith(PREFIX)) localStorage.removeItem(name);
  for (const item of stores.values()) item.value = [];
}

const draftId = (tabId: string) => `draft:${tabId}`;

export function useChenLocalHistory(session: MaybeRefOrGetter<GoSession | null | undefined>) {
  // Off by default (INTERACTION.md rule 7): SQL reaches browser storage only after the user opts in.
  const enabled = useLocalStorage("jumpserver-client:chen-local-history-enabled", false);
  const key = computed(() => {
    const value = toValue(session);
    return value ? `${PREFIX}${value.asset}:${value.account}` : "";
  });
  const entries = computed(() => (enabled.value && key.value ? store(key.value).value : []));
  const recovered = computed(() => entries.value.filter((item) => !ownDraftIds.has(item.id)));

  function update(change: (list: ChenStoredEntry[]) => ChenStoredEntry[]) {
    if (!enabled.value || !key.value) return;
    const entriesRef = store(key.value);
    entriesRef.value = change(entriesRef.value);
    writeEntries(key.value, entriesRef.value);
  }

  return {
    enabled,
    entries,
    recovered,
    setEnabled(value: boolean) {
      enabled.value = value;
      if (!value) clearAll();
    },
    saveDraft(tabId: string, sql: string, context: QueryContext, title: string) {
      const id = draftId(tabId);
      ownDraftIds.add(id);
      update((list) => upsertEntry(list, { id, kind: "draft", sql, context: { ...context }, title, at: Date.now() }));
    },
    dropDraft(tabId: string) {
      update((list) => list.filter((item) => item.id !== draftId(tabId)));
    },
    recordExecution(id: string, sql: string, context: QueryContext, status: string, at: number) {
      update((list) =>
        upsertEntry(list, { id: `exec:${id}`, kind: "execution", sql, context: { ...context }, status, at })
      );
    },
    remove(id: string) {
      update((list) => list.filter((item) => item.id !== id));
    }
  };
}
