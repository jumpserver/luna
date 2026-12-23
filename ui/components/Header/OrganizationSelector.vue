<script setup lang="ts">
import { confirmAiTaskLeave } from "~/composables/useAiTaskLeave";
import { invalidatePersonalAssetCredentialCache } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { getOrganizationAvatarText, getOrganizationIcon } from "~/utils/organization";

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
const hideAvatar = computed(() => props.hideAvatar || props.compact);

const { t } = useI18n();
const userInfoStore = useUserInfoStore();
const { setCurrentOrg } = userInfoStore;
const { loggedIn, currentAccountId, currentOrganizations, currentUser } = storeToRefs(userInfoStore);
const { refreshOrganizations } = useAuthSession();
const organizationMenuOpen = ref(false);
const organizationQuery = ref("");
const organizationSearchInput = computed(() => ({
  icon: "i-lucide-search",
  placeholder: t("Sidebar.SearchOrganizations"),
  "aria-label": t("Sidebar.SearchOrganizations"),
  ui: {
    base: "h-7 rounded-md bg-[var(--app-hover-soft)]! ps-7 text-xs placeholder:text-[var(--app-muted)]",
    leading: "ps-2",
    leadingIcon: "size-3.5 text-[var(--app-muted)]"
  }
}));

watch(currentAccountId, () => {
  organizationMenuOpen.value = false;
});
watch(organizationMenuOpen, (open) => {
  organizationQuery.value = "";
  if (open) void refreshOrganizations();
});

const currentOrgName = computed(() => {
  const currentOrg = currentUser.value?.org;
  return currentOrganizations.value.find((org) => org.id === currentOrg?.id)?.name || currentOrg?.name || "";
});
const currentOrgAvatarText = computed(() => getOrganizationAvatarText(currentOrgName.value));

async function handleOrgChange(id: string) {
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
      v-if="!hideAvatar"
      :alt="currentOrgName"
      :text="currentOrgAvatarText"
      color="primary"
      size="xs"
      class="shrink-0"
      :ui="{ root: 'rounded-md', fallback: 'uppercase' }"
    />
    <USelectMenu
      v-if="selectable && currentUser?.xpackLicenseValid === true"
      v-model:open="organizationMenuOpen"
      v-model:search-term="organizationQuery"
      :model-value="currentUser.org?.id"
      :items="currentOrganizations"
      label-key="name"
      value-key="id"
      variant="none"
      size="sm"
      data-workspace-tour="organization"
      :trailing-icon="compact ? 'i-lucide-chevron-down' : 'i-lucide-chevrons-up-down'"
      :search-input="organizationSearchInput"
      :reset-search-term-on-blur="false"
      :virtualize="currentOrganizations.length > 30"
      :content="{ align: 'start', side: 'bottom' }"
      :ui="{
        base: compact
          ? 'max-w-full gap-0.5 p-0 text-xs text-muted hover:text-highlighted'
          : 'h-7 w-fit max-w-full gap-1.5 rounded-md py-0 pe-1.5 ps-1 text-sm font-medium text-[var(--app-fg)] hover:bg-[var(--app-hover-soft)] data-[state=open]:bg-[var(--app-hover-soft)]',
        trailing: 'static pe-0',
        trailingIcon: compact ? 'size-3' : 'size-3.5 text-[var(--app-muted)]',
        content: 'w-52 max-h-64 data-[state=open]:animate-none',
        input: 'mx-1 mt-1 w-auto border-0',
        item: 'mx-0 items-center gap-1.5 px-2 py-1.5 rounded-md leading-5',
        itemLabel: 'text-xs'
      }"
      @update:model-value="handleOrgChange"
    >
      <span data-overflow-tooltip class="min-w-0 truncate text-left">{{ currentOrgName }}</span>
      <template #item-leading="{ item }">
        <UIcon :name="getOrganizationIcon(item)" class="size-3.5 shrink-0 text-[var(--app-muted)]" aria-hidden="true" />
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
