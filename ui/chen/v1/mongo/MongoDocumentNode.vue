<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  bsonScalar,
  documentKeys,
  fieldValue,
  initialFieldCount,
  branch as isBranch,
  maxTreeDepth,
  pathKey
} from "./mongoDocumentTree";

const props = defineProps<{
  name: string;
  value: unknown;
  row: number;
  path: string[];
  openedPaths: Set<string>;
  limits: Map<string, number>;
  canFilterPath?: (path: string[]) => boolean;
}>();
const emit = defineEmits<{
  filter: [condition: { path: string; value: unknown }];
  toggle: [key: string];
  more: [key: string];
}>();
const { t } = useI18n();
const id = computed(() => pathKey(props.row, props.path));
const opened = computed(() => props.openedPaths.has(id.value));
const shown = computed(() => props.limits.get(id.value) ?? initialFieldCount);
const chars = ref(200);
const depth = computed(() => props.path.length - 1);
const ejson = computed(() => bsonScalar(props.value));
const branch = computed(() => isBranch(props.value));
const fieldPath = computed(() => props.path);
const mayFilter = computed(() => !branch.value && props.canFilterPath?.(fieldPath.value));
const filterLabel = computed(() => t("Chen.MongoDetails.AddToFilter"));
function addCondition() {
  if (mayFilter.value) emit("filter", { path: fieldPath.value.join("."), value: props.value });
}
const menu = computed(() => [{ label: filterLabel.value, icon: "i-lucide-list-filter", onSelect: addCondition }]);
const children = computed(() => (branch.value ? documentKeys(props.value, shown.value + 1) : []));
const countLabel = computed(() => {
  if (Array.isArray(props.value)) return `[${props.value.length}]`;
  const count = children.value.length;
  return `{${count > shown.value ? `${shown.value}+` : count}}`;
});
const scalar = computed(() => {
  if (ejson.value) return ejson.value.text.slice(0, chars.value) + (ejson.value.text.length > chars.value ? "…" : "");
  if (typeof props.value === "string") {
    const text = props.value.slice(0, chars.value);
    return JSON.stringify(text) + (text.length < props.value.length ? "…" : "");
  }
  return String(props.value);
});
const tone = computed(
  () =>
    ejson.value?.tone ||
    (typeof props.value === "string" ? "string" : typeof props.value === "number" ? "number" : "constant")
);
</script>

<template>
  <div class="min-w-0 text-xs leading-5" data-mongo-node :data-field="name" :data-mongo-path="JSON.stringify(path)">
    <button
      v-if="branch"
      type="button"
      class="flex max-w-full items-baseline gap-1 rounded-sm text-left outline-none hover:bg-[var(--app-state-hover)] focus-visible:ring-2 focus-visible:ring-primary"
      :aria-expanded="opened"
      :disabled="!children.length || depth >= maxTreeDepth"
      @click="emit('toggle', id)"
    >
      <UIcon
        :name="opened ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        class="size-3 shrink-0 self-center text-muted"
      />
      <span class="break-all font-medium">{{ name }}</span>
      <span class="text-muted">:</span>
      <span class="text-muted">
        {{ Array.isArray(value) ? "Array" : "Object" }}
        <span class="ml-1">{{ countLabel }}</span>
      </span>
      <span v-if="depth >= maxTreeDepth" class="text-muted">· {{ t("Chen.MongoDetails.DepthLimit") }}</span>
    </button>
    <UContextMenu v-else :items="menu" :disabled="!mayFilter">
      <div class="group/field flex min-w-0 items-baseline gap-1 pl-4" :data-mongo-scalar-path="fieldPath.join('.')">
        <span class="shrink-0 font-medium">{{ name }}</span>
        <span class="text-muted">:</span>
        <span class="min-w-0 break-all whitespace-pre-wrap" :class="`mongo-${tone}`">{{ scalar }}</span>
        <span
          v-if="ejson"
          class="shrink-0 select-none rounded bg-[var(--workspace-surface-sub-panel)] px-1 text-[10px] leading-4 text-muted"
        >
          {{ ejson.type }}
        </span>
        <button
          v-if="(typeof value === 'string' && value.length > chars) || (ejson && ejson.text.length > chars)"
          type="button"
          class="shrink-0 rounded text-primary focus-visible:ring-2"
          @click="chars += 1200"
        >
          {{ t("Chen.GoV1Expand") }}
        </button>
        <button
          v-if="mayFilter"
          type="button"
          class="self-center rounded-sm px-0.5 text-muted opacity-0 hover:text-primary group-hover/field:opacity-100 focus-visible:opacity-100 focus-visible:ring-2"
          :title="filterLabel"
          :aria-label="`${filterLabel} · ${fieldPath.join('.')}`"
          data-mongo-add-filter
          @click.stop="addCondition"
        >
          <UIcon name="i-lucide-list-filter-plus" class="block size-3.5" />
        </button>
      </div>
    </UContextMenu>
    <div v-if="opened && branch && depth < maxTreeDepth" class="ml-1.5 border-l border-default pl-3">
      <MongoDocumentNode
        v-for="key in children.slice(0, shown)"
        :key="key"
        :name="key"
        :value="fieldValue(value, key)"
        :row="row"
        :opened-paths="openedPaths"
        :limits="limits"
        :path="[...fieldPath, key]"
        :can-filter-path="canFilterPath"
        @toggle="emit('toggle', $event)"
        @more="emit('more', $event)"
        @filter="emit('filter', $event)"
      />
      <button
        v-if="shown < children.length"
        type="button"
        class="ml-4 rounded text-primary focus-visible:ring-2"
        @click="emit('more', id)"
      >
        {{ t("Chen.MongoDetails.ShowMore") }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.mongo-type {
  color: var(--syntax-type);
}
.mongo-string {
  color: var(--syntax-string);
}
.mongo-number {
  color: var(--syntax-number);
}
.mongo-constant {
  color: var(--syntax-constant);
}
</style>
