<script setup lang="ts">
import Profile from "~/components/SideBar/profile.vue";
import { workspaceAiEnabled } from "~/shared/aiAvailability";
import { useAiPreferences } from "~/shared/aiPreferences";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { isDesktopRuntime } from "~/utils/runtime";

const props = withDefaults(defineProps<{ showProfile?: boolean }>(), { showProfile: true });

const { t } = useI18n();
const { loggedIn } = storeToRefs(useUserInfoStore());
const { activeWorkspaceMode, isUtilityRoute } = useWorkspaceMode();
const { open: rightPanelOpen, toggle: toggleRightPanel } = useRightPanel();
const { open: aiPanelOpen, toggleAi } = useAiPanel();
const { state: webSession } = useWebSessionLock();
const messageScope = computed(() => {
  if (!import.meta.client || isDesktopRuntime() || !props.showProfile || !loggedIn.value || isUtilityRoute.value) {
    return;
  }
  const { ready, locked, loggingOut, logoutAt, session } = webSession.value;
  if (ready && !locked && !loggingOut && !logoutAt) return session?.scope;
});
const { enabled: deviceAiEnabled } = useAiPreferences();
const { activeTabId, nativeFullscreen, toggleFullscreen, workspaceFullscreen } = useWorkspaceTabs();
const showAiButton = computed(() => loggedIn.value && !isUtilityRoute.value && deviceAiEnabled.value);
const showRightPanelButton = computed(
  () => loggedIn.value && !isUtilityRoute.value && activeWorkspaceMode.value !== "files"
);
const isFullscreen = computed(() => workspaceFullscreen.value || nativeFullscreen.value);
const showFullscreenButton = computed(() => loggedIn.value && !isUtilityRoute.value && Boolean(activeTabId.value));
const fullscreenLabel = computed(() => t("TabMenu.FullscreenCurrent"));

const aiButtonLabel = computed(() =>
  t(
    !workspaceAiEnabled.value ? "RightPanel.AIDisabled" : aiPanelOpen.value ? "RightPanel.AIClose" : "RightPanel.AIOpen"
  )
);
const headerIconButtonClass =
  "workspace-header-button grid shrink-0 place-items-center rounded-lg p-0 text-[var(--app-text-secondary)] transition-colors hover:bg-[var(--app-hover-soft)] hover:text-[var(--app-fg)]";
const headerIconButtonActiveClass = "bg-[var(--app-hover-soft)] text-[var(--app-fg)]";

const handleToggleAi = () => {
  toggleAi();
};

const handleToggleFullscreen = () => {
  void toggleFullscreen();
};
</script>

<template>
  <section class="flex items-center h-full">
    <div class="flex items-center gap-1.5 px-2">
      <LazyHeaderSiteMessages v-if="messageScope" :key="messageScope" :button-class="headerIconButtonClass" />

      <UTooltip v-if="showAiButton" arrow :text="aiButtonLabel">
        <UButton
          data-ai-context="preserve"
          :aria-label="aiButtonLabel"
          :aria-pressed="aiPanelOpen"
          :disabled="!workspaceAiEnabled"
          size="sm"
          color="neutral"
          variant="ghost"
          class="ai-launcher"
          :class="[headerIconButtonClass, aiPanelOpen ? headerIconButtonActiveClass : '']"
          @click="handleToggleAi"
        >
          <template #leading>
            <span class="relative block size-(--workspace-header-icon-size)" aria-hidden="true">
              <UIcon name="i-lucide-sparkle" mode="css" class="ai-launcher-star absolute inset-0 size-full" />
              <UIcon
                name="i-lucide-sparkle"
                class="ai-launcher-twinkle ai-launcher-warm absolute right-0 top-0 size-1/3"
              />
              <UIcon
                name="i-lucide-sparkle"
                class="ai-launcher-twinkle ai-launcher-cool absolute bottom-0 left-0 size-1/3"
              />
            </span>
          </template>
        </UButton>
      </UTooltip>

      <Profile v-if="props.showProfile" />

      <UTooltip v-if="showFullscreenButton" arrow :text="fullscreenLabel">
        <UButton
          :icon="isFullscreen ? 'i-lucide-minimize' : 'i-lucide-fullscreen'"
          :aria-label="fullscreenLabel"
          :aria-pressed="isFullscreen"
          size="sm"
          color="neutral"
          variant="ghost"
          :class="[headerIconButtonClass, isFullscreen ? headerIconButtonActiveClass : '']"
          :ui="{ leadingIcon: 'm-0 size-(--workspace-header-icon-size)' }"
          @click="handleToggleFullscreen"
        />
      </UTooltip>

      <UTooltip v-if="showRightPanelButton" arrow :text="rightPanelOpen ? t('RightPanel.Close') : t('RightPanel.Open')">
        <UButton
          :icon="rightPanelOpen ? 'i-proicons-panel-right-contract' : 'i-proicons-panel-right'"
          :aria-label="rightPanelOpen ? t('RightPanel.Close') : t('RightPanel.Open')"
          :aria-pressed="rightPanelOpen"
          size="sm"
          color="neutral"
          variant="ghost"
          :class="[headerIconButtonClass, rightPanelOpen ? headerIconButtonActiveClass : '']"
          :ui="{ leadingIcon: 'm-0 size-(--workspace-header-icon-size)' }"
          @click="toggleRightPanel"
        />
      </UTooltip>
    </div>
  </section>
</template>

<style scoped>
.ai-launcher:not(:disabled) .ai-launcher-star {
  background-image: var(--app-ai-icon-gradient);
}

.ai-launcher:not(:disabled) .ai-launcher-warm {
  color: var(--app-ai-icon-warm);
}

.ai-launcher:not(:disabled) .ai-launcher-cool {
  color: var(--app-ai-icon-cool);
}

@media (prefers-reduced-motion: no-preference) {
  .ai-launcher:not(:disabled):hover .ai-launcher-twinkle,
  .ai-launcher:not(:disabled):focus-visible .ai-launcher-twinkle {
    animation: ai-star-twinkle 600ms ease-in-out;
  }
}

@keyframes ai-star-twinkle {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.55;
    transform: scale(0.9);
  }
}
</style>
