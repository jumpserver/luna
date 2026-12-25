<script setup lang="ts">
import { spaceRef, taskSection } from "~/utils/workbenchRoutes";
defineProps<{ collapsed: boolean }>();
const { t } = useI18n();
const { openTask, currentTask, spaces, findSpace, spaceName, sections, spaceError, reloadSpaces, openLina } =
  useWorkbench();
const selected = computed(() => currentTask.value?.space || "personal");
const options = computed(() =>
  spaces.value.map((item) => ({ label: spaceName(spaceRef(item)), value: spaceRef(item) }))
);
const items = computed(() =>
  sections.value.filter(([key]) => key !== "quick-job" || findSpace(selected.value)?.capabilities?.ops?.quick_run)
);
const section = computed(() => taskSection(currentTask.value?.path || ""));
</script>
<template>
  <div class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto p-2">
    <UButton
      v-if="spaceError"
      size="sm"
      icon="i-lucide-refresh-cw"
      :label="collapsed ? undefined : t('UserProfile.Retry')"
      variant="ghost"
      @click="reloadSpaces()"
    />
    <USelect
      v-else-if="!collapsed && options.length > 1"
      size="sm"
      :model-value="selected"
      :items="options"
      :aria-label="t('Jobs.Space')"
      icon="i-lucide-layers"
      class="mb-1.5 w-full"
      @update:model-value="openTask(`/jobs/overview?workspace=${$event}`)"
    />
    <template v-for="[key, icon, label] in items" :key="key">
      <USeparator v-if="key === 'scripts' || key === 'library'" class="my-1.5" />
      <UTooltip :text="label" :disabled="!collapsed">
        <UButton
          size="sm"
          :icon="icon"
          :label="collapsed ? undefined : label"
          :aria-label="label"
          :color="section === key ? 'primary' : 'neutral'"
          :variant="section === key ? 'soft' : 'ghost'"
          :aria-current="section === key ? 'page' : undefined"
          class="gap-2 text-sm font-normal"
          :class="collapsed ? 'justify-center' : 'px-2 py-1'"
          @click="openTask(`/jobs/${key}`)"
        />
      </UTooltip>
    </template>
    <UButton
      size="sm"
      class="mt-auto gap-2 px-2 py-1 text-sm font-normal text-muted"
      color="neutral"
      variant="ghost"
      icon="i-lucide-settings"
      :label="collapsed ? undefined : t('Jobs.Settings')"
      :aria-label="t('Jobs.Settings')"
      :trailing-icon="collapsed ? undefined : 'i-lucide-arrow-up-right'"
      @click="openLina(`/jobs/settings?workspace=${selected}`)"
    />
  </div>
</template>
