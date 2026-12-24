<script setup lang="ts">
import type { MongoFavorite, MongoFavoriteScope, MongoFavoriteStore } from "./mongoFavorites";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import { isChenFavoriteOrg } from "~/composables/useApiRequest";
import {
  createMongoSessionFavorites,
  deviceMongoFavorites,
  favoritePageSize,
  migratePreviewFavorites
} from "./mongoFavorites";

const props = defineProps<{
  scope: MongoFavoriteScope | null;
  storage: "device" | "session" | "managed";
  filter: string;
  compact?: boolean;
  available: boolean;
  canSave: boolean;
  canInsert: boolean;
  sessionFavorites?: MongoFavoriteStore;
  legacyPreview?: { database: string; collection: string };
}>();
const emit = defineEmits<{ insert: [filter: string] }>();
const { t, locale } = useI18n();
const toast = useToast();
const fallbackSession = createMongoSessionFavorites();
const store = computed(() =>
  props.storage === "device" ? deviceMongoFavorites : (props.sessionFavorites ?? fallbackSession)
);
const orgHint = computed(() =>
  props.storage === "managed" && !isChenFavoriteOrg(props.scope?.orgId)
    ? t("Chen.FavoriteOrganizationRequired")
    : undefined
);
const usable = computed(() => props.available && !orgHint.value && !!props.scope?.userId && !!props.scope.connectionId);
const open = ref(false);
const saveDraft = ref<{ filter: string; name: string; shared: boolean }>();
const rows = ref<MongoFavorite[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const editing = ref<string | null>(null);
const newName = ref("");
const deleting = ref<MongoFavorite | null>(null);
const deleteOpen = computed({
  get: () => deleting.value !== null,
  set: (value: boolean) => {
    if (!value) deleting.value = null;
  }
});
let identity = 0;
let readSerial = 0;

function reset() {
  identity++;
  readSerial++;
  open.value = false;
  saveDraft.value = undefined;
  busy.value = false;
  loading.value = false;
  error.value = "";
  rows.value = [];
  total.value = 0;
  page.value = 1;
  editing.value = null;
  newName.value = "";
  deleting.value = null;
}

watch(
  [
    () => props.scope?.userId,
    () => props.scope?.orgId,
    () => props.scope?.connectionId,
    () => props.available,
    () => props.canSave,
    () => props.canInsert,
    store,
    () => props.legacyPreview?.database,
    () => props.legacyPreview?.collection
  ],
  reset,
  { flush: "sync" }
);
onBeforeUnmount(reset);
watch(open, (value) => {
  if (!value) {
    editing.value = null;
    newName.value = "";
    deleting.value = null;
  }
});

function displayName(entry: MongoFavorite) {
  return (
    entry.name ||
    `${t("Chen.Filter")} · ${new Intl.DateTimeFormat(locale.value.replaceAll("_", "-"), {
      dateStyle: "short",
      timeStyle: "medium"
    }).format(entry.createdAt)}`
  );
}

async function load(requested = page.value) {
  const scope = props.scope;
  if (!usable.value || !scope) return;
  const serial = ++readSerial;
  const source = store.value;
  loading.value = true;
  error.value = "";
  try {
    if (props.storage === "device" && props.legacyPreview) await migratePreviewFavorites(scope, props.legacyPreview);
    const result = await source.list(scope, requested);
    if (serial !== readSerial) return;
    rows.value = result.entries;
    total.value = result.total;
    page.value = result.page;
  } catch {
    if (serial === readSerial) {
      error.value = t("Chen.MongoFavorites.Failure");
      rows.value = [];
      total.value = 0;
    }
  } finally {
    if (serial === readSerial) loading.value = false;
  }
}

function show() {
  if (!usable.value) return;
  open.value = true;
  void load(1);
}

async function perform(
  action: (source: MongoFavoriteStore, scope: MongoFavoriteScope, current: () => boolean) => Promise<void>
) {
  const scope = props.scope;
  if (!usable.value || !scope || busy.value) return;
  const generation = identity;
  const current = () => generation === identity;
  busy.value = true;
  error.value = "";
  try {
    await action(store.value, scope, current);
  } catch {
    if (current()) {
      if (open.value) error.value = t("Chen.MongoFavorites.Failure");
      else toast.add({ title: t("Chen.MongoFavorites.Failure"), color: "error" });
    }
  } finally {
    if (current()) busy.value = false;
  }
}

function save() {
  if (!usable.value || !props.canSave || busy.value) return;
  saveDraft.value = { filter: props.filter, name: "", shared: false };
}

function confirmSave() {
  const draft = saveDraft.value;
  if (!draft || !props.canSave) return;
  return perform(async (source, scope, current) => {
    await source.save(scope, draft.filter, draft.name.trim(), draft.shared);
    if (!current()) return;
    saveDraft.value = undefined;
    toast.add({ title: t("Chen.SaveSucceeded"), color: "success" });
    if (open.value) await load(1);
  });
}

async function insert(entry: MongoFavorite) {
  if (!props.canInsert) return;
  await perform(async (source, scope, current) => {
    const saved = await source.find(scope, entry.id);
    if (!current() || !open.value || !props.canInsert) return;
    if (!saved) {
      await load();
      if (current()) error.value = t("Chen.MongoFavorites.Missing");
      return;
    }
    emit("insert", saved.filter);
    open.value = false;
  });
}

function isOwner(entry: MongoFavorite) {
  return props.storage !== "managed" || entry.isOwner === true;
}

function startRename(entry: MongoFavorite) {
  if (!isOwner(entry) || !props.canSave || !usable.value || busy.value) return;
  newName.value = displayName(entry);
  editing.value = entry.id;
  error.value = "";
}

function rename(entry: MongoFavorite) {
  const name = newName.value.trim();
  if (!isOwner(entry) || !props.canSave || !name || entry.id !== editing.value) return;
  return perform(async (source, scope, current) => {
    const found = await source.rename(scope, entry.id, name);
    if (!current()) return;
    editing.value = null;
    await load();
    if (current() && !found) error.value = t("Chen.MongoFavorites.Missing");
  });
}

function requestDelete(entry: MongoFavorite) {
  if (isOwner(entry) && props.canSave && usable.value && !busy.value) deleting.value = entry;
}

function remove() {
  const target = deleting.value;
  if (!target || !isOwner(target) || !props.canSave) return;
  return perform(async (source, scope, current) => {
    const found = await source.remove(scope, target.id);
    if (!current()) return;
    deleting.value = null;
    await load();
    if (current() && !found) error.value = t("Chen.MongoFavorites.Missing");
  });
}

defineExpose({ save, show });
</script>

<template>
  <div class="inline-flex shrink-0 items-center gap-0.5" :title="orgHint">
    <UButton
      icon="i-lucide-bookmark-plus"
      :size="compact ? 'xs' : 'sm'"
      color="neutral"
      variant="ghost"
      :aria-label="t('Chen.MongoFavorites.Save')"
      :title="orgHint || t('Chen.MongoFavorites.Save')"
      :disabled="!usable || !canSave || busy"
      data-mongo-favorite-save
      @click="save"
    />
    <UButton
      icon="i-lucide-book-open"
      :size="compact ? 'xs' : 'sm'"
      color="neutral"
      :variant="compact ? 'ghost' : 'soft'"
      :label="compact ? undefined : t('Chen.MongoFavorites.Title')"
      :aria-label="t('Chen.MongoFavorites.Title')"
      :title="orgHint || t('Chen.MongoFavorites.Title')"
      :disabled="!usable"
      data-mongo-favorites-open
      @click="show"
    />
  </div>

  <ChenWorkspaceModal
    :open="!!saveDraft"
    :title="t('Chen.MongoFavorites.Save')"
    :close="!busy"
    :dismissible="!busy"
    :ui="{ content: 'sm:max-w-md' }"
    @update:open="!$event && (saveDraft = undefined)"
  >
    <template #body>
      <form v-if="saveDraft" @submit.prevent="confirmSave">
        <UFormField :label="t('Chen.MongoFavorites.Name')">
          <UInput v-model="saveDraft.name" class="w-full" autofocus :maxlength="128" :disabled="busy" />
        </UFormField>
        <UCheckbox
          v-if="storage === 'managed'"
          v-model="saveDraft.shared"
          :disabled="busy"
          :label="t('Chen.ShareSqlWithEveryone')"
          class="mt-3"
        />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          color="neutral"
          variant="soft"
          :disabled="busy"
          :label="t('Common.Cancel')"
          @click="saveDraft = undefined"
        />
        <UButton :loading="busy" :disabled="!canSave || !usable" :label="t('Common.Confirm')" @click="confirmSave" />
      </div>
    </template>
  </ChenWorkspaceModal>

  <ChenWorkspaceModal
    v-model:open="open"
    :title="t('Chen.MongoFavorites.Title')"
    :dismissible="false"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <p class="mb-2 text-xs text-muted">
        {{
          storage === "managed"
            ? t("Chen.MongoFavorites.Managed")
            : t(storage === "device" ? "Chen.MongoFavorites.Device" : "Chen.MongoFavorites.Session")
        }}
      </p>
      <p v-if="!canInsert" class="mb-2 text-xs text-muted">{{ t("Chen.MongoFavorites.NoPaste") }}</p>
      <div v-if="error" role="alert" class="mb-2 flex items-center gap-2 text-sm text-error">
        {{ error }}
        <UButton size="xs" variant="ghost" color="neutral" :label="t('Chen.Retry')" :disabled="busy" @click="load()" />
      </div>
      <div v-if="loading" class="grid min-h-32 place-items-center text-muted" aria-busy="true">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
      </div>
      <p v-else-if="!rows.length && !error" class="grid min-h-32 place-items-center text-sm text-muted">
        {{ t("Chen.MongoFavorites.None") }}
      </p>
      <div v-else-if="rows.length" class="max-h-[60vh] overflow-auto rounded-md border border-default">
        <table class="w-full min-w-[31rem] table-fixed text-left text-sm">
          <thead class="sticky top-0 bg-elevated text-muted">
            <tr>
              <th class="w-2/5 px-3 py-2 font-medium">{{ t("Chen.Name") }}</th>
              <th class="px-3 py-2 font-medium">{{ t("Chen.Filter") }}</th>
              <th class="w-32" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-for="entry in rows" :key="entry.id" :data-favorite-id="entry.id" class="hover:bg-elevated/60">
              <td class="truncate px-3 py-2" :title="displayName(entry)">
                <UInput
                  v-if="editing === entry.id"
                  v-model="newName"
                  :maxlength="128"
                  autofocus
                  size="xs"
                  :aria-label="t('Chen.Rename')"
                  :disabled="busy"
                  @keydown.enter.prevent="rename(entry)"
                  @keydown.esc.stop.prevent="editing = null"
                />
                <div v-else class="flex items-center gap-2">
                  <span class="truncate">{{ displayName(entry) }}</span>
                  <UBadge v-if="entry.shared" size="xs" color="neutral" variant="subtle" class="shrink-0">
                    {{ t("Chen.MongoFavorites.Shared") }}
                  </UBadge>
                </div>
              </td>
              <td class="truncate px-3 py-2 font-mono text-xs text-muted" :title="entry.filter || '{}'">
                {{ entry.filter || "{}" }}
              </td>
              <td class="px-2 py-2">
                <div v-if="editing === entry.id" class="flex justify-end gap-1">
                  <UButton
                    size="xs"
                    variant="ghost"
                    icon="i-lucide-check"
                    :disabled="!canSave || busy || !newName.trim()"
                    :aria-label="t('Common.Save')"
                    :title="t('Common.Save')"
                    @click="rename(entry)"
                  />
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-lucide-x"
                    :disabled="busy"
                    :aria-label="t('Common.Cancel')"
                    :title="t('Common.Cancel')"
                    @click="editing = null"
                  />
                </div>
                <div v-else class="flex justify-end gap-1">
                  <UButton
                    size="xs"
                    variant="ghost"
                    :label="t('Chen.Insert')"
                    :aria-label="t('Chen.MongoFavorites.Insert')"
                    :title="t('Chen.MongoFavorites.Insert')"
                    :disabled="!canInsert || busy"
                    @click="insert(entry)"
                  />
                  <UButton
                    v-if="isOwner(entry)"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-lucide-pencil"
                    :aria-label="t('Chen.Rename')"
                    :title="t('Chen.Rename')"
                    :disabled="!canSave || busy"
                    @click="startRename(entry)"
                  />
                  <UButton
                    v-if="isOwner(entry)"
                    size="xs"
                    color="error"
                    variant="ghost"
                    icon="i-lucide-trash-2"
                    :aria-label="t('Chen.MongoFavorites.Delete')"
                    :title="t('Chen.MongoFavorites.Delete')"
                    :disabled="!canSave || busy"
                    @click="requestDelete(entry)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="total > favoritePageSize" class="mt-3 flex items-center justify-between gap-2">
        <span class="text-xs text-muted">{{ t("Chen.MongoFavorites.Count", { n: total }) }}</span>
        <UPagination
          :disabled="busy || loading"
          :page="page"
          :items-per-page="favoritePageSize"
          :total="total"
          size="sm"
          @update:page="load"
        />
      </div>
    </template>
  </ChenWorkspaceModal>

  <ChenWorkspaceModal v-model:open="deleteOpen" :title="t('Chen.MongoFavorites.Delete')">
    <template #body>
      <p v-if="deleting" class="text-sm text-muted">
        {{ t("Chen.MongoFavorites.Remove", { name: displayName(deleting) }) }}
      </p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" :disabled="busy" :label="t('Common.Cancel')" @click="deleting = null" />
        <UButton color="error" :disabled="!canSave" :loading="busy" :label="t('Common.Confirm')" @click="remove" />
      </div>
    </template>
  </ChenWorkspaceModal>
</template>
