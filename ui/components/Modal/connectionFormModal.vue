<script setup lang="ts">
import type { AssetItem } from "~/types";

import ConnectFormFields from "~/components/ConnectForm/fields.vue";

const { t } = useI18n();
const { addErrorToast } = useErrorToast();
const { activeRequest, settle } = useConnectionFormModal();
const { isOpen: isAclOpen } = useAclDialog();
const { confirmConnection } = useAssetConnection();
const {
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
  return `${t("EditModal.ModifyConnectionInfo")}${progress} - ${request?.asset.name || ""}`;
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
    const asset = await loadAssetDetails(request.asset);
    if (sequence !== loadSequence || activeRequest.value?.id !== request.id) return;
    currentAsset.value = asset;
    initDraft(currentAsset.value, request.options.protocol);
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
  if (currentAsset.value) {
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
      content: `connection-form-modal w-[calc(100vw-3rem)] max-w-2xl ${loading || !formReady ? 'invisible' : ''}`,
      header: 'min-h-12 p-3 sm:px-4',
      title: 'connection-form-modal-title text-sm leading-5',
      close: 'connection-form-modal-close top-2 end-2 size-7 p-1',
      body: 'connection-form-modal-body pt-1 sm:pt-1'
    }"
    @update:open="updateOpen"
  >
    <template #actions>
      <div ref="headerActionTarget" class="connection-form-modal-action-target" />
    </template>
    <template #body>
      <div v-if="!loading && currentAsset" class="connection-form-modal-fields">
        <ConnectFormFields
          v-model:draft="draft"
          :asset="currentAsset"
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
