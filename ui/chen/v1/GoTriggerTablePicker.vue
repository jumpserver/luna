<script setup lang="ts">
import { refDebounced } from "@vueuse/core";
import { onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { chenErrorText } from "~/chen/utils/errorMessages";
import type { ChenGoApi, GoCatalogRelation } from "./api";

const props = defineProps<{
  api: ChenGoApi;
  sessionId: string;
  database: string;
  schema: string;
  ready: boolean;
}>();
const emit = defineEmits<{ select: [table: GoCatalogRelation]; close: [] }>();
const { t } = useI18n();
const search = ref("");
const filter = refDebounced(search, 200);
const tables = ref<GoCatalogRelation[]>([]);
const cursor = ref("");
const busy = ref(false);
const error = ref("");
let pending: AbortController | undefined;

async function load(append = false) {
  pending?.abort();
  if (!append) {
    tables.value = [];
    cursor.value = "";
  }
  error.value = "";
  busy.value = false;
  if (!props.ready) return;
  const controller = new AbortController();
  pending = controller;
  busy.value = true;
  try {
    const page = await props.api.catalogRelations(
      props.sessionId,
      {
        database: props.database,
        schema: props.schema,
        kind: "table",
        q: filter.value || undefined,
        cursor: append ? cursor.value : undefined
      },
      controller.signal
    );
    if (controller.signal.aborted) return;
    const eligible = page.items.filter(
      (item) =>
        item.can_create_trigger &&
        item.database === props.database &&
        item.schema === props.schema &&
        item.kind === "table"
    );
    tables.value = append ? [...tables.value, ...eligible] : eligible;
    cursor.value = page.has_more ? page.next_cursor || "" : "";
  } catch (cause) {
    if (!controller.signal.aborted) error.value = chenErrorText(cause, t);
  } finally {
    if (!controller.signal.aborted) busy.value = false;
  }
}
watch([() => props.sessionId, () => props.database, () => props.schema, () => props.ready, filter], () => load(), {
  immediate: true
});
onBeforeUnmount(() => pending?.abort());
</script>

<template>
  <UModal
    :open="true"
    :title="t('Chen.ProgramNewTrigger')"
    :description="[database, schema].join(' · ')"
    @update:open="!$event && emit('close')"
  >
    <template #body>
      <UFormField :label="t('Chen.TableName')">
        <UInput v-model="search" class="w-full" :placeholder="t('Chen.SearchTables')" />
      </UFormField>
      <div class="mt-2 flex max-h-72 flex-col items-start overflow-y-auto">
        <UButton
          v-for="item in tables"
          :key="item.name"
          variant="ghost"
          color="neutral"
          icon="i-lucide-table"
          :label="item.name"
          :disabled="!ready || search !== filter"
          @click="emit('select', item)"
        />
        <p v-if="error" role="alert" class="text-error">{{ error }}</p>
        <p v-else-if="busy" role="status" class="text-muted">{{ t("Chen.GoV1Loading") }}</p>
        <p v-else-if="!tables.length" role="status" class="text-muted">{{ t("Chen.GoV1EmptyCatalog") }}</p>
        <UButton
          v-if="cursor || error"
          variant="link"
          :loading="busy"
          :disabled="!ready || busy"
          :label="t(error ? 'Chen.GoV1Retry' : 'Chen.GoV1LoadMore')"
          @click="load(!!cursor)"
        />
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="soft" :label="t('Common.Cancel')" @click="emit('close')" />
    </template>
  </UModal>
</template>
