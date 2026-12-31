<script setup lang="ts">
const { t } = useI18n();
const { select, labels } = useWorkbench();
const { isMacOS } = usePlatform();
const { collapse, setCollapse } = useSettingManager();
const isNarrowScreen = useMediaQuery("(max-width: 767px)");
const { openHoverPreview, closeHoverPreview, scheduleHoverPreviewClose } = useSidebarLayout();
const isMacClient = computed(() => isDesktopRuntime() && isMacOS.value);
const showHeaderLogo = computed(() => !isDesktopRuntime());
const headerIconButtonClass =
  "workspace-header-button grid shrink-0 place-items-center rounded-lg p-0 text-muted transition-colors hover:bg-accented hover:text-highlighted";

const sidebarLabel = computed(() => (collapse.value ? t("Sidebar.Expand") : t("Sidebar.Collapse")));

const toggleSidebar = () => {
  closeHoverPreview();
  setCollapse(!collapse.value);
};

const previewSidebar = (event: PointerEvent) => {
  if (event.pointerType === "mouse" && collapse.value && !isNarrowScreen.value) openHoverPreview();
};
</script>

<template>
  <div class="relative z-20 flex h-full items-center gap-1" :class="isMacClient ? 'pl-[88px]' : 'pl-1.5 md:pl-2.5'">
    <UTooltip v-if="showHeaderLogo && !isNarrowScreen" :text="labels.home">
      <button type="button" class="mr-1.5 inline-flex cursor-pointer" :aria-label="labels.home" @click="select('home')">
        <BrandLogo class="size-[22px] shrink-0" />
      </button>
    </UTooltip>
    <UTooltip arrow :text="sidebarLabel">
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :class="headerIconButtonClass"
        :icon="collapse ? 'i-proicons-panel-left-expand' : 'i-proicons-panel-left'"
        :aria-label="sidebarLabel"
        :aria-expanded="!collapse"
        :ui="{ leadingIcon: 'm-0 size-(--workspace-header-icon-size)' }"
        @pointerenter="previewSidebar"
        @pointerleave="collapse && scheduleHoverPreviewClose()"
        @click="toggleSidebar"
      />
    </UTooltip>
  </div>
</template>
