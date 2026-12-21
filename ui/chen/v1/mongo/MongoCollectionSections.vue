<script lang="ts">
export type MongoCollectionSection = "documents" | "aggregations" | "schema" | "indexes" | "validation";
</script>

<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps<{ documentCount?: number | null; indexCount?: number | null }>();
defineSlots<{ [K in MongoCollectionSection]?: (args: { active: boolean }) => unknown }>();
const section = defineModel<MongoCollectionSection>({ default: "documents" });
const { locale, t } = useI18n();
const groupId = useId();
const tablist = ref<HTMLElement>();
const tabs = computed(
  () =>
    [
      { key: "documents", label: t("Chen.MongoDetails.Documents"), count: props.documentCount },
      { key: "aggregations", label: t("Chen.MongoDetails.Aggregations") },
      {
        key: "schema",
        label: t("Chen.Schema"),
        unavailable: t("Chen.MongoDetails.SamplingUnavailable")
      },
      {
        key: "indexes",
        label: t("Chen.Indexes"),
        count: props.indexCount,
        unavailable: t("Chen.MongoDetails.IndexesUnavailable")
      },
      {
        key: "validation",
        label: t("Chen.MongoDetails.Validation"),
        unavailable: t("Chen.MongoDetails.ValidationUnavailable")
      }
    ] as const
);
const visited = reactive(new Set<MongoCollectionSection>());
watch(section, (key) => visited.add(key), { immediate: true });

function onTabKey(event: KeyboardEvent, index: number) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const last = tabs.value.length - 1;
  let next: number;
  switch (event.key) {
    case "ArrowRight":
      next = index === last ? 0 : index + 1;
      break;
    case "ArrowLeft":
      next = index === 0 ? last : index - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = last;
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  section.value = tabs.value[next]!.key;
  tablist.value?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col" data-mongo-collection-sections>
    <div
      ref="tablist"
      role="tablist"
      :aria-label="t('Chen.MongoDetails.CollectionViews')"
      class="flex min-w-0 shrink-0 items-stretch gap-1 overflow-x-auto border-b border-default px-2"
    >
      <UButton
        v-for="(tab, index) in tabs"
        :id="`${groupId}-tab-${tab.key}`"
        :key="tab.key"
        type="button"
        role="tab"
        size="sm"
        variant="ghost"
        :color="section === tab.key ? 'primary' : 'neutral'"
        :tabindex="section === tab.key ? 0 : -1"
        :aria-selected="section === tab.key"
        :aria-controls="`${groupId}-panel-${tab.key}`"
        :data-mongo-section="tab.key"
        class="shrink-0 gap-1.5 rounded-none border-b-2 border-transparent px-2.5 py-2 whitespace-nowrap focus-visible:ring-inset aria-selected:border-primary aria-selected:font-semibold"
        @click="section = tab.key"
        @keydown="onTabKey($event, index)"
      >
        {{ tab.label }}
        <span
          v-if="'count' in tab && tab.count != null"
          class="rounded-full border border-default bg-elevated px-1.5 text-xs leading-4 font-medium text-muted tabular-nums"
        >
          {{ tab.count.toLocaleString(locale.replaceAll("_", "-")) }}
        </span>
      </UButton>
    </div>
    <div
      v-for="tab in tabs"
      v-show="section === tab.key"
      :id="`${groupId}-panel-${tab.key}`"
      :key="tab.key"
      role="tabpanel"
      :aria-labelledby="`${groupId}-tab-${tab.key}`"
      :data-mongo-section-panel="tab.key"
      tabindex="0"
      class="flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
    >
      <slot v-if="visited.has(tab.key)" :name="tab.key" :active="section === tab.key">
        <p v-if="'unavailable' in tab" class="m-auto px-4 py-6 text-center text-sm text-muted">{{ tab.unavailable }}</p>
      </slot>
    </div>
  </div>
</template>
