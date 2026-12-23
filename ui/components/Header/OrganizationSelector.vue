<script setup lang="ts">
import type { PermOrgItem } from "~/types";
import { confirmAiTaskLeave } from "~/composables/useAiTaskLeave";
import { invalidatePersonalAssetCredentialCache } from "~/composables/useApiRequest";
import OrgBuildingsIcon from "~/icons/OrgBuildingsIcon.vue";
import OrgDefaultIcon from "~/icons/OrgDefaultIcon.vue";
import OrgSystemIcon from "~/icons/OrgSystemIcon.vue";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { getOrganizationType, sortOrganizationsForMenu } from "~/utils/organization";

const props = withDefaults(
  defineProps<{
    selectable?: boolean;
    hideAvatar?: boolean;
    compact?: boolean;
  }>(),
  {
    selectable: true,
    hideAvatar: false,
    compact: false
  }
);
const orgIcons = {
  global: "i-lucide-globe",
  system: OrgSystemIcon,
  default: OrgDefaultIcon,
  regular: OrgBuildingsIcon
};
const hideAvatar = computed(() => props.hideAvatar || props.compact);

const { t } = useI18n();
const userInfoStore = useUserInfoStore();
const { setCurrentOrg } = userInfoStore;
const { loggedIn, currentAccountId, currentOrganizations, currentUser } = storeToRefs(userInfoStore);
const { refreshOrganizations } = useAuthSession();
const organizationItems = computed(() =>
  sortOrganizationsForMenu(currentOrganizations.value, currentUser.value?.org?.id)
);
// Measure all labels in a single text node so filtering and virtual scrolling keep the same width.
const organizationLabels = computed(() => organizationItems.value.map((org) => org.name).join("\n"));
const organizationMenuOpen = ref(false);
const showOrganizationSearch = computed(() => currentOrganizations.value.length >= 5);
const organizationQuery = ref("");
const navigating = ref(false);
const virtualize = { overscan: 2, estimateSize: 28 };

const organizationSearchInput = computed(() => ({
  icon: "i-lucide-search",
  variant: "outline" as const,
  placeholder: t("Sidebar.SearchOrganizations"),
  "aria-label": t("Sidebar.SearchOrganizations"),
  onKeydown(event: KeyboardEvent) {
    if (!event.isComposing && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) navigating.value = true;
  },
  ui: {
    base: "h-6.5 cursor-text bg-transparent! ps-7 text-xs placeholder:text-[var(--color-text-placeholder)]! focus-visible:outline-0",
    leading: "ps-2",
    leadingIcon: "size-3.5 text-[var(--app-muted)]"
  }
}));

watch(currentAccountId, () => {
  organizationMenuOpen.value = false;
});
watch([organizationMenuOpen, showOrganizationSearch], ([open], [wasOpen]) => {
  organizationQuery.value = "";
  navigating.value = false;
  if (open && !wasOpen) void refreshOrganizations();
});

const currentOrg = computed(() => {
  const selected = currentUser.value?.org;
  return currentOrganizations.value.find((org) => org.id === selected?.id) ?? selected;
});
const currentOrgName = computed(() => currentOrg.value?.name || currentUser.value?.org?.name || "");

// Respond on mouse press without letting the subsequent click toggle the menu
// again. Touch and keyboard activation keep the select's native click behavior.
let handledMousePress = false;
function toggleOnMousePress(event: PointerEvent) {
  handledMousePress = event.pointerType === "mouse" && event.button === 0 && !event.ctrlKey;
  if (!handledMousePress) return;
  event.preventDefault();
  organizationMenuOpen.value = !organizationMenuOpen.value;
}

function skipMouseClick(event: MouseEvent) {
  if (handledMousePress && event.detail) event.stopImmediatePropagation();
  handledMousePress = false;
}

