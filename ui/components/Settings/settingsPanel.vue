<script setup lang="ts">
import type { NavigationMenuItem } from "@nuxt/ui";
import type { SettingsSection } from "~/composables/useSettingsWindow";
import { TooltipProvider } from "reka-ui";
import { useClientAccountHandoff } from "~/composables/useClientAccountHandoff";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";

const props = withDefaults(
  defineProps<{
    mode?: "route" | "inline";
    activeSection?: SettingsSection;
  }>(),
  {
    mode: "route",
    activeSection: "appearance"
  }
);

const route = useRoute();
const localePath = useLocalePath();
const { t } = useI18n();
const { isMacOS } = usePlatform();
const { closeSettings, activeSection: inlineActiveSection } = useSettingsWindow();
const userInfoStore = useUserInfoStore();
const { loggedIn, isLoggingOut } = storeToRefs(userInfoStore);
const { active: accountHandoffActive } = useClientAccountHandoff();
// Keep the current section mounted through the expiry notice and account handoff.
const userSectionAvailable = computed(() => loggedIn.value || isLoggingOut.value || accountHandoffActive.value);
const hasNativeTitlebarInset = computed(() => isDesktopRuntime() && isMacOS.value);

const showPrivateAccess = ref(false);
const networkRequested = computed(() =>
  props.mode === "inline" ? props.activeSection === "network" : /\/setting\/network\/?$/.test(route.path)
);
watch(
  [loggedIn, () => userInfoStore.currentAccountId, () => userInfoStore.currentUser?.xpackLicenseValid],
  async ([signedIn, , licensed], _, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    showPrivateAccess.value = false;
    if (isDesktopRuntime() && (!signedIn || licensed === true)) {
      const available = await desktopInvoke<boolean>("private_access_available").catch(() => false);
      if (!current) return;
      showPrivateAccess.value = available;
    }
    if (!showPrivateAccess.value && props.mode === "inline" && inlineActiveSection.value === "network")
      inlineActiveSection.value = "appearance";
  },
  { immediate: true }
);

const sectionDefs = computed(() => {
  const defs = [
    {
      key: "user" as const,
      label: t("Common.User"),
      description: t("Setting.UserDescription"),
      icon: "i-lucide-user-round",
      routeName: "setting-user",
      desktopOnly: false,
      authenticatedOnly: true
    },
    {
      key: "general" as const,
      label: t("Common.General"),
      description: t("Setting.GeneralDescription"),
      icon: "i-lucide-sliders-horizontal",
      routeName: "setting-general",
      desktopOnly: false,
      authenticatedOnly: false
    },
    {
      key: "network" as const,
      label: t("PrivateAccess.Network"),
      description: t("PrivateAccess.Description"),
      icon: "i-lucide-network",
      routeName: "setting-network",
      desktopOnly: true,
      authenticatedOnly: false
    },
    {
      key: "appearance" as const,
      label: t("Common.Appearance"),
      description: t("Setting.AppearanceDescription"),
      icon: "i-lucide-palette",
      routeName: "setting-appearance",
      desktopOnly: false,
      authenticatedOnly: false
    },
    {
      key: "session" as const,
      label: t("Setting.SessionSettings"),
      description: t("Setting.SessionDescription"),
      icon: "i-lucide-square-terminal",
      routeName: "setting-session",
      desktopOnly: false,
      authenticatedOnly: false
    },
    {
      key: "ai" as const,
      label: t("Common.AI"),
      description: t("Setting.AiPreferencesDescription"),
      icon: "i-lucide-bot",
      routeName: "setting-ai",
      desktopOnly: false,
      authenticatedOnly: true
    },
    {
      key: "shortcuts" as const,
      label: t("Shortcuts.Title"),
      description: t("Shortcuts.Description"),
      icon: "i-lucide-keyboard",
      routeName: "setting-shortcuts",
      desktopOnly: false,
      authenticatedOnly: false
    },
    {
      key: "application" as const,
      label: t("Common.OpenWith"),
      description: t("Setting.ApplicationDescription"),
      icon: "i-lucide-panels-top-left",
      routeName: "setting-application",
      desktopOnly: true,
      authenticatedOnly: false
    },
    {
      key: "advanced" as const,
      label: t("Setting.Advanced"),
      description: t("Setting.AdvancedDescription"),
      icon: "i-lucide-settings-2",
      routeName: "setting-advanced",
      desktopOnly: true,
      authenticatedOnly: false
    },
    {
      key: "about" as const,
      label: t("Common.About"),
      description: t("Setting.AboutDescription"),
      icon: "i-lucide-info",
      routeName: "setting-about",
      desktopOnly: false,
      authenticatedOnly: false
    }
  ];

  return defs.filter(
    (item) =>
      (item.key !== "network" || showPrivateAccess.value) &&
      (!item.desktopOnly || isDesktopRuntime()) &&
      (!item.authenticatedOnly || userSectionAvailable.value)
  );
});

