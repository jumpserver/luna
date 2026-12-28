<script setup lang="ts">
import type { AssetItem } from "~/types";

import ConnectFormFields from "~/components/ConnectForm/fields.vue";

const { t } = useI18n();
const { addErrorToast } = useErrorToast();
const { activeRequest, settle } = useConnectionFormModal();
const { isOpen: isAclOpen } = useAclDialog();
const { confirmConnection } = useAssetConnection();
const { modernIsland } = useSettingManager();
const {
  accountStatus,
  reloadAccounts,
  buildConnectionInfo,
  clearEnteredSecrets,
  draft,
  initDraft,
  loadAssetDetails,
  personalCredentials,
  personalCredentialsLoaded,
  personalCredentialsLoading,
  personalCredentialsLoadFailed,
  preferredConnectMethod
} = useConnectionFormState();

const currentAsset = ref<AssetItem | null>(null);
const loading = ref(false);
const formReady = ref(false);
const downloadingFile = shallowRef(false);
const headerActionTarget = shallowRef<HTMLElement | null>(null);
let loadSequence = 0;

const modalTitle = computed(() => {
  const request = activeRequest.value;
  const progress = request?.options.total ? ` (${request.options.position || 1}/${request.options.total})` : "";
  return `${t("EditModal.ModifyConnectionInfo")}${progress} · ${request?.asset.name || ""}`;
});
const assetAddress = computed(() => {
  const address = currentAsset.value?.address || activeRequest.value?.asset.address || "";
  return address === activeRequest.value?.asset.name ? "" : address;
});
const loadAsset = async () => {
  const request = activeRequest.value;
  if (!request) {
    currentAsset.value = null;
    return;
  }
  formReady.value = false;
  const sequence = ++loadSequence;
  loading.value = true;
  try {
    const loaded = await loadAssetDetails(request.asset, request.options.protocol);
    if (sequence !== loadSequence || activeRequest.value?.id !== request.id) return;
    if (!loaded) {
      settle(null);
      return;
    }
    currentAsset.value = loaded.asset;
    initDraft(loaded.asset, loaded.protocol);
  } catch (error) {
    if (sequence !== loadSequence || activeRequest.value?.id !== request.id) return;
    addErrorToast({
      title: t("Asset.GetAssetFailed"),
      description: String(error),
      icon: "i-lucide-circle-alert"
    });
    settle(null);
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
};

const confirm = () => {
  if (currentAsset.value?.permedAccounts?.length && activeRequest.value) {
    // External and batch launchers validate the confirmed account against the original asset.
    activeRequest.value.asset.permedAccounts = currentAsset.value.permedAccounts;
    activeRequest.value.asset.permedProtocols = currentAsset.value.permedProtocols;
    settle(buildConnectionInfo(currentAsset.value));
    clearEnteredSecrets();
  }
};
const downloadFile = async (connectMethod: string) => {
  if (!currentAsset.value || downloadingFile.value) return;
  downloadingFile.value = true;
  try {
    await confirmConnection(currentAsset.value, {
      ...buildConnectionInfo(currentAsset.value),
      connectMethod,
      downloadFile: true,
      onSessionReady: () => {
        downloadingFile.value = false;
      },
      onSessionError: () => {
        downloadingFile.value = false;
      }
    });
  } catch (error) {
    downloadingFile.value = false;
    addErrorToast({
      title:
        draft.value.protocol === "svnc" ? t("ConnectError.DownloadSvncFailed") : t("ConnectError.DownloadRdpFailed"),
      description: String(error)
    });
  }
};
const cancel = () => {
  settle(null);
  clearEnteredSecrets();
};
const updateOpen = (open: boolean) => {
  if (!open) cancel();
};

watch(
  () => activeRequest.value?.id,
  () => void loadAsset(),
  { immediate: true }
);
</script>

<template>
  <UModal
    :open="!!activeRequest && !(downloadingFile && isAclOpen)"
    :unmount-on-hide="false"
    :dismissible="false"
    :title="modalTitle"
    :ui="{
      content: `connection-form-modal w-[calc(100vw-3rem)] ${modernIsland ? 'max-w-[520px]' : 'max-w-[640px]'} ${loading || !formReady ? 'invisible' : ''}`,
      header: 'min-h-12 p-3 sm:px-4',
      title: 'connection-form-modal-title',
      close: 'connection-form-modal-close top-2 end-2 size-7 p-1',
      body: 'connection-form-modal-body pt-1 sm:pt-1'
    }"
    @update:open="updateOpen"
  >
    <template #title>
      <span class="flex min-w-0 items-baseline gap-2">
        <span class="min-w-0 truncate">{{ modalTitle }}</span>
        <span v-if="assetAddress" class="min-w-0 shrink truncate font-ui-mono text-xs font-normal text-muted">
          {{ assetAddress }}
        </span>
      </span>
    </template>
    <template #actions>
      <div ref="headerActionTarget" class="connection-form-modal-action-target" />
    </template>
    <template #body>
      <!-- The content stays invisible until the form is ready; keep only the spinner visible. -->
      <UIcon
        v-if="loading || !formReady"
        name="i-lucide-loader-circle"
        class="visible absolute top-1/2 left-1/2 size-5 -translate-x-1/2 -translate-y-1/2 animate-spin text-muted"
        role="status"
        :aria-label="t('Loading.Loading')"
      />
      <div v-if="!loading && currentAsset" class="connection-form-modal-fields">
        <ConnectFormFields
          v-model:draft="draft"
          :asset="currentAsset"
          :account-status="accountStatus"
          :preferred-connect-method="preferredConnectMethod"
          :personal-credentials="personalCredentials"
          :personal-credentials-loading="personalCredentialsLoading"
          :personal-credentials-loaded="personalCredentialsLoaded"
          :personal-credentials-load-failed="personalCredentialsLoadFailed"
          :submit-label="t('Common.Connect')"
          :submitting="downloadingFile"
          :downloading-file="downloadingFile"
          :header-action-target="headerActionTarget"
          asset-type="assets"
          @ready="formReady = true"
          @reload-accounts="reloadAccounts"
          @submit="confirm"
          @download-file="downloadFile"
        />
      </div>
    </template>
  </UModal>
</template>

<style>
.connection-form-modal-action-target {
  display: none;
}

body.mobile .connection-form-modal-action-target {
  display: flex;
  flex-shrink: 0;
  order: -1;
  margin-inline-end: 4px;
}

body.mobile .connection-form-modal {
  width: calc(100vw - 1rem);
  height: calc(100dvh - 1rem);
  max-height: calc(100dvh - 1rem);
}

body.mobile .connection-form-modal-body,
body.mobile .connection-form-modal-fields {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

body.mobile .connection-form-modal-body {
  padding: 4px 12px 8px;
}

body.mobile .connection-form-modal-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

body.mobile .connection-form-modal-close {
  position: static;
  flex-shrink: 0;
  margin-inline-start: 4px;
}
</style>
