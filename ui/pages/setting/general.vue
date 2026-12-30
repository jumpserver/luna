<script setup lang="ts">
import { useSidebarSectionControls } from "~/composables/useSidebarSectionControls";
import { useUserInfoStore } from "~/store/modules/userInfo";

const { t } = useI18n();
const { sectionItems } = useSidebarSectionControls();
const {
  sidebarBottomIcons,
  setSidebarBottomIcons,
  assetTreeOrder,
  setAssetTreeOrder,
  showAssetAddress,
  setShowAssetAddress,
  restoreWorkspaceOnStartup,
  setRestoreWorkspaceOnStartup
} = useSettingManager();
const orderOptions = computed(() => [
  { value: "name" as const, label: t("AssetCard.AssetName") },
  { value: "address" as const, label: t("AssetCard.Address") }
]);

const user = useUserInfoStore();
const toast = useToast();
const confirmOpen = ref(false);
const clearing = ref(false);
watch([() => user.currentAccountId, () => user.currentUser?.userId, () => user.loggedIn], () => {
  confirmOpen.value = false;
});

async function clearConnections() {
  if (!confirmOpen.value || clearing.value) return;
  clearing.value = true;
  try {
    const success = await user.clearSavedAssetConnections();
    if (success) confirmOpen.value = false;
    toast.add(
      success
        ? { title: t("Setting.AssetConnectionsCleared"), color: "success", icon: "i-lucide-check" }
        : { title: t("Common.OperationFailed"), color: "error" }
    );
  } finally {
    clearing.value = false;
  }
}
</script>

<template>
  <div class="space-y-8">
    <SettingsGroup>
      <SettingsRow :title="t('Common.Language')">
        <LanguageSelect />
      </SettingsRow>
    </SettingsGroup>

    <SettingsGroup>
      <SettingsRow :title="t('Setting.RestoreWorkspace')" :description="t('Setting.RestoreWorkspaceDescription')">
        <USwitch
          :model-value="restoreWorkspaceOnStartup"
          :aria-label="t('Setting.RestoreWorkspace')"
          @update:model-value="setRestoreWorkspaceOnStartup"
        />
      </SettingsRow>
    </SettingsGroup>

    <SettingsSection :title="t('Setting.Sidebar')">
      <SettingsGroup>
        <SettingsRow :title="t('Sidebar.BottomIcons')" :description="t('Sidebar.BottomIconsDescription')">
          <USwitch
            :model-value="sidebarBottomIcons"
            :aria-label="t('Sidebar.BottomIcons')"
            @update:model-value="setSidebarBottomIcons"
          />
        </SettingsRow>
        <SettingsRow
          v-for="item in sectionItems"
          :key="item.key"
          :title="t('Sidebar.ShowSection', { section: item.label })"
          :description="item.disabled ? t('Sidebar.AtLeastOneSection') : undefined"
        >
          <USwitch
            :model-value="item.checked"
            :disabled="item.disabled"
            :aria-label="t('Sidebar.ShowSection', { section: item.label })"
            @update:model-value="item.onUpdateChecked"
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow :title="t('Setting.AssetTreeOrder')">
          <USelect
            :model-value="assetTreeOrder"
            :items="orderOptions"
            :aria-label="t('Setting.AssetTreeOrder')"
            size="sm"
            class="w-48"
            @update:model-value="setAssetTreeOrder"
          />
        </SettingsRow>
        <SettingsRow :title="t('Setting.ShowAssetAddress')">
          <USwitch
            :model-value="showAssetAddress"
            :aria-label="t('Setting.ShowAssetAddress')"
            @update:model-value="setShowAssetAddress"
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>

    <SettingsGroup v-if="user.loggedIn">
      <SettingsRow
        :title="t('Setting.AssetConnectionRecords')"
        :description="t('Setting.AssetConnectionRecordsDescription')"
      >
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-trash-2"
          :label="t('Common.Clear')"
          :disabled="!user.hasSavedAssetConnections"
          @click="confirmOpen = true"
        />
      </SettingsRow>
    </SettingsGroup>

    <ModalMessageDialog v-model:open="confirmOpen" :title="t('Setting.ClearAssetConnections')" :busy="clearing">
      <template #body>
        <p class="text-sm leading-5">{{ t("Setting.ClearAssetConnectionsConfirm") }}</p>
      </template>
      <template #footer>
        <UButton
          color="neutral"
          variant="subtle"
          :disabled="clearing"
          :label="t('Common.Cancel')"
          @click="confirmOpen = false"
        />
        <UButton color="error" :loading="clearing" :label="t('Common.Clear')" @click="clearConnections" />
      </template>
    </ModalMessageDialog>
  </div>
</template>