const routeActiveSection = computed(() => {
  return sectionDefs.value.find((item) => route.path.startsWith(`/setting/${item.key}`)) || sectionDefs.value[0];
});

const activeSection = computed(() => {
  if (props.mode === "inline") {
    return sectionDefs.value.find((item) => item.key === props.activeSection) || sectionDefs.value[0];
  }
  return routeActiveSection.value;
});

const selectSection = (section: SettingsSection) => {
  if (props.mode === "inline") {
    inlineActiveSection.value = section;
  }
};

const sectionNavItems = computed<NavigationMenuItem[]>(() =>
  sectionDefs.value.map((item) => {
    const active = activeSection.value?.key === item.key;
    return {
      label: item.label,
      icon: item.icon,
      value: item.key,
      to: props.mode === "route" ? localePath({ name: item.routeName }) : undefined,
      active,
      onSelect: () => selectSection(item.key),
      ui: {
        link: active ? "before:bg-(--app-state-hover-strong) text-highlighted" : "text-muted",
        linkLeadingIcon: active ? "size-4 text-highlighted" : "size-4 text-muted"
      }
    };
  })
);

watch(
  userSectionAvailable,
  (value) => {
    if (!import.meta.client || value) return;

    if (props.mode === "inline" && ["user", "ai"].includes(inlineActiveSection.value)) {
      inlineActiveSection.value = "appearance";
      return;
    }

    if (props.mode === "route" && /^\/setting\/(?:user|ai)(?:\/|$)/.test(route.path)) {
      void navigateTo(localePath({ name: "setting-appearance" }), { replace: true });
    }
  },
  { immediate: true }
);
</script>

<template>
  <TooltipProvider :content="{ side: 'top', align: 'center' }">
    <div class="settings-panel flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-(--app-surface-canvas)">
      <div class="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          class="settings-panel__sidebar flex max-h-[44%] w-full shrink-0 flex-col bg-(--app-surface-sidebar) md:max-h-none md:w-62"
          :class="hasNativeTitlebarInset ? 'pt-10' : ''"
        >
          <div class="px-3 pt-3">
            <UButton
              :label="t('Setting.BackToApp')"
              icon="i-lucide-arrow-left"
              color="neutral"
              variant="ghost"
              size="xs"
              class="h-8 w-full justify-start text-xs text-muted"
              :ui="{ leadingIcon: 'size-3.5', base: 'rounded-[length:var(--app-radius)]' }"
              @click="closeSettings"
            />
          </div>

          <nav class="min-h-0 flex-1 overflow-x-auto px-3 py-3 md:overflow-y-auto" :aria-label="t('Common.Settings')">
            <UNavigationMenu
              orientation="vertical"
              color="neutral"
              variant="pill"
              :items="sectionNavItems"
              :ui="{
                root: 'w-full',
                list: 'flex flex-row gap-1 md:flex-col md:gap-0.5',
                item: 'shrink-0 md:w-full',
                link: 'rounded-[length:var(--app-radius)]',
                linkLeadingIcon: 'size-4'
              }"
            />
          </nav>
        </aside>

        <USeparator class="md:hidden" :ui="{ border: 'border-t border-[var(--app-border-soft)]' }" />

        <main
          class="min-w-0 flex-1 overflow-y-auto bg-(--app-surface-canvas) font-sans"
          :class="hasNativeTitlebarInset ? 'pt-10' : ''"
        >
          <div class="flex min-h-full flex-col px-5 pt-3 pb-6 sm:px-8 md:px-10 md:pb-8">
            <div class="mx-auto flex w-full max-w-4xl flex-1 flex-col">
              <Transition name="settings-section" mode="out-in">
                <UPageHeader
                  :key="activeSection?.key"
                  :title="activeSection?.label"
                  :description="activeSection?.description"
                  :ui="{
                    root: 'relative mb-8 border-0 py-0',
                    wrapper: 'flex flex-col gap-0',
                    title: 'text-2xl sm:text-2xl font-semibold tracking-tight text-highlighted',
                    description: 'mt-1.5 text-sm text-muted'
                  }"
                />
              </Transition>

              <slot v-if="!networkRequested || showPrivateAccess" />
            </div>
          </div>
        </main>
      </div>
    </div>
  </TooltipProvider>
</template>