async function handleOrgChange({ id }: PermOrgItem) {
  if (!id || id === currentUser.value?.org?.id) return;
  const account = currentAccountId.value;
  if (!(await confirmAiTaskLeave("org")) || account !== currentAccountId.value) return;
  const org = currentOrganizations.value.find((item) => item.id === id);
  if (!org) return;

  invalidatePersonalAssetCredentialCache();
  setCurrentOrg(org);
}
</script>

<template>
  <div v-show="loggedIn" class="min-w-0 max-w-full items-center" :class="compact ? 'inline-flex' : 'flex w-full gap-1'">
    <UAvatar
      v-if="!hideAvatar && currentOrg"
      :icon="orgIcons[getOrganizationType(currentOrg)]"
      aria-hidden="true"
      color="primary"
      size="xs"
      class="shrink-0"
      :ui="{ root: 'rounded-md', icon: 'size-4' }"
    />
    <USelectMenu
      v-if="selectable && currentUser?.xpackLicenseValid === true"
      v-model:open="organizationMenuOpen"
      v-model:search-term="organizationQuery"
      :model-value="currentUser.org"
      :items="organizationItems"
      label-key="name"
      by="id"
      variant="none"
      size="sm"
      class="cursor-pointer"
      data-workspace-tour="organization"
      :trailing-icon="compact ? 'i-lucide-chevron-down' : 'i-lucide-chevrons-up-down'"
      :search-input="showOrganizationSearch && organizationSearchInput"
      :reset-search-term-on-blur="false"
      :virtualize="currentOrganizations.length > 12 ? virtualize : false"
      :content="{ align: 'start', side: 'bottom' }"
      :ui="{
        base: compact
          ? 'max-w-full gap-0.5 p-0 text-xs text-muted hover:text-highlighted'
          : 'h-7 w-fit max-w-full gap-1.5 rounded-md py-0 pe-1.5 ps-1 text-sm font-medium text-[var(--app-fg)] hover:bg-[var(--app-hover-soft)] data-[state=open]:bg-[var(--app-hover-soft)]',
        trailing: 'static pe-0',
        trailingIcon: compact ? 'size-3' : 'size-3.5 text-[var(--app-muted)]',
        content:
          'w-max min-w-[min(180px,100vw-24px)] max-w-[min(300px,100vw-24px)] max-h-64 data-[state=open]:animate-none',
        input: 'mx-1 mt-1 mb-0.5 w-auto border-0 [contain:inline-size]',
        item: [
          'mx-0 h-7 cursor-pointer items-center gap-1.5 rounded-md border-y border-transparent bg-clip-padding px-2 py-0 leading-5',
          'data-[state=checked]:bg-(--app-selected-soft)!',
          !navigating &&
            !organizationQuery &&
            '[&[data-highlighted]:not(:hover,:focus-visible,[data-state=checked])]:bg-transparent! data-highlighted:not-data-disabled:text-[var(--app-fg)]'
        ],
        itemLabel: 'text-xs group-data-[state=checked]:font-medium group-data-[state=checked]:text-primary',
        itemTrailing: 'hidden'
      }"
      @pointerdown="toggleOnMousePress"
      @click.capture="skipMouseClick"
      @update:model-value="handleOrgChange"
    >
      <span data-overflow-tooltip class="min-w-0 truncate text-left">{{ currentOrgName }}</span>
      <template #content-top>
        <span aria-hidden="true" class="invisible h-0 overflow-hidden px-9 text-xs font-medium whitespace-pre">
          {{ organizationLabels }}
        </span>
      </template>
      <template #item-leading="{ item }">
        <UIcon
          :name="orgIcons[getOrganizationType(item)]"
          class="size-3.5 shrink-0 text-[var(--app-muted)] group-data-[state=checked]:text-primary"
          aria-hidden="true"
        />
      </template>
      <template #empty>{{ t("Sidebar.NoMatchingOrganizations") }}</template>
    </USelectMenu>
    <span
      v-else
      data-workspace-tour="organization"
      data-overflow-tooltip
      class="min-w-0 truncate px-1 text-left text-sm font-medium text-[var(--app-fg)]"
    >
      {{ currentOrgName }}
    </span>
  </div>
</template>
